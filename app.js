'use strict';

const stores = ['전체', 'CU', 'GS25', '세븐일레븐', '이마트24'];
const promos = ['전체', '1+1', '2+1', '3+1', '할인', '골라담기', '증정'];
const state = {store: '전체', promo: '전체', tab: 'home', q: '', sort: 'default', qty: 1, limit: 32};
const el = id => document.getElementById(id);
const publicApp = 'https://tmdgus8856-alt.github.io/pyeontul/';
const nativeApp = globalThis.Capacitor?.isNativePlatform?.() === true;

async function appData(path, decode) {
  if (nativeApp) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const remote = await fetch(new URL(path, publicApp), {cache: 'no-cache', signal: controller.signal});
      if (remote.ok) return {value: await decode(remote), bundled: false};
    } catch {
      // The bundled data keeps search available when offline.
    } finally {
      clearTimeout(timeout);
    }
  }
  const local = await fetch(path, {cache: 'no-cache'});
  if (!local.ok) throw new Error(local.status);
  return {value: await decode(local), bundled: nativeApp};
}

const won = value => Math.round(value).toLocaleString('ko-KR') + '원';
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch]);
const https = value => typeof value === 'string' && value.startsWith('https://') ? escape(value) : '';
const normalize = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const batch = p => Number(/^([1-9])\+1$/.exec(p.promo)?.[1] || 0);
const comparable = p => Number.isFinite(p.price) && p.price > 0 && !p.conditions
  && (batch(p) > 0 || p.promo === '할인');
const unit = p => batch(p) ? p.price * batch(p) / (batch(p) + 1) : p.price;
const total = (p, n) => p.price * (n - (batch(p) ? Math.floor(n / (batch(p) + 1)) : 0));
function readComparisonLink(url) {
  const query = (url.searchParams.get('q') || '').trim().slice(0, 100);
  const qty = Number(url.searchParams.get('qty'));
  return {query, qty: Number.isInteger(qty) && qty >= 1 && qty <= 12 ? qty : 1};
}

function comparisonLink(url, query, qty) {
  const link = new URL(url.pathname, url.origin);
  link.searchParams.set('q', query.trim());
  link.searchParams.set('qty', qty);
  return link.href;
}

const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul'}).format(new Date());
const searchText = p => normalize([p.name, p.store, p.barcode || ''].join(' '));
let data = [];
let barcodeKeys = new Map();
let photosByProduct = new Map();
let productKeys = new WeakMap();
const failedPhotos = new Set();
let catalogError = false;
let loading = true;
let sources = {};
let saved = new Set();
let deferredInstall;
const oldBarcodes = [
  '8805684014235', '8806371360406', '8806371360413', '8806371360420',
  '8806371360437', '8806371360611', '8806371360628', '1500000107055',
  '1500000167448', '1500000219772', '1500000220365', '1500000220372',
];
const favoriteKey = id => {
  const old = oldBarcodes[Number(id) - 1001];
  return old ? `emart24:${old}` : String(id).split(':').slice(0, 2).join(':');
};

try {
  saved = new Set(JSON.parse(localStorage.getItem('pyeontul-saved') || '[]').map(favoriteKey));
} catch {}

function chips(id, choices, key) {
  el(id).innerHTML = choices.map(choice => {
    const active = state[key] === choice;
    return `<button class="chip ${active ? 'active' : ''}" aria-pressed="${active}" data-filter="${key}" data-choice="${choice}">${choice}</button>`;
  }).join('');
}

const makers = /^(?:롯데칠성|롯데제과|롯데웰푸드|롯데|칠성|cj제일제당|cj|동원f&b|동원|오리온|농심|빙그레|매일|남양|풀무원|해태|오뚜기|서울우유|삼양|코카콜라|코카)(?:\s*\)\s*|\s+)/;

