const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {gunzipSync} = require('node:zlib');
const vm = require('node:vm');

const root = resolve(__dirname, '..');
const app = readFileSync(resolve(root, 'app.js'), 'utf8');
const rows = JSON.parse(gunzipSync(readFileSync(resolve(root, 'data/catalog.json.gz')))).products;
const sandbox = {Intl, Date, URL, rows, document: {addEventListener() {}}};
vm.createContext(sandbox);
vm.runInContext(app.slice(0, app.indexOf("el('cards').addEventListener")), sandbox);
const run = code => vm.runInContext(code, sandbox);

run('indexProducts(rows)');
assert.equal(run("productKey('롯데)칠성사이다제로펫500ml')"), run("productKey('롯데 칠성사이다제로 500ml')"));
assert.notEqual(run("productKey('칠성사이다제로(라임)500ml')"), run("productKey('칠성사이다제로 500ml')"));
assert.notEqual(run("productKey('동원 참치 100g')"), run("productKey('동원 참치 100g 3입')"));
assert.equal(run("total({promo:'1+1',price:1000},3)"), 2000);
assert.equal(run("total({promo:'2+1',price:1000},4)"), 3000);
assert.equal(run("total({promo:'할인',price:1000},4)"), 4000);
assert.equal(run("comparable({promo:'1+1',price:1000,conditions:'카드 결제 시'})"), false);
assert.equal(run("comparable({promo:'할인',referencePrice:1000})"), false);
assert.equal(run("comparable({promo:'골라담기',price:1000})"), false);
assert.equal(run("recommendation(rows).slice(0,32).every(comparable)"), true);
const url = run("comparisonLink(new URL('https://example.com/pyeontul/?v=0.5.9'), '칠성사이다제로 500ml', 3)");
assert.equal(new URL(url).searchParams.get('q'), '칠성사이다제로 500ml');
assert.equal(run(`readComparisonLink(new URL(${JSON.stringify(url)})).qty`), 3);
assert.equal(run("readComparisonLink(new URL('https://example.com/?qty=99')).qty"), 1);
console.log('Product identity, offer math, conditional exclusions, recommendation and share links passed.');

assert.equal(vm.runInContext("nextRefreshDelay(new Date('2026-12-31T14:59:59.500Z'))", sandbox), 500);
assert.equal(vm.runInContext("nextRefreshDelay(new Date('2026-12-31T15:00:00Z'))", sandbox), 3600000);
vm.runInContext(`{
  const calls = [];
  const RealDate = Date;
  Date = class extends RealDate { constructor() { super('2026-12-31T15:00:00Z'); } };
  today = '2026-12-31';
  loading = false;
  scheduleRefresh = () => {};
  render = () => calls.push(rows.filter(isCurrent).length);
  load = () => calls.push('fetch');
  refreshVisibleCatalog();
  if (today !== '2027-01-01' || calls.join() !== rows.filter(p => p.start <= today && p.end >= today).length + ',fetch') throw Error('Expired offers at midnight');
  Date = RealDate;
}`, sandbox);

const offline = vm.createContext({AbortController, setTimeout, clearTimeout, Intl, Date, URL, rows, document: {addEventListener() {}},
  fetch: async () => { throw Error('offline'); }});
vm.runInContext(app.slice(0, app.indexOf("el('cards').addEventListener")), offline);
vm.runInContext(`(async () => {
  scheduleRefresh = () => {};
  render = () => {};
  data = rows;
  today = rows.map(p => p.start).sort().pop();
  const active = rows.filter(isCurrent);
  await load();
  if (!retryCatalog || catalogError || !active.length || data.length !== active.length ||
      data.some((p, i) => p !== active[i])) throw Error('Lost valid offers offline');
  const noon = new Date('2027-01-01T12:00:00+09:00');
  if (nextRefreshDelay(noon) !== 600000) throw Error('Slow offline retry');
  today = '9999-12-31';
  await load();
  if (!catalogError || data.length) throw Error('Expired offers retained offline');
  if (nextRefreshDelay(noon) !== 600000 || !pendingOffersMessage().includes('data-retry-offers'))
    throw Error('No recovery after expiry');
  if (nextRefreshDelay(new Date('2026-12-31T14:59:59Z')) !== 1000) throw Error('Retry missed midnight');
})()`, offline).catch(error => { console.error(error); process.exitCode = 1; });

const catalog = JSON.parse(gunzipSync(readFileSync(resolve(root, 'data/catalog.json.gz'))));
const validateRefresh = vm.runInContext('validateRefresh', sandbox);
const checked = validateRefresh(catalog);
vm.runInContext('acceptedCatalogTime = ' + checked, sandbox);
assert.equal(validateRefresh(catalog), checked);
assert.throws(() => validateRefresh({...catalog, checkedAt: new Date(checked - 1000).toISOString()}), /Outdated/);
assert.throws(() => validateRefresh({...catalog, checkedAt: null}), /Outdated/);
// Preserve actual records and advance only the publication clock.

