// Нижня панель порівняння (як "кошик порівняння" в інтернет-магазинах).
window.App = window.App || {};

(function (App) {
  'use strict';

  const { store, ui, dataService } = App;
  const { escapeHtml } = App.utils;
  const { t } = App.i18n;
  const els = {};

  function render() {
    const ids = store.get().compare;
    const max = App.actions.MAX_COMPARE;
    const visible = ids.length > 0;

    els.tray.hidden = !visible;
    document.body.classList.toggle('has-tray', visible);
    if (!visible) return;

    // Акції й криптовалюта — окремими групами, щоб одразу було видно, що з чого обрано
    els.items.innerHTML = ['stocks', 'crypto'].map(type => {
      const assets = ids.map(id => dataService.getAssetMeta(id)).filter(asset => asset.type === type);
      const chips = assets.map(asset => `<div class="tray-chip">
        ${ui.logo(asset, 'sm')}
        <strong>${escapeHtml(asset.symbol)}</strong>
        <button data-remove-id="${asset.id}" aria-label="${t('common.remove')} ${escapeHtml(asset.name)}" title="${t('common.remove')}">✕</button>
      </div>`);
      // Порожня група підказує, де додати: клік відкриває потрібний розділ
      if (!chips.length && ids.length < max) {
        chips.push(`<button class="tray-slot" data-open-tab="${type}">${t('tray.slot.' + type)}</button>`);
      }
      return `<div class="tray-group tray-group-${type}">
        <span class="tray-group-label">${t('nav.' + type)}</span>
        <div class="tray-group-items">${chips.join('')}</div>
      </div>`;
    }).join('');
    els.count.textContent = t('tray.count', { count: ids.length, max });
    els.compareBtn.disabled = ids.length < 2;
    els.compareBtn.textContent = ids.length < 2 ? t('tray.needMore') : t('tray.compare', { count: ids.length });
  }

  function init() {
    els.tray = document.getElementById('compare-tray');
    els.items = document.getElementById('tray-items');
    els.count = document.getElementById('tray-count');
    els.compareBtn = document.getElementById('tray-compare');

    els.items.addEventListener('click', event => {
      const button = event.target.closest('[data-remove-id]');
      if (button) return App.actions.toggleCompare(button.dataset.removeId);
      const slot = event.target.closest('[data-open-tab]');
      if (slot) {
        App.actions.showMarket(); // зі сторінки активу повертаємось на головний екран
        store.set({ tab: slot.dataset.openTab });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
    document.getElementById('tray-clear').addEventListener('click', () => store.set({ compare: [] }));
    els.compareBtn.addEventListener('click', () => App.compareView.open());

    store.subscribe((state, changed) => {
      if (changed.includes('compare') || changed.includes('lang')) render();
    });
    render();
  }

  App.compareTray = { init };
})(window.App);
