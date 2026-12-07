// Детальна сторінка активу: ціна, великий графік за період, основні показники
// і схожі активи. Відкривається за адресою #/asset/<id> (див. route() в app.js).
window.App = window.App || {};

(function (App) {
  'use strict';

  const { store, ui, dataService } = App;
  const { formatPrice, formatPercent, formatCompact, formatAmount, formatAxisDate, formatFullDate,
    formatDate, escapeHtml, seriesMetrics } = App.utils;
  const { t } = App.i18n;

  const els = {};
  let chart = null;
  let assetId = null; // актив, відкритий зараз; null — сторінка схована
  let period = 'week';
  let series = null; // ряд цін за обраний період
  let requestId = 0;
  let details = null; // розширена статистика (dataService.getAssetDetails)
  let detailsRequestId = 0;

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function init() {
    els.page = document.getElementById('asset-page');
    els.back = document.getElementById('asset-back');
    els.title = document.getElementById('asset-title');
    els.price = document.getElementById('asset-price');
    els.change = document.getElementById('asset-change');
    els.compare = document.getElementById('asset-compare');
    els.period = document.getElementById('asset-period');
    els.chartBox = els.page.querySelector('.asset-chart-box');
    els.canvas = document.getElementById('asset-chart');
    els.stats = document.getElementById('asset-stats');
    els.similarCard = document.getElementById('asset-similar-card');
    els.similarTitle = document.getElementById('asset-similar-title');
    els.similar = document.getElementById('asset-similar');
    els.returns = document.getElementById('asset-returns');
    els.range = document.getElementById('asset-range');
    els.key = document.getElementById('asset-key');
    els.keySource = document.getElementById('asset-key-source');
    els.aboutTitle = document.getElementById('asset-about-title');
    els.aboutText = document.getElementById('asset-about-text');
    els.facts = document.getElementById('asset-facts');

    // Клік по дохідності за період перемикає графік на цей період
    els.returns.addEventListener('click', event => {
      const button = event.target.closest('[data-period]');
      if (!button || button.dataset.period === period) return;
      period = button.dataset.period;
      renderPeriodSwitch();
      renderReturns();
      load();
    });

    // Повертаємось до таблиці й підсвічуємо рядок, з якого прийшли
    els.back.addEventListener('click', () => {
      const id = assetId;
      App.actions.showMarket();
      App.actions.goToAsset(id);
    });
    els.compare.addEventListener('click', () => App.actions.toggleCompare(assetId));
    // Ціна покупки за замовчуванням — поточна ціна з графіка
    document.getElementById('asset-portfolio').addEventListener('click', () => {
      App.portfolioView.openPurchaseForm(assetId, series && series[series.length - 1].price);
    });
    els.similar.addEventListener('click', event => {
      const link = event.target.closest('[data-details-id]');
      if (link) App.actions.openDetails(link.dataset.detailsId);
    });

    store.subscribe((state, changed) => {
      if (!assetId) return;
      if (changed.includes('compare')) renderCompareButton();
      if (changed.includes('lang')) {
        renderStatic();
        if (series) renderData();
        if (details) renderDetails();
      }
    });

    // Кольори графіка беруться з теми, тому при її зміні перемальовуємо
    document.addEventListener('themechange', () => {
      if (assetId && series) renderChart();
    });
  }

  function open(id) {
    const isNewAsset = id !== assetId;
    assetId = id;
    els.page.hidden = false;
    if (!isNewAsset) return;
    // Графік за день мало що каже про актив, тому сторінка відкривається щонайменше на місяці
    period = store.get().period === 'day' || store.get().period === 'week' ? 'month' : store.get().period;
    window.scrollTo(0, 0);
    details = null;
    renderStatic();
    load();
    loadDetails();
  }

  function close() {
    if (!assetId) return;
    assetId = null;
    series = null;
    details = null;
    requestId++; // відповідь, яка ще в дорозі, вже не потрібна
    detailsRequestId++;
    if (chart) {
      chart.destroy();
      chart = null;
    }
    els.page.hidden = true;
    document.title = t('meta.title');
  }

  // Усе, що не залежить від періоду: назва, кнопки, схожі активи
  function renderStatic() {
    const asset = dataService.getAssetMeta(assetId);
    document.title = t('asset.pageTitle', { name: asset.name, symbol: asset.symbol });
    els.back.textContent = '← ' + t('asset.back.' + asset.type);
    els.title.innerHTML = `${ui.logo(asset, 'lg')}
      <div>
        <h1>${escapeHtml(asset.name)}</h1>
        <div class="asset-subtitle">
          <strong>${escapeHtml(asset.symbol)}</strong>${ui.typeTag(asset.type)}<span>${ui.category(asset)}</span>
        </div>
      </div>`;
    els.canvas.setAttribute('aria-label', t('asset.chartLabel', { name: asset.name }));
    renderPeriodSwitch();
    renderCompareButton();
    renderSimilar(asset);
  }

  // Період сторінки активу не змінює період головного екрана
  function renderPeriodSwitch() {
    ui.periodSwitch(els.period, period, value => {
      period = value;
      renderPeriodSwitch();
      renderReturns();
      load();
    });
  }

  function renderCompareButton() {
    const selected = store.get().compare.includes(assetId);
    els.compare.textContent = (selected ? '✓ ' : '+ ') + t(selected ? 'compare.remove' : 'compare.add');
    els.compare.classList.toggle('btn-primary', !selected);
    els.compare.classList.toggle('btn-ghost', selected);
  }

  // Активи того ж розділу і сектору (категорії)
  function renderSimilar(asset) {
    const similar = App.ASSETS[asset.type].filter(a => a.category === asset.category && a.id !== asset.id);
    els.similarCard.hidden = !similar.length;
    els.similarTitle.textContent = t('asset.similar.' + asset.type, { category: ui.category(asset) });
    els.similar.innerHTML = similar.map(a => `<button type="button" class="similar-item" data-details-id="${a.id}">
      ${ui.logo(a, 'sm')}${ui.assetName(a)}
    </button>`).join('');
  }

  async function load() {
    const currentRequest = ++requestId;
    renderSkeleton();
    await App.actions.whenMarketLoaded();
    let data = [];
    try {
      data = await dataService.getHistory(assetId, period);
    } catch (error) {
      console.warn('Історія цін недоступна:', error);
    }
    if (currentRequest !== requestId) return; // за цей час відкрили інший актив чи період
    if (!data.length) {
      // Даних немає зовсім — замість вічного скелетона показуємо повідомлення з повтором
      els.chartBox.classList.remove('is-loading');
      els.chartBox.querySelector('.skeleton')?.remove();
      els.chartBox.insertAdjacentHTML('afterbegin', `<div class="skeleton chart-error">${t('asset.historyError')}
        <button type="button" class="btn btn-ghost" data-retry>${t('alert.retry')}</button></div>`);
      els.chartBox.querySelector('[data-retry]').addEventListener('click', load);
      els.price.textContent = '—';
      els.change.textContent = '';
      return;
    }
    // Копія, щоб живі ціни не змінювали кеш сервісу даних
    series = data.map(point => ({ ...point }));
    renderData();
  }

  function renderSkeleton() {
    if (chart) {
      chart.destroy();
      chart = null;
    }
    els.chartBox.classList.add('is-loading');
    els.canvas.hidden = true;
    els.chartBox.querySelector('.skeleton')?.remove();
    els.chartBox.insertAdjacentHTML('afterbegin', '<span class="skeleton" aria-hidden="true"></span>');
    els.price.innerHTML = '<span class="skeleton"></span>';
    els.change.innerHTML = '<span class="skeleton"></span>';
    els.stats.innerHTML = statTiles().map(([label]) => statTile(label, '<span class="skeleton"></span>')).join('');
  }

  function renderData() {
    els.chartBox.classList.remove('is-loading');
    els.chartBox.querySelector('.skeleton')?.remove();
    els.canvas.hidden = false;
    renderQuote();
    renderChart();
    renderStats();
  }

  function renderQuote() {
    const metrics = seriesMetrics(series);
    els.price.textContent = formatPrice(metrics.end);
    els.change.innerHTML = `${ui.change(metrics.change)}<span class="muted">${ui.periodLong(period)}</span>
      <span class="what-if muted">${t('asset.whatIf', { value: formatPrice(1000 * (1 + metrics.change / 100)) })}</span>`;
  }

  // Плитки показників за обраний період: [назва, функція, що повертає значення].
  // Капіталізація й кількість в обігу не залежать від періоду — вони в блоці «Ключові показники»
  function statTiles() {
    return [
      [t('compare.start'), m => formatPrice(m.start)],
      [t('compare.high'), m => formatPrice(m.high)],
      [t('compare.low'), m => formatPrice(m.low)],
      [t('compare.drawdown'), m => formatPercent(m.maxDrawdown)]
    ];
  }

  function statTile(label, value) {
    return `<div class="card stat"><div class="stat-label">${label}</div><div class="stat-value">${value}</div></div>`;
  }

  function renderStats() {
    const metrics = seriesMetrics(series);
    els.stats.innerHTML = statTiles().map(([label, value]) => statTile(label, value(metrics))).join('');
  }

  function renderChart() {
    const metrics = seriesMetrics(series);
    const isUp = metrics.change >= 0;
    const lineColor = cssVar(isUp ? '--up' : '--down');
    const fillColor = cssVar(isUp ? '--up-soft' : '--down-soft');
    const textColor = cssVar('--muted');
    const gridColor = cssVar('--border');
    const labels = series.map(point => point.time);

    if (chart) chart.destroy();
    chart = new Chart(els.canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          data: series.map(point => point.price),
          borderColor: lineColor,
          borderWidth: 2.2,
          pointRadius: 0,
          pointHoverRadius: 5,
          pointHoverBackgroundColor: lineColor,
          tension: 0.25,
          fill: true,
          // Заливка під лінією: від напівпрозорого кольору вгорі до прозорого внизу
          backgroundColor: context => {
            const { ctx, chartArea } = context.chart;
            if (!chartArea) return null;
            const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            gradient.addColorStop(0, fillColor);
            gradient.addColorStop(1, 'transparent');
            return gradient;
          }
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 500 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            displayColors: false,
            callbacks: {
              title: ctx => formatFullDate(labels[ctx[0].dataIndex], period),
              label: ctx => formatPrice(ctx.parsed.y)
            }
          }
        },
        scales: {
          x: {
            ticks: {
              color: textColor,
              maxTicksLimit: 8,
              maxRotation: 0,
              callback: (value, index) => formatAxisDate(labels[index], period)
            },
            grid: { display: false }
          },
          y: {
            position: 'right',
            ticks: { color: textColor, callback: value => formatPrice(value) },
            grid: { color: gridColor },
            border: { display: false }
          }
        }
      }
    });
  }

  // Нові ціни з біржі: оновлюємо ціну, зміну, останню точку графіка і показники
  function updateLive(updates) {
    if (!assetId || !series) return;
    const update = updates.find(item => item.id === assetId);
    if (!update) return;
    series[series.length - 1].price = update.price;
    renderQuote();
    renderStats();
    if (details) {
      details.price = update.price;
      renderRange();
    }
    if (chart) {
      chart.data.datasets[0].data[series.length - 1] = update.price;
      chart.update('none');
    }
  }

  // ---------- розширена статистика ----------

  async function loadDetails() {
    const currentRequest = ++detailsRequestId;
    renderDetailsSkeleton();
    await App.actions.whenMarketLoaded();
    let data = null;
    try {
      data = await dataService.getAssetDetails(assetId);
    } catch (error) {
      console.warn('Статистика активу недоступна:', error);
    }
    if (currentRequest !== detailsRequestId) return;
    details = data;
    renderDetails();
  }

  function renderDetailsSkeleton() {
    const asset = dataService.getAssetMeta(assetId);
    els.returns.innerHTML = Object.keys(dataService.PERIODS)
      .map(id => `<button type="button" class="return-pill" data-period="${id}"><span>${ui.periodName(id)}</span><span class="skeleton"></span></button>`)
      .join('');
    els.range.innerHTML = '<span class="skeleton range-skeleton"></span>';
    els.key.innerHTML = Array.from({ length: 6 }, () => keyTile('<span class="skeleton"></span>', '<span class="skeleton"></span>')).join('');
    els.keySource.textContent = '';
    renderAbout(asset);
  }

  function renderDetails() {
    const asset = dataService.getAssetMeta(assetId);
    if (!details) {
      els.returns.innerHTML = '';
      els.range.innerHTML = '';
      els.key.innerHTML = `<p class="muted asset-key-empty">${t('asset.detailsUnavailable')}</p>`;
      renderAbout(asset);
      return;
    }
    renderReturns();
    renderRange();
    renderKeyStats(asset);
    renderAbout(asset);
  }

  function renderReturns() {
    if (!details) return;
    els.returns.innerHTML = Object.keys(dataService.PERIODS).map(id => {
      const value = details.returns[id];
      return `<button type="button" class="return-pill ${id === period ? 'is-active' : ''}" data-period="${id}"
        aria-pressed="${id === period}">
        <span>${ui.periodName(id)}</span>${value === null ? '<span class="muted">—</span>' : ui.change(value)}
      </button>`;
    }).join('');
  }

  // Смуга 52-тижневого діапазону: де зараз ціна між мінімумом і максимумом за рік
  function renderRange() {
    const r = details && details.range52;
    if (!r) {
      els.range.innerHTML = '';
      return;
    }
    const price = details.price;
    const position = r.high > r.low ? Math.min(100, Math.max(0, (price - r.low) / (r.high - r.low) * 100)) : 50;
    const fromHigh = (price / r.high - 1) * 100;
    const date = time => (time ? formatDate(time) : '');
    els.range.innerHTML = `
      <div class="range-head">
        <span class="stat-label">${t('asset.range52')}${hint('hint.range52')}</span>
        <span class="muted small">${t('asset.range52.fromHigh', { value: formatPercent(fromHigh) })}</span>
      </div>
      <div class="range-track" role="img" aria-label="${escapeHtml(t('asset.range52.aria', { low: formatPrice(r.low), high: formatPrice(r.high), price: formatPrice(price) }))}">
        <span class="range-fill" style="width:${position}%"></span>
        <span class="range-marker" style="left:${position}%" title="${formatPrice(price)}"></span>
      </div>
      <div class="range-ends">
        <span><b>${formatPrice(r.low)}</b><small>${t('asset.range52.low')} · ${date(r.lowDate)}</small></span>
        <span><b>${formatPrice(r.high)}</b><small>${t('asset.range52.high')} · ${date(r.highDate)}</small></span>
      </div>`;
  }

  // Плитки ключових показників; ті, для яких немає даних, не показуємо
  function renderKeyStats(asset) {
    const tiles = [];
    const add = (labelKey, value, hintKey, sub) => {
      if (value === null || value === undefined) return;
      tiles.push(keyTile(t(labelKey) + hint(hintKey), value, sub));
    };
    const pct = value => (value === null ? null : formatPercent(value).replace(/^\+/, ''));

    if (asset.type === 'stocks') {
      const f = details.fundamentals || {};
      add('table.marketCap', formatCompact(details.price * asset.supply), 'hint.marketCap');
      add('asset.supply.stocks', formatAmount(asset.supply), 'hint.shares');
      add('stat.pe', f.pe !== null && f.pe !== undefined ? f.pe.toLocaleString(App.i18n.getLocale(), { maximumFractionDigits: 1 }) : null, 'hint.pe');
      add('stat.eps', f.eps !== null && f.eps !== undefined ? formatPrice(f.eps) : null, 'hint.eps');
      add('stat.dividend', f.dividendYield !== null && f.dividendYield !== undefined
        ? (f.dividendYield > 0 ? pct(f.dividendYield) : t('stat.noDividend')) : null, 'hint.dividend');
      add('stat.beta', f.beta !== null && f.beta !== undefined ? f.beta.toLocaleString(App.i18n.getLocale(), { maximumFractionDigits: 2 }) : null, 'hint.beta');
      add('stat.volatility', details.volatility !== null ? pct(details.volatility) : null, 'hint.volatility');
      add('stat.avgVolume', f.avgVolume ? formatAmount(f.avgVolume) : null, 'hint.avgVolume');
      add('stat.revenueGrowth', f.revenueGrowth !== null && f.revenueGrowth !== undefined ? formatPercent(f.revenueGrowth) : null, 'hint.revenueGrowth');
      add('stat.netMargin', f.netMargin !== null && f.netMargin !== undefined ? pct(f.netMargin) : null, 'hint.netMargin');
      els.keySource.textContent = details.fundamentals ? t('asset.source.stocks') : t('asset.source.stocksLimited');
    } else {
      const c = details.coin || {};
      const supply = dataService.supplyOf(asset);
      add('stat.rank', c.rank ? '#' + c.rank : null, 'hint.rank');
      add('table.marketCap', formatCompact(details.price * supply), 'hint.marketCap');
      add('stat.volume24h', c.volume24h ? formatCompact(c.volume24h) : null, 'hint.volume24h');
      add('stat.volatility', details.volatility !== null ? pct(details.volatility) : null, 'hint.volatility');
      if (c.ath) {
        add('stat.ath', formatPrice(c.ath), 'hint.ath',
          `${formatPercent((details.price / c.ath - 1) * 100)} · ${formatDate(c.athDate)}`);
      }
      add('stat.supply', formatAmount(supply), 'hint.supply',
        c.maxSupply ? t('stat.ofMax', { max: formatAmount(c.maxSupply), percent: Math.round(supply / c.maxSupply * 100) }) : t('stat.noMax'));
      if (details.market24h) {
        add('stat.range24h', `${formatPrice(details.market24h.low)} – ${formatPrice(details.market24h.high)}`, 'hint.range24h');
      }
      els.keySource.textContent = t('asset.source.crypto');
    }
    els.key.innerHTML = tiles.join('');
  }

  function renderAbout(asset) {
    els.aboutTitle.textContent = t('asset.about.' + asset.type);
    const texts = App.DESCRIPTIONS[App.i18n.getLanguage()] || App.DESCRIPTIONS.uk;
    els.aboutText.textContent = texts[asset.symbol] || '';

    const facts = [[t('about.category.' + asset.type), ui.category(asset)]];
    const p = details && details.profile;
    if (p) {
      if (p.industry) facts.push([t('about.industry'), escapeHtml(p.industry)]);
      if (p.exchange) facts.push([t('about.exchange'), escapeHtml(p.exchange)]);
      if (p.ipo) facts.push([t('about.ipo'), String(new Date(p.ipo).getFullYear())]);
      if (p.country) facts.push([t('about.country'), escapeHtml(p.country)]);
      if (p.website && /^https?:\/\//.test(p.website)) {
        const host = p.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
        facts.push([t('about.website'), `<a href="${escapeHtml(p.website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(host)}</a>`]);
      }
    }
    const c = details && details.coin;
    if (c && asset.type === 'crypto') {
      facts.push([t('about.maxSupply'), c.maxSupply ? formatAmount(c.maxSupply) : t('stat.noMax')]);
    }
    els.facts.innerHTML = facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
  }

  function keyTile(label, value, sub) {
    return `<div class="key-stat"><div class="stat-label">${label}</div><div class="stat-value">${value}</div>${sub ? `<div class="stat-sub">${sub}</div>` : ''}</div>`;
  }

  // Значок «?» з поясненням терміна для новачків (видно при наведенні або фокусі з клавіатури)
  function hint(key) {
    const text = escapeHtml(t(key));
    return ` <span class="hint" tabindex="0" role="note" aria-label="${text}" data-hint="${text}">?</span>`;
  }

  App.assetView = { init, open, close, updateLive };
})(window.App);