function productKey(name) {
  let value = name.normalize('NFKC').toLowerCase().trim().replace(makers, '');
  value = value.replace(/\(\s*(?:pet|페트|펫|캔|병|컵)\s*\)/g, '');
  // Some beverage lists omit “ml” after the container and size.
  if (/(?:사이다|콜라|탄산|스프라이트|환타)/.test(value)) {
    value = value.replace(/((?:페트|펫|pet|캔)\s*\d{3,4})$/, '$1ml');
  }
  value = value.replace(/(?:페트|펫|pet|캔)(?=\s*\d+(?:\.\d+)?\s*(?:ml|l)(?![a-z]))/g, '');
  value = value.replace(/(\d+(?:\.\d+)?\s*(?:ml|l))(?:\s*)(?:페트|펫|pet|캔)(?![a-z가-힣])/g, '$1');
  let sized = false;
  value = value.replace(/(\d+(?:\.\d+)?)\s*(kg|ml|mg|g|l|입|개|정|장|포)(?![a-z])/g, (_, amount, unitName) => {
    sized = true;
    const scale = {kg: [1000, 'g'], l: [1000, 'ml']}[unitName] || [1, unitName];
    return `${Number(amount) * scale[0]}${scale[1]}`;
  });
  return sized ? value.replace(/[^\p{L}\p{N}.]/gu, '') : '';
}

function identity(p) {
  return barcodeKeys.get(p.barcode) || productKeys.get(p) || (p.barcode ? `gtin:${p.barcode}` : '');
}

function packageKind(name) {
  const match = normalize(name).match(/(페트|펫|pet|캔)(?=\d|\))/)
    || normalize(name).match(/\d(?:ml|l)(페트|펫|pet|캔)/);
  return match ? (match[1] === '캔' ? 'can' : 'bottle') : '';
}

function indexProducts(products) {
  const keys = new Map();
  productKeys = new WeakMap();
  for (const p of products) {
    const key = productKey(p.name);
    productKeys.set(p, key);
    if (p.barcode && key && !keys.has(p.barcode)) keys.set(p.barcode, key);
  }
  barcodeKeys = keys;
  photosByProduct = new Map();
  for (const p of products) {
    const key = identity(p);
    if (!key || !https(p.image)) continue;
    if (!photosByProduct.has(key)) photosByProduct.set(key, []);
    photosByProduct.get(key).push(p);
  }
}

function recommendation(list) {
  const result = [];
  for (const eligible of [true, false]) {
    const groups = stores.slice(1).map(store => list.filter(p => p.store === store && comparable(p) === eligible)
      .sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image))));
    for (let i = 0; i < Math.max(...groups.map(group => group.length)); i++) {
      for (const group of groups) {
        if (group[i]) result.push(group[i]);
      }
    }
  }
  return result;
}

function photoOptions(p) {
  const kind = packageKind(p.name);
  const others = (photosByProduct.get(identity(p)) || []).filter(candidate => {
    const candidateKind = packageKind(candidate.name);
    return candidate.store !== p.store && (!kind || !candidateKind || candidateKind === kind);
  });
  const unique = new Map();
  for (const candidate of [p, ...others]) {
    if (https(candidate.image) && !failedPhotos.has(candidate.image) && !unique.has(candidate.image)) {
      unique.set(candidate.image, candidate);
    }
  }
  return [...unique.values()];
}