for (const store of Object.keys(catalog.sources)) {
  const row = catalog.products.find(p => p.store === store);
  if (!row) continue;
  const boundary = Date.parse(row.end + 'T00:00:00+09:00') + 86400000;
  const sources = Object.fromEntries(Object.keys(catalog.sources).map(name =>
    [name, {...catalog.sources[name], count: Number(store === name)}]));
  const snapshot = {products: [row], sources, checkedAt: new Date(boundary - 1).toISOString()};
  assert.equal(validateRefresh(snapshot), boundary - 1);
  assert.throws(() => validateRefresh({...snapshot, checkedAt: new Date(boundary).toISOString()}), /Invalid offer/);
  console.log(store, row.end, 'KST expiry passed');
  for (const end of ['2027-02-29', '2027-1-1', '2027-01-01T00:00:00Z']) {
    assert.throws(() => validateRefresh({...snapshot, products: [{...row, end}]}), /Invalid offer/);
  }
}
for (const store of Object.keys(catalog.sources)) {
  const products = catalog.products.filter(p => p.store !== store);
  assert.throws(() => validateRefresh({...catalog, products}), /Incomplete store/);
  const sources = {...catalog.sources, [store]: {count: 0, state: 'unavailable'}};
  assert.equal(validateRefresh({...catalog, products, sources}), checked);
}

const rollover = vm.createContext({Intl, Date, URL, rows, document: {addEventListener() {}}});
vm.runInContext(app.slice(0, app.indexOf("el('cards').addEventListener")), rollover);
vm.runInContext(`{
  data = rows;
  loading = false;
  today = rows.map(p => p.end).sort().pop();
  if (awaitingOffers()) throw Error('Final day hidden too early');
  const midnight = new Date(Date.parse(today + 'T00:00:00+09:00') + 86400000);
  today = seoulDate.format(midnight);
  const panel = {};
  document.getElementById = () => panel;
  renderHighlights();
  if (!panel.innerHTML.includes('data-retry-offers') || nextRefreshDelay(midnight) !== 600000)
    throw Error('Missing rollover recovery');
  data = [];
  if (awaitingOffers()) throw Error('Network error confused with expired offers');
}`, rollover);

vm.runInContext(`{
  today = rows.map(p => p.start).sort().pop();
  const noon = new Date(today + 'T12:00:00+09:00');
  for (const store of stores.slice(1)) {
    data = rows.filter(p => p.store !== store);
    if (awaitingOffers() || pendingStores().join() !== store || nextRefreshDelay(noon) !== 600000)
      throw Error('Missing partial recovery: ' + store);
  }
  data = rows;
  if (pendingStores().length || nextRefreshDelay(noon) !== 3600000)
    throw Error('Normal refresh interval not restored');
}`, rollover);

const stalled = vm.createContext({
  Intl, Date, URL, AbortController, document: {addEventListener() {}},
  setTimeout(callback, delay) {
    assert.equal(delay, 30000);
    queueMicrotask(callback);
    return 1;
  },
  clearTimeout() {},
  fetch: (url, {signal}) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('timeout')));
  }),
});
vm.runInContext(app.slice(0, app.indexOf("el('cards').addEventListener")), stalled);
const watchdog = setTimeout(() => { throw Error('Catalog still loading'); }, 2000);
vm.runInContext(`(async () => {
  let scheduled = false;
  scheduleRefresh = () => { scheduled = true; };
  render = () => {};
  loading = true;
  await load();
  if (loading || !retryCatalog || !catalogError || !scheduled) throw Error('Timeout recovery failed');
})()`, stalled).then(() => clearTimeout(watchdog));

const storage = new Map();
const alerts = vm.createContext({Intl, Date, URL, rows, document: {addEventListener() {}},
  localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)}});
vm.runInContext(app.slice(0, app.indexOf("el('cards').addEventListener")), alerts);
vm.runInContext(`{
  today = rows.map(p => p.start).sort().pop();
  for (const store of stores.slice(1)) {
    const item = rows.find(p => p.store === store && isCurrent(p));
    saved = new Set([favoriteKey(item.id)]);
    data = [item];
    updateNotices();
    notices = [];
    data = rows.filter(p => p.store !== store);
    updateNotices();
    data = [item];
    updateNotices();
    if (notices.length) throw Error('Duplicate after recovery: ' + store);
    const prior = JSON.parse(offerKey(item));
    prior[1] = '2000-01-01';
    remember('pt-known', [JSON.stringify(prior)]);
    updateNotices();
    if (notices.length !== 1 || notices[0] !== offerKey(item)) throw Error('Missing new offer');
    saved.clear();
    updateNotices();
    if (readList('pt-known').length || notices.length) throw Error('Unsaved offer retained');
  }
}`, alerts);

// Restart with an older server response, then lose connectivity at expiry.
(async () => {
  let stored;
  const cache = {match: async () => stored?.clone(), put: async (_, response) => { stored = response; }};
  const context = vm.createContext({Intl, Date, URL, Response, TextDecoder, document: {addEventListener() {}},
    caches: {open: async () => cache}, raw: Buffer.from(JSON.stringify(catalog))});
  vm.runInContext(app.slice(0, app.indexOf("el('cards').addEventListener")), context);
  const check = code => vm.runInContext(code, context);
  check("today = seoulDate.format(new Date(" + checked + ")); catalogBytes = async () => raw");
  assert.equal((await check('latestCatalog()')).recovered, false);
  context.raw = Buffer.from(JSON.stringify({...catalog, checkedAt: new Date(checked - 1000).toISOString()}));
  assert.equal((await check('latestCatalog()')).recovered, true);
  check("catalogBytes = async () => { throw Error('offline'); }");
  assert.equal((await check('latestCatalog()')).timestamp, checked);
  check("today = '9999-12-31'");
  await assert.rejects(check('latestCatalog()'), /offline/);
})().catch(error => { console.error(error); process.exitCode = 1; });
