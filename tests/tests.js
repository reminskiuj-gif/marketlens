// Автоматичні тести логіки MarketLens. Запуск: відкрити tests/index.html через локальний сервер.
// Результати показуються в таблиці й доступні як window.testResults.
(function (App) {
  'use strict';

  const tests = [];
  const test = (id, group, name, fn) => tests.push({ id, group, name, fn });

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }
  function assertEqual(actual, expected, label = '') {
    assert(actual === expected, `${label} очікувалось ${JSON.stringify(expected)}, отримано ${JSON.stringify(actual)}`);
  }
  function assertClose(actual, expected, eps, label = '') {
    assert(Math.abs(actual - expected) <= eps, `${label} очікувалось ≈${expected}, отримано ${actual}`);
  }
  // Intl ставить нерозривні пробіли — для порівняння замінюємо їх звичайними
  const plain = s => s.replace(/[  ]/g, ' ');

  const { utils, i18n, dataService, mockGenerator, compareView } = App;

  // ---------- форматування ----------
  test('U01', 'utils', 'Ціна ≥ $1: два знаки після коми, роздільник тисяч (uk)', () => {
    i18n.setLanguage('uk');
    assertEqual(plain(utils.formatPrice(1234.5)), '$1 234,50');
  });
  test('U02', 'utils', 'Ціна < $1: 4 значущі цифри (SHIB)', () => {
    assertEqual(plain(utils.formatPrice(0.000018)), '$0,000018');
  });
  test('U03', 'utils', 'Відсотки зі знаком і типографським мінусом', () => {
    assertEqual(utils.formatPercent(2.5), '+2,50%');
    assertEqual(utils.formatPercent(-1.234), '−1,23%');
    assertEqual(utils.formatPercent(0), '0,00%');
  });
  test('U04', 'utils', 'Формат чисел змінюється з мовою (en)', () => {
    i18n.setLanguage('en');
    const price = utils.formatPrice(1234.5);
    i18n.setLanguage('uk');
    assertEqual(price, '$1,234.50');
  });
  test('U05', 'utils', 'Некоректні значення показуються як «—»', () => {
    assertEqual(utils.formatPrice(NaN), '—');
    assertEqual(utils.formatPercent(null), '—');
  });
  test('U06', 'utils', 'escapeHtml екранує спецсимволи (захист від XSS)', () => {
    assertEqual(utils.escapeHtml('<img src=x onerror="a">'), '&lt;img src=x onerror=&quot;a&quot;&gt;');
  });
  test('U07', 'utils', 'Генератор випадкових чисел детермінований', () => {
    const a = utils.createRandom(42), b = utils.createRandom(42);
    for (let i = 0; i < 5; i++) assertEqual(a(), b(), `крок ${i}:`);
  });

  // ---------- переклади ----------
  test('I01', 'i18n', 'Підстановка параметрів у переклад', () => {
    assertEqual(i18n.t('tray.count', { count: 2, max: 5 }), '2 з 5');
    i18n.setLanguage('en');
    const en = i18n.t('tray.count', { count: 2, max: 5 });
    i18n.setLanguage('uk');
    assertEqual(en, '2 of 5');
  });
  test('I02', 'i18n', 'Ключі, які використовує інтерфейс, є в обох мовах (uk і en)', () => {
    // Словники приватні, тому перевіряємо через t(): для відсутнього ключа вона повертає сам ключ
    const keys = ['nav.stocks', 'nav.crypto', 'tray.slot.stocks', 'tray.slot.crypto', 'compare.share',
      'compare.loading', 'source.live', 'source.demo', 'source.historyLoading', 'movers.noHistory',
      'toast.linkCopied', 'category.stable', ...App.ASSETS.stocks.concat(App.ASSETS.crypto).map(a => 'category.' + a.category)];
    ['uk', 'en'].forEach(lang => {
      i18n.setLanguage(lang);
      keys.forEach(key => assert(i18n.t(key) !== key, `немає ключа ${key} у мові ${lang}`));
    });
    i18n.setLanguage('uk');
  });
  test('I03', 'i18n', 'Невідомий ключ повертається як є (сайт не ламається)', () => {
    assertEqual(i18n.t('no.such.key'), 'no.such.key');
  });

  // ---------- довідник активів ----------
  test('A01', 'assets', '30 акцій і 20 криптовалют, id унікальні', () => {
    assertEqual(App.ASSETS.stocks.length, 30, 'акцій:');
    assertEqual(App.ASSETS.crypto.length, 20, 'криптовалют:');
    const ids = [...App.ASSETS.stocks, ...App.ASSETS.crypto].map(a => a.id);
    assertEqual(new Set(ids).size, ids.length, 'унікальних id:');
  });
  test('A02', 'assets', 'Кожна криптовалюта має пару Binance, кожна акція — кількість акцій', () => {
    App.ASSETS.crypto.forEach(a => assert(/^[A-Z]+(USDT|DAI)$/.test(a.pair), `${a.symbol}: пара ${a.pair}`));
    App.ASSETS.stocks.forEach(a => assert(a.supply > 0, `${a.symbol}: supply`));
  });

  // ---------- тестові дані ----------
  test('M01', 'mock', 'Денна історія: 366 точок, остання = поточна ціна', () => {
    const asset = App.ASSETS.stocks[0];
    const series = mockGenerator.generateDaily(asset, 365);
    assertEqual(series.length, 366, 'точок:');
    assertClose(series[series.length - 1].price, asset.price, 1e-6, 'остання ціна:');
    assert(series.every(p => p.price > 0), 'усі ціни додатні');
    assert(series.every((p, i) => i === 0 || p.time > series[i - 1].time), 'час зростає');
  });
  test('M02', 'mock', 'Погодинна історія починається з учорашньої ціни і закінчується сьогоднішньою', () => {
    const asset = App.ASSETS.crypto[0];
    const series = mockGenerator.generateIntraday(asset, 100, 110, 24);
    assertEqual(series.length, 25, 'точок:');
    assertClose(series[0].price, 100, 1e-9, 'перша:');
    assertClose(series[24].price, 110, 1e-9, 'остання:');
  });
  test('M03', 'mock', 'Стейблкоїн тримається біля $1 (відхилення < 2%)', () => {
    const usdt = App.ASSETS.crypto.find(a => a.symbol === 'USDT');
    const series = mockGenerator.generateDaily(usdt, 365);
    assert(series.every(p => Math.abs(p.price - 1) < 0.02), 'ціна вийшла за межі 0,98–1,02');
  });

  // ---------- пошук ----------
  test('S01', 'search', 'Точний тікер іде першим', () => {
    assertEqual(dataService.search('btc')[0].id, 'crypto:BTC');
    assertEqual(dataService.search('AAPL')[0].id, 'stocks:AAPL');
  });
  test('S02', 'search', 'Пошук за назвою, без урахування регістру', () => {
    assert(dataService.search('apple').some(a => a.id === 'stocks:AAPL'), 'Apple не знайдено');
    assert(dataService.search('BiTcOiN').some(a => a.id === 'crypto:BTC'), 'Bitcoin не знайдено');
  });
  test('S03', 'search', 'Порожній запит і запит без збігів повертають порожній список', () => {
    assertEqual(dataService.search('').length, 0, 'порожній:');
    assertEqual(dataService.search('   ').length, 0, 'пробіли:');
    assertEqual(dataService.search('zzzzqq').length, 0, 'без збігів:');
  });
  test('S04', 'search', 'Результатів не більше 8', () => {
    assert(dataService.search('a').length <= 8, 'більше 8 результатів');
  });

  // ---------- метрики порівняння ----------
  test('C01', 'compare', 'Зміна, максимум, мінімум і найбільше просідання', () => {
    const series = [100, 120, 90, 110].map((price, i) => ({ time: i, price }));
    const m = App.utils.seriesMetrics(series);
    assertClose(m.change, 10, 1e-9, 'зміна:');
    assertEqual(m.high, 120, 'максимум:');
    assertEqual(m.low, 90, 'мінімум:');
    assertClose(m.maxDrawdown, -25, 1e-9, 'просідання:');
  });
  test('C02', 'compare', 'Ряди різної частоти зводяться до спільної сітки', () => {
    const hourly = Array.from({ length: 25 }, (_, i) => ({ time: i * 3600e3, price: 100 + i }));
    const daily = [{ time: 0, price: 50 }, { time: 24 * 3600e3, price: 60 }];
    const { times, values } = compareView.alignSeries([hourly, daily], 80);
    assertEqual(times.length, 80, 'точок сітки:');
    assertEqual(values[0][0], 100, 'початок 1:');
    assertEqual(values[0][79], 124, 'кінець 1:');
    assertEqual(values[1][0], 50, 'початок 2:');
    assertEqual(values[1][79], 60, 'кінець 2:');
  });
  test('C03', 'compare', 'Біржа закрита: остання ціна акції тримається до кінця сітки', () => {
    const stock = [{ time: 0, price: 100 }, { time: 5, price: 90 }];      // закінчилась раніше
    const crypto = [{ time: 0, price: 10 }, { time: 10, price: 12 }];    // торгується далі
    const { values } = compareView.alignSeries([stock, crypto], 11);
    assertEqual(values[0][10], 90, 'остання ціна акції:');
    assertEqual(values[1][10], 12, 'остання ціна крипти:');
  });

  // ---------- сервіс даних (тестові дані акцій) ----------
  test('D01', 'data', 'Без ключа Finnhub акції повертаються з тестових даних', async () => {
    assert(!App.finnhub.isConfigured(), 'ключ не мав бути підключений у тестах');
    const items = await dataService.getMarketOverview('stocks', 'week');
    assertEqual(items.length, 30, 'акцій:');
    assert(items.every(i => typeof i.change === 'number' && i.sparkline.length === 8), 'зміна і графік за тиждень');
    assertEqual(dataService.getSourceInfo('stocks', 'week').live, false, 'позначка live:');
  });
  test('D02', 'data', 'Капіталізація = ціна × кількість акцій', async () => {
    const items = await dataService.getMarketOverview('stocks', 'day');
    items.forEach(i => assertClose(i.marketCap, i.price * i.supply, 1, `${i.symbol}:`));
  });

  // ---------- статистика активу ----------
  test('ST01', 'stats', 'Біржа США: відкрита в четвер о 13:23 за Нью-Йорком, до закриття 157 хв', () => {
    const s = utils.usMarketStatus(new Date('2026-12-03T18:23:00Z')); // зимовий час, UTC−5
    assertEqual(s.open, true, 'open:');
    assertEqual(s.minutesLeft, 157, 'minutesLeft:');
  });
  test('ST02', 'stats', 'Біржа США: закрита у вихідні та вночі', () => {
    assertEqual(utils.usMarketStatus(new Date('2026-12-05T18:00:00Z')).open, false, 'субота:');
    assertEqual(utils.usMarketStatus(new Date('2026-12-03T22:00:00Z')).open, false, 'четвер 17:00 NY:');
  });
  test('ST03', 'stats', 'Біржа США: літній час враховано (відкриття о 13:30 UTC у липні)', () => {
    assertEqual(utils.usMarketStatus(new Date('2026-07-01T13:29:00Z')).open, false, '9:29 NY:');
    assertEqual(utils.usMarketStatus(new Date('2026-07-01T13:30:00Z')).open, true, '9:30 NY:');
  });
  test('ST04', 'stats', 'Волатильність: незмінна ціна — 0%, сильніші коливання — більше число', () => {
    const { annualVolatility } = dataService.stats;
    const flat = Array.from({ length: 30 }, (_, i) => ({ time: i, price: 100 }));
    const calm = Array.from({ length: 30 }, (_, i) => ({ time: i, price: i % 2 ? 101 : 100 }));
    const wild = Array.from({ length: 30 }, (_, i) => ({ time: i, price: i % 2 ? 110 : 100 }));
    assertClose(annualVolatility(flat, 365), 0, 1e-9, 'flat:');
    assert(annualVolatility(wild, 365) > annualVolatility(calm, 365), 'wild має бути більше calm');
    assertEqual(annualVolatility(flat.slice(0, 10), 365), null, 'короткий ряд:');
  });
  test('ST05', 'stats', 'Діапазон: мінімум і максимум ряду з датами', () => {
    const r = dataService.stats.rangeOf([{ time: 1, price: 5 }, { time: 2, price: 2 }, { time: 3, price: 9 }, { time: 4, price: 7 }]);
    assertEqual(r.low, 2, 'low:'); assertEqual(r.lowDate, 2, 'lowDate:');
    assertEqual(r.high, 9, 'high:'); assertEqual(r.highDate, 3, 'highDate:');
  });
  test('ST06', 'stats', 'Кожен актив має опис українською та англійською', () => {
    [...App.ASSETS.stocks, ...App.ASSETS.crypto].forEach(a => {
      assert(App.DESCRIPTIONS.uk[a.symbol], `немає опису uk для ${a.symbol}`);
      assert(App.DESCRIPTIONS.en[a.symbol], `немає опису en для ${a.symbol}`);
    });
  });
  test('ST07', 'stats', 'Ключі нових блоків (статистика, підказки, біржа) є в обох мовах', () => {
    const keys = ['asset.keyStats', 'asset.range52', 'stat.pe', 'hint.pe', 'stat.ath', 'hint.ath', 'market.open',
      'market.closed', 'movers.noGainers', 'onb.title', 'portfolio.periodChange', 'compare.whatIf'];
    ['uk', 'en'].forEach(lang => {
      i18n.setLanguage(lang);
      keys.forEach(key => assert(i18n.t(key) !== key, `немає ключа ${key} у мові ${lang}`));
    });
    i18n.setLanguage('uk');
  });

  // ---------- запуск ----------
  async function run() {
    const results = [];
    for (const t of tests) {
      const started = performance.now();
      try {
        await t.fn();
        results.push({ ...t, ok: true, detail: `${(performance.now() - started).toFixed(1)} мс` });
      } catch (error) {
        results.push({ ...t, ok: false, detail: error.message });
      }
    }
    i18n.setLanguage('uk');

    document.getElementById('results').innerHTML = results.map(r => `<tr>
      <td>${r.id}</td><td>${r.group}</td><td>${utils.escapeHtml(r.name)}</td>
      <td class="${r.ok ? 'pass' : 'fail'}">${r.ok ? 'PASS' : 'FAIL'}</td>
      <td><code>${utils.escapeHtml(r.detail)}</code></td></tr>`).join('');
    const passed = results.filter(r => r.ok).length;
    document.getElementById('summary').textContent = `Пройдено ${passed} з ${results.length}`;
    document.getElementById('summary').className = passed === results.length ? 'pass' : 'fail';
    window.testResults = results.map(({ id, group, name, ok, detail }) => ({ id, group, name, ok, detail }));
  }

  run();
})(window.App);
