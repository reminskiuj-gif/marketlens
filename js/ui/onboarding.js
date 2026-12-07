// Картка «Як користуватися» для нового відвідувача: що робить сайт і три кроки.
// Після закриття більше не показується; кнопка «?» у шапці відкриває її знову.
window.App = window.App || {};

(function (App) {
  'use strict';

  const { store } = App;
  const { t } = App.i18n;
  const STORAGE_KEY = 'marketlens.onboardingDone';
  let el;

  function render() {
    const steps = [1, 2, 3].map(n => `<li>
      <span class="onboarding-num" aria-hidden="true">${n}</span>
      <div><strong>${t(`onb.step${n}.title`)}</strong><p>${t(`onb.step${n}.text`)}</p></div>
    </li>`).join('');
    el.innerHTML = `
      <div class="onboarding-head">
        <div>
          <h2>${t('onb.title')}</h2>
          <p class="muted">${t('onb.subtitle')}</p>
        </div>
        <button type="button" class="icon-btn" data-onb-close aria-label="${t('common.close')}">✕</button>
      </div>
      <ol class="onboarding-steps">${steps}</ol>
      <div class="onboarding-actions">
        <button type="button" class="btn btn-primary" data-onb-close>${t('onb.ok')}</button>
      </div>`;
  }

  function show() {
    App.actions.showMarket();
    el.hidden = false;
    render();
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function hide() {
    el.hidden = true;
    App.utils.storage.set(STORAGE_KEY, true);
  }

  function init() {
    el = document.getElementById('onboarding');
    el.addEventListener('click', event => {
      if (event.target.closest('[data-onb-close]')) hide();
    });
    document.getElementById('help-btn').addEventListener('click', show);
    store.subscribe((state, changed) => {
      if (changed.includes('lang') && !el.hidden) render();
    });
    if (!App.utils.storage.get(STORAGE_KEY, false)) {
      el.hidden = false;
      render();
    }
  }

  App.onboarding = { init, show };
})(window.App);
