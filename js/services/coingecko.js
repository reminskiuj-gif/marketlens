// Клієнт CoinGecko: ринкові дані всіх 20 криптовалют одним запитом
// (рейтинг, точна кількість монет в обігу, максимальна емісія, обсяг торгів,
// історичний максимум, логотип). Ключ не потрібен; дані зберігаються
// в браузері на 6 годин, тому за день це лише кілька запитів.
window.App = window.App || {};

(function (App) {
  'use strict';

  const URL_MARKETS = 'https://api.coingecko.com/api/v3/coins/markets';
  const TTL = 6 * 60 * 60 * 1000;
  const STORAGE_KEY = 'marketlens.coins';

  // Символ на сайті -> ідентифікатор монети в CoinGecko
  const IDS = {
    BTC: 'bitcoin', ETH: 'ethereum', USDT: 'tether', BNB: 'binancecoin', SOL: 'solana',
    XRP: 'ripple', USDC: 'usd-coin', ADA: 'cardano', DOGE: 'dogecoin', TRX: 'tron',
    TON: 'the-open-network', AVAX: 'avalanche-2', DOT: 'polkadot', LINK: 'chainlink',
    POL: 'polygon-ecosystem-token', LTC: 'litecoin', SHIB: 'shiba-inu', XLM: 'stellar',
    UNI: 'uniswap', ATOM: 'cosmos'
  };

  let cache = App.utils.storage.get(STORAGE_KEY, null); // { at, coins: { BTC: {...} } }
  let pending = null;

  function isFresh() {
    return cache && Date.now() - cache.at < TTL;
  }

  async function load() {
    const symbols = Object.keys(IDS);
    const url = new URL(URL_MARKETS);
    url.searchParams.set('vs_currency', 'usd');
    url.searchParams.set('ids', symbols.map(s => IDS[s]).join(','));
    const response = await fetch(url);
    if (!response.ok) throw new Error(`CoinGecko: ${response.status}`);
    const list = await response.json();

    const coins = {};
    symbols.forEach(symbol => {
      const c = list.find(item => item.id === IDS[symbol]);
      if (!c) return;
      coins[symbol] = {
        image: c.image,
        rank: c.market_cap_rank,
        marketCap: c.market_cap,
        circulatingSupply: c.circulating_supply,
        maxSupply: c.max_supply,
        volume24h: c.total_volume,
        ath: c.ath,
        athDate: Date.parse(c.ath_date),
        athChange: c.ath_change_percentage
      };
    });
    cache = { at: Date.now(), coins };
    App.utils.storage.set(STORAGE_KEY, cache);
    document.dispatchEvent(new Event('coindata')); // логотипи й капіталізація можуть оновитись
    return coins;
  }

  // Дані всіх монет; при помилці — останні збережені (навіть застарілі) або null
  async function getCoins() {
    if (isFresh()) return cache.coins;
    if (!pending) {
      pending = load()
        .catch(error => {
          console.warn('CoinGecko недоступний:', error.message);
          return cache ? cache.coins : null;
        })
        .finally(() => { pending = null; });
    }
    return pending;
  }

  // Синхронно, без запиту: те, що вже є в кеші (для логотипів і капіталізації)
  function peek(symbol) {
    return cache && cache.coins[symbol] ? cache.coins[symbol] : null;
  }

  App.coingecko = { getCoins, peek };
})(window.App);
