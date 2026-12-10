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

async function verifyMobileDataFallback() {
  const calls = [];
  const mobile = {
    Intl, Date, URL, AbortController, setTimeout, clearTimeout,
    Capacitor: {isNativePlatform: () => true},
    fetch: async url => {
      calls.push(String(url));
      if (typeof url !== 'string') throw new Error('offline');
      return {ok: true, json: async () => ({products: []})};
    },
  };
  vm.createContext(mobile);
  vm.runInContext(app.slice(0, app.indexOf('const won =')), mobile);
  const result = await vm.runInContext("appData('./data/catalog.json.gz', response => response.json())", mobile);
  assert.equal(result.bundled, true);
  assert.deepEqual(calls, [
    'https://tmdgus8856-alt.github.io/pyeontul/data/catalog.json.gz',
    './data/catalog.json.gz',
  ]);
  console.log('Android online data address and offline fallback passed.');
}

verifyMobileDataFallback().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
