// Клієнт Finnhub: поточні ціни акцій (REST) і живі угоди (WebSocket).
// Потрібен безкоштовний ключ у js/config.local.js. Безкоштовний тариф дає
// 60 запитів на хвилину, але не дає історії цін — її бере twelveData.js.
window.App = window.App || {};

(function (App) {
  'use strict';

  const REST_URL = 'https://finnhub.io/api/v1';
  const WS_URL = 'wss://ws.finnhub.io';
  const QUOTE_TTL = 60 * 1000;
  const CLOSED_MARKET_TTL = 10 * 60 * 1000; // коли біржа закрита, ціни не змінюються
  const BATCH_SIZE = 10; // ліміт — 30 запитів на секунду, тому запитуємо пачками
  const STORAGE_KEY = 'marketlens.quotes';

  // Кеш зберігається в браузері, щоб перезавантаження сторінки не витрачало ліміт запитів
  const quoteCache = new Map(App.utils.storage.get(STORAGE_KEY, [])); // "AAPL" -> { at, data }

  function isFresh(cached) {
    const marketClosed = Date.now() - cached.data.time > 60 * 60 * 1000; // остання угода понад годину тому
    return Date.now() - cached.at < (marketClosed ? CLOSED_MARKET_TTL : QUOTE_TTL);
  }

  function apiKey() {
    return (App.CONFIG && App.CONFIG.finnhubKey) || '';
  }

  async function request(path, params) {
    const url = new URL(REST_URL + path);
    Object.entries({ ...params, token: apiKey() }).forEach(([key, value]) => url.searchParams.set(key, value));
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Finnhub: ${response.status}`);
    return response.json();
  }

  // Якщо котирування тікера вже запитано (наприклад, двома частинами сайту одночасно),
  // не надсилаємо другий запит, а чекаємо на перший — так не витрачаємо ліміт двічі
  const inflight = new Map(); // "AAPL" -> Promise
  function fetchQuote(symbol) {
    if (!inflight.has(symbol)) {
      const promise = request('/quote', { symbol }).then(q => {
        if (!q.c) throw new Error(`Finnhub: немає ціни для ${symbol}`);
        const data = {
          price: q.c,
          prevClose: q.pc,
          open: q.o,
          high: q.h,
          low: q.l,
          changePercent: q.dp,
          time: q.t * 1000
        };
        quoteCache.set(symbol, { at: Date.now(), data });
        return data;
      }).finally(() => inflight.delete(symbol));
      inflight.set(symbol, promise);
    }
    return inflight.get(symbol);
  }

  // Поточні ціни: { AAPL: { price, prevClose, open, high, low, changePercent, time } }
  async function getQuotes(symbols) {
    const result = {};
    const missing = symbols.filter(symbol => {
      const cached = quoteCache.get(symbol);
      if (cached && isFresh(cached)) {
        result[symbol] = cached.data;
        return false;
      }
      return true;
    });

    try {
      for (let i = 0; i < missing.length; i += BATCH_SIZE) {
        const chunk = missing.slice(i, i + BATCH_SIZE);
        const quotes = await Promise.all(chunk.map(fetchQuote));
        chunk.forEach((symbol, j) => { result[symbol] = quotes[j]; });
      }
    } catch (error) {
      // Ліміт вичерпано чи мережа впала: якщо є хоч і не свіжі ціни для всіх тікерів — показуємо їх
      const stale = symbols.every(symbol => result[symbol] || quoteCache.has(symbol));
      if (!stale) throw error;
      symbols.forEach(symbol => { result[symbol] = result[symbol] || quoteCache.get(symbol).data; });
      console.warn('Finnhub: показуємо останні збережені ціни', error.message);
    }

    App.utils.storage.set(STORAGE_KEY, [...quoteCache]);
    return result;
  }

  // Нова ціна з WebSocket оновлює кеш, щоб наступне перемальовування її бачило
  function applyLivePrice(symbol, price) {
    const cached = quoteCache.get(symbol);
    if (cached) cached.data.price = price;
  }

  // Живі угоди. Біржа США працює пн–пт 9:30–16:00 за Нью-Йорком (16:30–23:00 за Києвом),
  // поза цим часом повідомлень немає. Повертає функцію, яка закриває з'єднання.
  function streamPrices(symbols, onPrice) {
    let socket = null;
    let retries = 0;
    let retryTimer = null;
    let stopped = false;

    function connect() {
      socket = new WebSocket(`${WS_URL}?token=${apiKey()}`);
      socket.onopen = () => {
        retries = 0;
        symbols.forEach(symbol => socket.send(JSON.stringify({ type: 'subscribe', symbol })));
      };
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.type !== 'trade') return;
        // В одному повідомленні може бути кілька угод — беремо останню ціну для кожного тікера
        const latest = {};
        message.data.forEach(trade => { latest[trade.s] = trade.p; });
        Object.entries(latest).forEach(([symbol, price]) => onPrice(symbol, price));
      };
      socket.onclose = () => {
        if (stopped) return;
        retryTimer = setTimeout(connect, Math.min(30000, 1000 * 2 ** retries++));
      };
    }

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      if (socket) socket.close();
    };
  }

  // ---------- показники і профіль компанії (для сторінки активу) ----------

  const METRICS_TTL = 12 * 60 * 60 * 1000;
  const PROFILE_TTL = 7 * 24 * 60 * 60 * 1000;
  const detailsCache = new Map(App.utils.storage.get('marketlens.companies', [])); // "AAPL:metrics" -> { at, data }

  async function cachedRequest(key, ttl, load) {
    const cached = detailsCache.get(key);
    if (cached && Date.now() - cached.at < ttl) return cached.data;
    try {
      const data = await load();
      detailsCache.set(key, { at: Date.now(), data });
      App.utils.storage.set('marketlens.companies', [...detailsCache]);
      return data;
    } catch (error) {
      // Немає мережі чи вичерпано ліміт — краще старі дані, ніж жодних
      if (cached) return cached.data;
      throw error;
    }
  }

  // Фінансові показники: P/E, прибуток на акцію, дивіденди, бета, 52-тижневий діапазон, обсяги
  function getMetrics(symbol) {
    return cachedRequest(`${symbol}:metrics`, METRICS_TTL, async () => {
      const { metric = {} } = await request('/stock/metric', { symbol, metric: 'all' });
      const num = value => (typeof value === 'number' && isFinite(value) ? value : null);
      return {
        pe: num(metric.peTTM ?? metric.peBasicExclExtraItemsTTM),
        eps: num(metric.epsTTM ?? metric.epsBasicExclExtraItemsTTM),
        dividendYield: num(metric.dividendYieldIndicatedAnnual ?? metric.currentDividendYieldTTM),
        beta: num(metric.beta),
        high52: num(metric['52WeekHigh']),
        low52: num(metric['52WeekLow']),
        high52Date: metric['52WeekHighDate'] ? Date.parse(metric['52WeekHighDate']) : null,
        low52Date: metric['52WeekLowDate'] ? Date.parse(metric['52WeekLowDate']) : null,
        // Finnhub дає середній обсяг у мільйонах акцій
        avgVolume: num(metric['10DayAverageTradingVolume']) !== null ? metric['10DayAverageTradingVolume'] * 1e6 : null,
        revenueGrowth: num(metric.revenueGrowthTTMYoy),
        netMargin: num(metric.netProfitMarginTTM)
      };
    });
  }

  // Профіль: галузь, біржа, дата виходу на біржу, країна, сайт
  function getProfile(symbol) {
    return cachedRequest(`${symbol}:profile`, PROFILE_TTL, async () => {
      const p = await request('/stock/profile2', { symbol });
      return {
        industry: p.finnhubIndustry || null,
        exchange: p.exchange || null,
        ipo: p.ipo ? Date.parse(p.ipo) : null,
        country: p.country || null,
        website: p.weburl || null
      };
    });
  }

  // Логотипи компаній лежать на публічному сервері Finnhub; ключ для них не потрібен
  function logoUrl(symbol) {
    return `https://static2.finnhub.io/file/publicdatany/finnhubimage/stock_logo/${symbol}.png`;
  }

  App.finnhub = {
    isConfigured: () => Boolean(apiKey()),
    getQuotes,
    applyLivePrice,
    streamPrices,
    getMetrics,
    getProfile,
    logoUrl
  };
})(window.App);