function photoCredit(p, alternate = false) {
  const label = p.imageStore || (alternate ? p.store : '');
  if (!label) return '';
  const link = https(p.imageSource || (alternate ? p.source : ''));
  return `<br class="photo-credit"><span class="photo-credit">사진 · ${link
    ? `<a href="${link}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`
    : escape(label)}</span>`;
}

function renderComparison(matches) {
  const box = el('compare');
  box.hidden = !state.q || state.tab === 'saved';
  if (box.hidden) {
    box.innerHTML = '';
    return;
  }
  const groups = new Map();
  for (const p of matches.filter(comparable)) {
    const key = identity(p);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, new Map());
    const brands = groups.get(key);
    if (!brands.has(p.store) || total(p, state.qty) < total(brands.get(p.store), state.qty)) {
      brands.set(p.store, p);
    }
  }
  const comparisons = [...groups.values()].filter(brands => brands.size > 1);
  box.innerHTML = `<strong>같은 상품 · ${state.qty}개 결제액</strong>`;
  if (!comparisons.length) {
    box.innerHTML += '<p>현재 행사 목록에서 브랜드 간 동일 상품이 확인되지 않았습니다.</p>';
    return;
  }
  box.innerHTML += comparisons.map(brands => {
    const sorted = [...brands.values()].sort((a, b) => total(a, state.qty) - total(b, state.qty));
    const best = total(sorted[0], state.qty);
    return `<details open><summary>${escape(sorted[0].name)}</summary><ul>${sorted.map(p =>
      `<li class="${total(p, state.qty) === best ? 'winner' : ''}">${escape(p.store)} · ${won(total(p, state.qty))} · ${escape(p.promo)}${p.sourceKind === 'secondary' ? ' · 보조 출처' : ''}</li>`
    ).join('')}</ul></details>`;
  }).join('');
}

function productThumbnail(product, hidden) {
  return `<div class="pack product-thumbnail" ${hidden ? 'hidden' : ''} aria-hidden="true">
    <span class="thumbnail-brand">${escape(product.store)}</span>
    <strong>${escape(product.name)}</strong>
    <span class="thumbnail-promo">${escape(product.promo)}</span>
  </div>`;
}

async function loadPrices() {
  try {
    const response = await appData('./data/prices.json', response => response.json());
    return response.value;
  } catch {
    return {};
  }
}

async function loadPhotos() {
  try {
    const {value: entries} = await appData('./data/photos.json', response => response.json());
    if (!Array.isArray(entries)) return new Map();
    return new Map(entries.filter(photo => photo && typeof photo.name === 'string'
      && stores.includes(photo.store) && https(photo.image) && https(photo.source)
      && typeof photo.label === 'string').map(photo => [`${photo.store}:${normalize(photo.name)}`, photo]));
  } catch {
    return new Map();
  }
}

function card(p) {
  const liked = saved.has(favoriteKey(p.id));
  const selectedPhoto = photoOptions(p)[0];
  const image = https(selectedPhoto?.image);
  return `<article class="product" data-product-id="${escape(p.id)}"><div class="row"><span class="store">${escape(p.store)}</span>
    <button class="heart" data-save="${escape(p.id)}" aria-label="${escape(p.name)} 찜하기" aria-pressed="${liked}">${liked ? '♥' : '♡'}</button></div>
    ${image ? `<div class="pack"><img src="${image}" alt="" loading="lazy" decoding="async"></div>` : ''}
    ${productThumbnail(p, image)}
    <h3>${escape(p.name)}</h3><span class="promo">${escape(p.promo)}</span>
    <div class="price">${p.price > 0 ? won(p.price) : p.referencePrice ? won(p.referencePrice) + ' 참고가' : '매장 가격 확인'}</div>${p.originalPrice > p.price ? `<del class="unit">${won(p.originalPrice)}</del>` : ''}
    ${comparable(p) ? `<div class="unit">행사 적용 개당 약 ${won(unit(p))}</div>
    <div class="total">${state.qty}개 결제액 ${won(total(p, state.qty))}</div>` : `<div class="total">${escape(p.conditions || '행사 조건은 출처에서 확인')}</div>`}
    <div class="meta">${p.start && p.end ? `${escape(p.start)} ~ ${escape(p.end)}<br>${escape(p.periodBasis)} · ` : '기간 미공개 · '}
    <a href="${https(p.source)}" target="_blank" rel="noopener noreferrer">${escape(p.sourceName || '공식 출처')}</a>
    ${p.priceSource ? `<br><a href="${https(p.priceSource)}" target="_blank" rel="noopener noreferrer">${escape(p.priceLabel)}</a>` : ''}
    ${p.sourceChecked ? ` · 확인 ${escape(p.sourceChecked)}` : ''}
    <span class="photo-source">${selectedPhoto ? photoCredit(selectedPhoto, selectedPhoto !== p) : ''}</span></div>
    </article>`;
}

function render() {
  const home = state.tab === 'home';
  el('home').hidden = !home;
  el('browse').hidden = home;
  document.querySelectorAll('[data-tab]').forEach(button => {
    const active = button.dataset.tab === state.tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  if (home) return;
  chips('stores', stores, 'store');
  chips('promos', promos, 'promo');
  const active = data.filter(p => (!p.start || p.start <= today) && (!p.end || p.end >= today)
    && (state.tab === 'all' || saved.has(favoriteKey(p.id))));
  const queryKey = state.q ? productKey(el('query').value) : '';
  const direct = active.filter(p => searchText(p).includes(state.q) || (queryKey && queryKey === identity(p)));
  const keys = state.q ? new Set(direct.map(identity).filter(Boolean)) : new Set();
  const matched = new Set(direct);
  const matches = keys.size ? active.filter(p => matched.has(p) || keys.has(identity(p))) : direct;
  renderComparison(matches);
  let list = matches.filter(p => (state.store === '전체' || p.store === state.store)
    && (state.promo === '전체' || p.promo === state.promo));
  const mathSort = calc => (a, b) =>
    (comparable(a) ? calc(a) : Infinity) - (comparable(b) ? calc(b) : Infinity);
  if (state.sort === 'default') list = recommendation(list);
  if (state.sort === 'total') list.sort(mathSort(p => total(p, state.qty)));
  if (state.sort === 'unit') list.sort(mathSort(unit));
  if (state.sort === 'price') list.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  if (state.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  el('count').textContent = loading ? '행사 불러오는 중' : `행사 상품 ${list.length.toLocaleString('ko-KR')}개`;
  const empty = catalogError ? '행사 정보를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.'
    : sources[state.store]?.state === 'unavailable' ? '이 브랜드의 공식 행사 데이터는 아직 연결되지 않았습니다.'
    : '해당하는 행사 상품이 없습니다.';
  el('cards').innerHTML = list.length ? list.slice(0, state.limit).map(card).join('')
    : loading ? '' : `<div class="empty">${empty}</div>`;
  el('more').hidden = list.length <= state.limit;
  el('share').hidden = !state.q || state.tab !== 'all' || !list.length;

}

async function load() {
  try {
    const [catalogResult, photos, prices] = await Promise.all([
      appData('./data/catalog.json.gz?v=0.5.9', async response => {
        const bytes = new Uint8Array(await response.arrayBuffer());
        const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
        return gzip
          ? new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
          : JSON.parse(new TextDecoder().decode(bytes));
      }),
      loadPhotos(), loadPrices(),
    ]);
    const catalog = catalogResult.value;
    el('offline-data').hidden = !catalogResult.bundled;
    data = catalog.products.map(product => {
      const photo = photos.get(`${product.store}:${normalize(product.name)}`);
      const reference = prices?.[product.id];
      const hasReference = !product.price && reference?.month === product.start?.slice(0, 7)
        && Number.isInteger(reference.price) && reference.price > 0 && https(reference.source);
      return {
        ...product,
        ...(photo && {image: photo.image, imageSource: photo.source, imageStore: photo.label}),
        ...(hasReference && {referencePrice: reference.price, priceSource: reference.source, priceLabel: reference.label}),
      };
    });
    indexProducts(data);
    sources = catalog.sources;
    const freshness = {synced: '수집', partial: '일부 수집', secondary: '보조 출처', retained: '이전 확인 자료'};
    const current = data.filter(p => (!p.start || p.start <= today) && (!p.end || p.end >= today));
    const checked = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short',
    }).format(new Date(catalog.checkedAt));
    el('sources').innerHTML = Object.entries(sources).map(([brand, status]) => {
      const records = current.filter(p => p.store === brand);
      const count = records.length;
      const photoCount = records.filter(p => p.image).length;
      return `<li><a href="${https(status.url)}" target="_blank" rel="noopener noreferrer">${escape(brand)}</a> · ${count
        ? `${freshness[status.state] || '수집'} ${count}건 · 사진 연결 ${photoCount}건 · ${escape(status.sourceChecked || checked)}`
        : status.count ? '행사 기간 종료 · 새 목록 확인 중' : '목록 미연동'}</li>`;
    }).join('');
  } catch (error) {
    console.warn('Could not load the official catalog', error);
    data = [];
    catalogError = true;
  } finally {
    loading = false;
    render();
  }
}

document.addEventListener('click', event => {
  const filter = event.target.closest('[data-filter]');
  const tab = event.target.closest('[data-tab]');
  const search = event.target.closest('[data-quick-search]');
  const store = event.target.closest('[data-home-store]');
  const promo = event.target.closest('[data-home-promo]');
  const save = event.target.closest('[data-save]');
  if (search || store || promo) {
    state.tab = 'all';
    state.store = store?.dataset.homeStore || '전체';
    state.promo = promo?.dataset.homePromo || '전체';
    state.q = el('query').value = '';
    state.limit = 32;
    render();
    window.scrollTo(0, 0);
    if (search) el('query').focus();
    else document.querySelector('[data-tab="all"]').focus({preventScroll: true});
  }
  if (filter) {
    const {filter: key, choice} = filter.dataset;
    state[key] = choice;
    state.limit = 32;
    render();
    document.querySelector(`[data-filter="${key}"][data-choice="${choice}"]`)?.focus({preventScroll: true});
  }
  if (tab) {
    state.tab = tab.dataset.tab;
    state.limit = 32;
    render();
    window.scrollTo(0, 0);
  }
  if (save) {
    const productId = save.dataset.save;
    const id = favoriteKey(productId);
    if (saved.has(id)) saved.delete(id);
    else saved.add(id);
    try { localStorage.setItem('pyeontul-saved', JSON.stringify([...saved])); } catch {}
    render();
    document.querySelector(`[data-save="${CSS.escape(productId)}"]`)?.focus({preventScroll: true});
  }
});
el('cards').addEventListener('error', event => {
  const image = event.target;
  if (image.tagName !== 'IMG') return;
  failedPhotos.add(image.src);
  const card = image.closest('.product');
  const product = data.find(p => p.id === card?.dataset.productId);
  if (!product) return;
  const next = photoOptions(product)[0];
  const credit = card.querySelector('.photo-source');
  if (next) {
    credit.innerHTML = photoCredit(next, next !== product);
    image.src = next.image;
    return;
  }
  image.closest('.pack')?.remove();
  credit.innerHTML = '';
  card.querySelector('.product-thumbnail').hidden = false;
}, true);
el('query').addEventListener('input', event => {
  state.q = normalize(event.target.value);
  state.limit = 32;
  render();
});
el('sort').addEventListener('change', event => {
  state.sort = event.target.value;
  state.limit = 32;
  render();
});
el('qty').addEventListener('change', event => {
  state.qty = Number(event.target.value);
  render();
});
el('share').addEventListener('click', async () => {
  const url = comparisonLink(new URL(nativeApp ? publicApp : location.href), el('query').value, state.qty);
  try {
    if (navigator.share) await navigator.share({title: '편털 상품 가격 비교', url});
    else {
      await navigator.clipboard.writeText(url);
      el('share-status').textContent = '비교 링크를 복사했어요.';
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    const copy = el('share-url');
    copy.value = url;
    el('share-dialog').showModal();
    copy.select();
  }
});
el('more').addEventListener('click', () => {
  state.limit += 32;
  render();
});
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstall = event;
});
window.addEventListener('appinstalled', () => { el('install').hidden = true; });
el('install').hidden = nativeApp || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
el('install').addEventListener('click', async () => {
  if (!deferredInstall) {
    el('install-help').showModal();
    return;
  }
  const prompt = deferredInstall;
  deferredInstall = null;
  await prompt.prompt();
});
if (!nativeApp && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.error);

// A vetted direct sponsor can be configured without injecting third-party scripts or changing rankings.
fetch('./sponsor.json').then(response => response.ok ? response.json() : null).then(ad => {
  if (!ad?.enabled || !ad.label || !https(ad.url)) return;
  el('sponsor').innerHTML = `<strong>광고</strong> · <a href="${https(ad.url)}" target="_blank" rel="sponsored noopener noreferrer">${escape(ad.label)}</a>`;
  el('sponsor').hidden = false;
}).catch(() => {});

if (nativeApp) document.body.classList.add('native-app');
const initial = readComparisonLink(new URL(location.href));
el('query').value = initial.query;
el('qty').value = String(initial.qty);
state.q = normalize(initial.query);
if (initial.query) state.tab = 'all';
state.qty = initial.qty;
render();
load();
