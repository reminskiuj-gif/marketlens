// Сервіс даних — єдина точка, через яку інтерфейс отримує дані.
// Криптовалюта: живі дані Binance (binance.js), ключ не потрібен.
// Акції: живі ціни Finnhub (finnhub.js) + історія Twelve Data (twelveData.js),
// потрібні ключі в js/config.local.js.
// Якщо джерело недоступне чи немає ключа — автоматично показуються тестові дані.
window.App = window.App || {};

(function (App) {
  'use strict';

  // Назви періодів беруться з перекладів: period.<id> і period.<id>.long
  const PERIODS = {
    day: { id: 'day', days: 1 },
    week: { id: 'week', days: 7 },
    month: { id: 'month', days: 30 },
    year: { id: 'year', days: 365 }
  };

  const DAY_MS = 24 * 60 * 60 * 1000;
  const HOUR_MS = 60 * 60 * 1000;
  const HISTORY_DAYS = 365;
  const MOCK_DELAY_MS = 120; // імітація затримки мережі для тестових даних
  const LIVE_FLUSH_MS = 1000; // як часто передавати живі ціни в інтерфейс

  const assetsById = new Map();
  Object.values(App.ASSETS).forEach(list => list.forEach(asset => assetsById.set(asset.id, asset)));

  // Звідки зараз беруться дані кожного розділу: 'live' або 'demo'
  const status = { stocks: 'demo', crypto: 'live' };

  // Живі ціни: яке джерело і за яким ключем (пара Binance чи тікер) шукати актив
  const STREAMS = {
    crypto: {
      keyOf: asset => asset.pair,
      start: (keys, onPrice) => App.binance.streamPrices(keys, onPrice),
      apply: (key, price) => App.binance.applyLivePrice(key, price)
    },
    stocks: {
      keyOf: asset => asset.symbol,
      start: (keys, onPrice) => App.finnhub.streamPrices(keys, onPrice),
      apply: (key, price) => App.finnhub.applyLivePrice(key, price)
    }
  };

  // ---------- тестові дані ----------

  const mockCache = new Map();

  function cached(key, create) {
    if (!mockCache.has(key)) mockCache.set(key, create());
    return mockCache.get(key);
  }

  function getMockSeries(asset, period) {
    const daily = cached(asset.id, () => App.mockGenerator.generateDaily(asset, HISTORY_DAYS));
    if (period === 'day') {
      const prevClose = daily[daily.length - 2].price;
      const lastPrice = daily[daily.length - 1].price;
      return cached(asset.id + ':day', () => App.mockGenerator.generateIntraday(asset, prevClose, lastPrice, 24));
    }
    return daily.slice(-(PERIODS[period].days + 1));
  }

  function withDelay(value) {
    return new Promise(resolve => setTimeout(() => resolve(value), MOCK_DELAY_MS));
  }

  function mockOverview(type, period) {
    return withDelay(App.ASSETS[type].map(asset => toOverviewItem(asset, getMockSeries(asset, period))));
  }

  // ---------- спільне ----------

  function percentChange(series) {
    return (series[series.length - 1].price / series[0].price - 1) * 100;
  }

  // Кількість монет в обігу: точна з CoinGecko (якщо вже завантажена), інакше з довідника
  function supplyOf(asset) {
    const coin = asset.type === 'crypto' ? App.coingecko.peek(asset.symbol) : null;
    return coin && coin.circulatingSupply ? coin.circulatingSupply : asset.supply;
  }

  function toOverviewItem(asset, series) {
    const price = series[series.length - 1].price;
    const supply = supplyOf(asset);
    return {
      ...asset,
      supply,
      price,
      change: percentChange(series),
      marketCap: price * supply,
      sparkline: series.map(point => point.price)
    };
  }

  // ---------- статистика для сторінки активу ----------

  // Мінімум і максимум ряду з датами
  function rangeOf(series) {
    let low = series[0], high = series[0];
    series.forEach(point => {
      if (point.price < low.price) low = point;
      if (point.price > high.price) high = point;
    });
    return { low: low.price, lowDate: low.time, high: high.price, highDate: high.time };
  }

  // Річна волатильність, %: стандартне відхилення щоденних логарифмічних змін ціни,
  // помножене на корінь з кількості торгових днів у році (252 для акцій, 365 для крипти)
  function annualVolatility(series, tradingDays) {
    if (series.length < 20) return null;
    const returns = [];
    for (let i = 1; i < series.length; i++) returns.push(Math.log(series[i].price / series[i - 1].price));
    const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
    return Math.sqrt(variance * tradingDays) * 100;
  }

  // ---------- криптовалюта (Binance) ----------

  async function cryptoOverview(period) {
    App.coingecko.getCoins(); // у фоні: точна кількість монет і логотипи (подія "coindata")
    const assets = App.ASSETS.crypto;
    const series = await Promise.all(assets.map(a => App.binance.getHistory(a.pair, period)));
    return assets.map((asset, i) => toOverviewItem(asset, series[i]));
  }

  // ---------- акції (Finnhub + Twelve Data) ----------

  const historyInterval = period => (period === 'day' ? '1h' : '1day');

  // Ряд цін акції за період з історії Twelve Data (якщо вона вже в кеші)
  // і поточної ціни Finnhub. Повертає null, якщо історії ще немає.
  function stockSeries(asset, period, quote) {
    const history = App.twelveData.peek(asset.symbol, historyInterval(period));

    if (period === 'day') {
      // Остання торгова сесія: від ціни закриття попереднього дня до поточної
      const sessionBars = history
        ? history.filter(p => new Date(p.time).toDateString() === new Date(history[history.length - 1].time).toDateString())
        : [];
      const start = sessionBars.length ? sessionBars[0].time - HOUR_MS : quote.time - 6.5 * HOUR_MS;
      const series = [{ time: start, price: quote.prevClose }];
      if (sessionBars.length) series.push(...sessionBars.map(p => ({ ...p })));
      else series.push({ time: start + 60 * 1000, price: quote.open });
      return withLivePrice(series, quote);
    }

    if (!history) return null;
    // Беремо останню ціну на початок періоду і всі наступні
    const from = Date.now() - PERIODS[period].days * DAY_MS;
    let startIndex = 0;
    history.forEach((point, i) => { if (point.time <= from) startIndex = i; });
    return withLivePrice(history.slice(startIndex).map(p => ({ ...p })), quote);
  }

  // Остання точка ряду — поточна ціна: або оновлюємо сьогоднішню свічку, або додаємо нову точку
  function withLivePrice(series, quote) {
    const last = series[series.length - 1];
    if (quote.time > last.time + HOUR_MS) series.push({ time: quote.time, price: quote.price });
    else last.price = quote.price;
    return series;
  }

  // Ставимо в чергу завантаження історії для всіх акцій, яких ще немає в кеші.
  // Коли частина історії приходить, повідомляємо інтерфейс подією "stockhistory".
  let historyEventTimer = null;
  function requestStockHistory(period) {
    if (!App.twelveData.isConfigured()) return;
    // Спершу найбільші компанії — вони вгорі таблиці. І спершу денна історія:
    // один її запит дає зміну одразу за тиждень, місяць і рік. Погодинна (для «дня»)
    // потрібна лише для гладкішого міні-графіка, бо зміну за день дає Finnhub
    const bySize = [...App.ASSETS.stocks].sort((a, b) => b.price * b.supply - a.price * a.supply);
    const intervals = period === 'day' ? ['1day', '1h'] : ['1day'];
    intervals.forEach(interval => bySize.forEach(asset => {
      if (App.twelveData.peek(asset.symbol, interval)) return;
      App.twelveData.getHistory(asset.symbol, interval).then(() => {
        clearTimeout(historyEventTimer);
        historyEventTimer = setTimeout(() => document.dispatchEvent(new Event('stockhistory')), 300);
      }, error => console.warn('Twelve Data:', asset.symbol, error.message));
    }));
  }

  async function stocksOverview(period) {
    const assets = App.ASSETS.stocks;
    const quotes = await App.finnhub.getQuotes(assets.map(a => a.symbol));
    requestStockHistory(period);
    return assets.map(asset => {
      const quote = quotes[asset.symbol];
      const series = stockSeries(asset, period, quote);
      return {
        ...asset,
        price: quote.price,
        // Зміна за день — від ціни закриття попереднього дня, як на біржі
        change: period === 'day'
          ? (quote.price / quote.prevClose - 1) * 100
          : (series ? percentChange(series) : null), // null — історія ще завантажується
        marketCap: quote.price * asset.supply,
        sparkline: series ? series.map(point => point.price) : null
      };
    });
  }

  async function stockHistory(asset, period) {
    if (!App.twelveData.isConfigured()) return getMockSeries(asset, period);
    await App.twelveData.getHistory(asset.symbol, historyInterval(period), { priority: true });
    const quote = (await App.finnhub.getQuotes([asset.symbol]))[asset.symbol];
    return stockSeries(asset, period, quote);
  }

  // ---------- публічний інтерфейс ----------

  const LIVE_LOADERS = {
    crypto: { canUse: () => true, overview: cryptoOverview },
    stocks: { canUse: () => App.finnhub.isConfigured(), overview: stocksOverview }
  };

  App.dataService = {
    PERIODS,

    getAssetMeta(id) {
      return assetsById.get(id) || null;
    },

    supplyOf,

    // Розрахунки статистики — окремо, щоб їх перевіряли автоматичні тести
    stats: { rangeOf, annualVolatility },

    // Фонове завантаження історії акцій (лише Twelve Data, без запитів до Finnhub)
    prefetchStockHistory() {
      if (App.finnhub.isConfigured()) requestStockHistory('week');
    },

    // Адреса логотипа: компанії — з Finnhub, монети — з CoinGecko (коли дані вже завантажені).
    // null — показуємо кольорове коло з тікером
    getLogoUrl(asset) {
      if (asset.type === 'stocks') return App.finnhub.logoUrl(asset.symbol);
      const coin = App.coingecko.peek(asset.symbol);
      return coin ? coin.image : null;
    },

    // Розширена статистика для сторінки активу. Кожна частина необов'язкова:
    // якщо джерело недоступне (немає ключа, мережі чи ліміт), поле буде null,
    // і сторінка просто не покаже відповідну плитку.
    async getAssetDetails(id) {
      const asset = assetsById.get(id);
      const live = status[asset.type] === 'live';
      // Без ключа Twelve Data річної історії акцій немає — не підставляємо тестову
      const hasHistory = !(asset.type === 'stocks' && live && !App.twelveData.isConfigured());

      // Дохідність за кожен період рахуємо з тієї самої історії, що й графік, —
      // тоді цифри на кнопках завжди збігаються зі зміною над графіком
      const periods = Object.keys(PERIODS);
      const histories = await Promise.all(periods.map(p =>
        (p === 'day' || hasHistory) ? App.dataService.getHistory(id, p) : null));
      const returns = {};
      periods.forEach((p, i) => { returns[p] = histories[i] && histories[i].length ? percentChange(histories[i]) : null; });
      const daySeries = histories[0];
      const yearSeries = histories[periods.indexOf('year')];
      const price = daySeries[daySeries.length - 1].price;

      const details = {
        price,
        returns,
        range52: yearSeries ? rangeOf(yearSeries) : null,
        volatility: yearSeries ? annualVolatility(yearSeries, asset.type === 'stocks' ? 252 : 365) : null,
        fundamentals: null,
        profile: null,
        coin: null,
        market24h: null
      };

      if (asset.type === 'stocks' && live) {
        const [metrics, profile] = await Promise.allSettled([
          App.finnhub.getMetrics(asset.symbol),
          App.finnhub.getProfile(asset.symbol)
        ]);
        details.fundamentals = metrics.status === 'fulfilled' ? metrics.value : null;
        details.profile = profile.status === 'fulfilled' ? profile.value : null;
        // 52-тижневий діапазон від Finnhub точніший: враховує ціни всередині дня
        const f = details.fundamentals;
        if (f && f.high52 && f.low52) {
          details.range52 = {
            high: Math.max(f.high52, price), highDate: f.high52Date,
            low: Math.min(f.low52, price), lowDate: f.low52Date
          };
        }
      }

      if (asset.type === 'crypto') {
        const [coins, ticker] = await Promise.allSettled([
          App.coingecko.getCoins(),
          live ? App.binance.get24h(asset.pair) : Promise.reject(new Error('demo'))
        ]);
        details.coin = coins.status === 'fulfilled' && coins.value ? coins.value[asset.symbol] || null : null;
        details.market24h = ticker.status === 'fulfilled' ? ticker.value : null;
      }
      return details;
    },

    // Звідки дані розділу: { live, provider, hint, history: { ready, total } }
    getSourceInfo(type, period) {
      if (status[type] !== 'live') return { live: false, hint: `source.demoHint.${type}` };
      if (type === 'crypto') return { live: true, provider: 'Binance', hint: 'source.liveHint' };

      if (!App.twelveData.isConfigured()) {
        return { live: true, provider: 'Finnhub', hint: 'source.liveHint.stocksNoHistory', market: App.utils.usMarketStatus() };
      }
      // Прогрес рахуємо за денною історією: її вантажимо першою, і від неї залежать зміни
      const ready = App.ASSETS.stocks.filter(a => App.twelveData.peek(a.symbol, '1day')).length;
      return {
        live: true,
        provider: 'Finnhub · Twelve Data',
        hint: 'source.liveHint.stocks',
        market: App.utils.usMarketStatus(),
        history: { ready, total: App.ASSETS.stocks.length }
      };
    },

    // Список активів розділу з ціною, зміною за період і даними для міні-графіка.
    // Для акцій change і sparkline можуть бути null, поки вантажиться історія.
    async getMarketOverview(type, period) {
      const loader = LIVE_LOADERS[type];
      if (loader.canUse()) {
        try {
          const items = await loader.overview(period);
          status[type] = 'live';
          return items;
        } catch (error) {
          // Немає інтернету, неправильний ключ або вичерпано ліміт — сайт не ламається
          console.warn('Живі дані недоступні, показуємо тестові:', error);
        }
      }
      status[type] = 'demo';
      return mockOverview(type, period);
    },

    // Історія цін одного активу: [{ time, price }]
    async getHistory(id, period) {
      const asset = assetsById.get(id);
      if (!asset) return [];
      if (status[asset.type] === 'live') {
        try {
          if (asset.type === 'crypto') return await App.binance.getHistory(asset.pair, period);
          return await stockHistory(asset, period);
        } catch (error) {
          console.warn('Живі дані недоступні, показуємо тестові:', error);
        }
      }
      return withDelay(getMockSeries(asset, period));
    },

    // Підписка на живі ціни розділу. onUpdate([{ id, price }]) викликається
    // не частіше ніж раз на секунду. Повертає функцію відписки.
    subscribeLive(type, onUpdate) {
      if (status[type] !== 'live') return () => {};

      const stream = STREAMS[type];
      const assetsByKey = new Map(App.ASSETS[type].map(asset => [stream.keyOf(asset), asset]));
      const pending = new Map();
      let flushTimer = null;

      const stopStream = stream.start([...assetsByKey.keys()], (key, price) => {
        const asset = assetsByKey.get(key);
        if (!asset) return;
        stream.apply(key, price);
        pending.set(asset.id, price);
        // Ціни приходять поодинці; збираємо їх і передаємо пачкою, щоб не перемальовувати сторінку щоразу
        if (!flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = null;
            const updates = [...pending].map(([id, value]) => ({ id, price: value }));
            pending.clear();
            onUpdate(updates);
          }, LIVE_FLUSH_MS);
        }
      });

      return () => {
        stopStream();
        clearTimeout(flushTimer);
      };
    },

    // Пошук за тікером або назвою одразу серед акцій і криптовалют
    search(query, limit = 8) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const scored = [];
      assetsById.forEach(asset => {
        const symbol = asset.symbol.toLowerCase();
        const name = asset.name.toLowerCase();
        let score = -1;
        if (symbol === q) score = 0;
        else if (symbol.startsWith(q)) score = 1;
        else if (name.startsWith(q)) score = 2;
        else if (name.includes(q) || symbol.includes(q)) score = 3;
        if (score >= 0) scored.push({ asset, score });
      });
      return scored
        .sort((a, b) => a.score - b.score || a.asset.symbol.localeCompare(b.asset.symbol))
        .slice(0, limit)
        .map(item => item.asset);
    }
  };
})(window.App);
