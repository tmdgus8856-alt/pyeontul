'use strict';

const stores = ['전체', 'CU', 'GS25', '세븐일레븐', '이마트24'];
const promos = ['전체', '1+1', '2+1', '3+1', '할인', '골라담기', '증정'];
const state = {store: '전체', promo: '전체', tab: 'home', q: '', sort: 'default', qty: 1, limit: 32};
const el = id => document.getElementById(id);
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

const seoulDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul'});
let today = seoulDate.format(new Date());
let refreshTimer;

function awaitingOffers() {
  return data.length > 0 && data.every(p => p.end && p.end < today);
}

function pendingStores() {
  if (!data.length) return [];
  const active = new Set(data.filter(isCurrent).map(p => p.store));
  return stores.slice(1).filter(store => !active.has(store));
}

function pendingOffersMessage() {
  const message = catalogError ? '행사 정보를 불러오지 못했어요.' : '새 행사를 기다리고 있어요.';
  return '<div class="empty" role="status">' + message + ' 앱을 열어 두면 10분마다 다시 확인해요.<br>' +
    '<button type="button" class="chip" data-retry-offers>지금 다시 확인</button></div>';
}

function nextRefreshDelay(now) {
  const midnight = Date.parse(seoulDate.format(now) + 'T00:00:00+09:00') + 86400000;
  return Math.min(midnight - now.getTime(), retryCatalog || pendingStores().length ? 600000 : 3600000);
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (document.hidden) return;
  refreshTimer = setTimeout(refreshVisibleCatalog, nextRefreshDelay(new Date()));
}

function refreshVisibleCatalog() {
  if (document.hidden) return;
  const day = seoulDate.format(new Date());
  const changed = day !== today;
  today = day;
  scheduleRefresh();
  if (changed) render();
  if (loading) return;
  loading = true;
  catalogError = false;
  load();
}
const searchText = p => normalize([p.name, p.store, p.barcode || ''].join(' '));
let data = [];
let barcodeKeys = new Map();
let photosByProduct = new Map();
let productKeys = new WeakMap();
const failedPhotos = new Set();
let catalogError = false;
let retryCatalog = false;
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
      `<li class="${total(p, state.qty) === best ? 'winner' : ''}">${escape(p.store)} · ${won(total(p, state.qty))} · ${escape(p.promo)}</li>`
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

async function loadPrices(signal) {
  try {
    const response = await fetch('./data/prices.json', {cache: 'no-cache', signal});
    return response.ok ? await response.json() : {};
  } catch {
    return {};
  }
}

async function loadPhotos(signal) {
  try {
    const response = await fetch('./data/photos.json', {cache: 'no-cache', signal});
    if (!response.ok) return new Map();
    const entries = await response.json();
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
    <h3><button data-open-product="${escape(p.id)}">${escape(p.name)} ↗</button></h3><span class="promo">${escape(p.promo)}</span>
    <div class="price">${p.price > 0 ? won(p.price) : p.referencePrice ? won(p.referencePrice) + ' 참고가' : '매장 가격 확인'}</div>${p.originalPrice > p.price ? `<del class="unit">${won(p.originalPrice)}</del>` : ''}
    ${comparable(p) ? `<div class="unit">행사 적용 개당 약 ${won(unit(p))}</div>
    <div class="total">${state.qty}개 결제액 ${won(total(p, state.qty))}</div>` : `<div class="total">${escape(p.conditions || '행사 조건은 매장에서 확인')}</div>`}
    <div class="meta">${p.start && p.end ? `행사 기간 ${escape(p.start.slice(5).replace('-', '.'))} ~ ${escape(p.end.slice(5).replace('-', '.'))}` : '기간 미공개'}</div>
    </article>`;
}

function readList(key) {
  try {
    const list = JSON.parse(localStorage.getItem(key));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
function remember(key, values) {
  try { localStorage.setItem(key, JSON.stringify(values)); } catch {}
}
let recent = readList('pt-recent');
let notices = readList('pt-notices');
let releases = [];
let homeGroups = [];
const dayNumber = stamp => Date.parse(stamp + 'T00:00:00Z') / 86400000;
const offerKey = p => JSON.stringify([favoriteKey(p.id), p.start, p.promo, p.conditions || '']);
const isCurrent = p => (!p.start || p.start <= today) && (!p.end || p.end >= today);

function updateNotices() {
  const watched = data.filter(p => saved.has(favoriteKey(p.id)) && isCurrent(p));
  const keys = watched.map(offerKey);
  const known = new Set(readList('pt-known'));
  notices = notices.filter(key => keys.includes(key));
  if (known.size || readList('pt-enabled').length) {
    for (const key of keys) if (!known.has(key) && !notices.includes(key)) notices.push(key);
  }
  // A temporary gap in a store feed must not restart an already seen offer.
  const activeIds = new Set(watched.map(p => favoriteKey(p.id)));
  for (const key of known) {
    try {
      const entry = JSON.parse(key);
      if (Array.isArray(entry) && saved.has(entry[0]) && !activeIds.has(entry[0])) keys.push(key);
    } catch { /* Ignore damaged local history. */ }
  }
  remember('pt-known', keys);
  remember('pt-enabled', [true]);
  remember('pt-notices', notices);
}

function rememberProduct(p) {
  const key = favoriteKey(p.id);
  recent = [key, ...recent.filter(item => item !== key)].slice(0, 12);
  remember('pt-recent', recent);
}

function offerButton(p, note = '') {
  return `<button class="deal" data-open-product="${escape(p.id)}">
    <small>${escape(p.store)} · ${escape(p.promo)}</small>
    <b>${escape(p.name)}</b><span>${escape(note || (p.price ? won(p.price) : '가격 확인'))}</span></button>`;
}

function renderHighlights() {
  const panel = el('highlights');
  if (loading) {
    panel.textContent = '행사를 불러오는 중…';
    return;
  }
  if (catalogError || awaitingOffers()) {
    panel.innerHTML = pendingOffersMessage();
    return;
  }
  const active = data.filter(isCurrent);
  const byId = new Map(active.map(p => [favoriteKey(p.id), p]));
  const alerts = active.filter(p => notices.includes(offerKey(p)) && saved.has(favoriteKey(p.id)));
  const start = dayNumber(today) - (new Date(today).getUTCDay() + 6) % 7;
  const news = releases.filter(p => dayNumber(p.date) >= start && p.date <= today && https(p.source));
  const closing = active.filter(p => dayNumber(p.end) - dayNumber(today) <= 3)
    .sort((a,b) => a.end.localeCompare(b.end));
  const eligible = active.filter(comparable);
  const groups = new Map();
  for (const p of eligible) {
    const key = identity(p);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, new Map());
    const group = groups.get(key);
    if (!group.has(p.store) || unit(p) < unit(group.get(p.store))) group.set(p.store, p);
  }
  homeGroups = [...groups.values()].filter(g => g.size === 4)
    .map(g => [...g.values()].sort((a,b) => unit(a) - unit(b)))
    .sort((a,b) => (unit(b[3])-unit(b[0])) - (unit(a[3])-unit(a[0])));
  const seen = new Set();
  const top = recommendation(eligible).filter(p => {
    const key = identity(p) || p.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a,b) => {
    const saving = p => 1 - unit(p) / Math.max(p.price, p.originalPrice || 0);
    return saving(b) - saving(a);
  }).slice(0,10);
  const section = (title, items, empty) => `<h2>${title}</h2>${items.length
    ? '<div class="rail">' + items.join('') + '</div>' : '<p class="meta">' + empty + '</p>'}`;
  const viewed = recent.map(key => byId.get(key)).filter(Boolean);
  const pending = pendingStores();
  panel.innerHTML = section('찜한 상품 행사 시작 알림', alerts.map(p => offerButton(p, p.start + ' 시작')),
    '앱을 열 때 찜한 상품의 새 행사를 확인해요.') +
    (alerts.length ? '<button class="chip" id="read-alerts">모두 읽음</button>' : '') +
    section('오늘의 추천 행사 TOP 10', top.map((p,i) => offerButton(p, (i+1)+'위 · 개당 약 '+won(unit(p)))), '추천 가능한 행사가 없어요.') +
    '<p class="meta">행사 수량 구매 시 할인율순 · 동일 상품 중복 제외</p>' +
    section('이번 주 편의점 신상', news.map(p => `<article class="deal"><small>${escape(p.store)} · ${escape(p.date.slice(5))} 출시</small><b>${escape(p.name)}</b></article>`), '이번 주 출시일이 확인된 신상을 준비 중이에요.') +
    '<h2>4사 최저가 비교 · '+homeGroups.length+'종</h2><p class="meta">행사 수량 구매 시 개당 약 · 낮은 가격순</p>' +
    (homeGroups.length ? '<div class="rail">' + homeGroups.map(group =>
      `<button class="deal" data-open-product="${escape(group[0].id)}"><b>${escape(group[0].name)}</b>${group.map(p => `<small>${escape(p.store)} · ${escape(p.promo)} · ${won(unit(p))}</small>`).join('')}</button>`).join('') + '</div>' : pending.length
        ? `<p class="meta" role="status">${pending.join(' · ')} 행사 업데이트를 기다리고 있어요.</p>`
        : '<p class="meta">네 곳 모두 비교 가능한 행사가 없어요.</p>') +
    section('행사 종료 임박', closing.map(p => offerButton(p, p.end.slice(5)+' 종료')), '오늘부터 3일 이내에 종료되는 행사가 없어요.') +
    section('최근 본 상품', viewed.map(p => offerButton(p)), '상품을 눌러 비교하면 여기에 표시돼요.') +
    (recent.length ? '<button class="chip" id="clear-recent">기록 삭제</button>' : '');
}

function openComparison(query, product) {
  if (product) rememberProduct(product);
  Object.assign(state, {tab:'all', store:'전체', promo:'전체', limit:32, q:normalize(query)});
  el('query').value = query;
  render();
  window.scrollTo(0,0);
}

function validBarcode(code) {
  if (!/^(?:[0-9]{8}|[0-9]{12,13})$/.test(code)) return false;
  return [...code].reverse().reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10 === 0;
}

let scanSession = 0;
let scannerControls;
function stopCamera() {
  scanSession++;
  scannerControls?.stop();
  scannerControls = null;
  const video = el('preview');
  video.srcObject?.getTracks().forEach(track => track.stop());
  video.srcObject = null;
}
function lookupCode(code) {
  if (!validBarcode(code)) {
    el('scan-status').textContent = '바코드 숫자를 확인해 주세요.';
    return;
  }
  if (loading || catalogError) {
    el('scan-status').textContent = loading ? '목록을 불러오는 중이에요. 잠시 뒤 다시 눌러 주세요.' : '목록을 불러오지 못했어요.';
    return;
  }
  const padded = code.length === 12 ? '0' + code : code;
  const product = data.find(p => isCurrent(p) && p.barcode && String(p.barcode).padStart(13,'0') === padded.padStart(13,'0'));
  if (!product) {
    stopCamera();
    el('scan-status').textContent = '등록된 행사 바코드가 없어요. 상품명으로 검색해 주세요.';
    return;
  }
  el('scanner').close();
  openComparison(String(product.barcode), product);
}
async function startCamera() {
  stopCamera();
  const session = scanSession;
  el('scan-status').textContent = '바코드를 화면 중앙에 맞춰 주세요.';
  try {
    if (!window.ZXingBrowser) await new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = './data/zxing.min.js';
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
    if (session !== scanSession) return;
    const reader = new ZXingBrowser.BrowserMultiFormatOneDReader();
    const controls = await reader.decodeFromConstraints({video:{facingMode:{ideal:'environment'}},audio:false}, el('preview'), result => {
      if (session !== scanSession || !result || !validBarcode(result.getText())) return;
      el('barcode').value = result.getText();
      lookupCode(result.getText());
    });
    if (session !== scanSession) controls.stop();
    else scannerControls = controls;
  } catch {
    if (session === scanSession) {
      stopCamera();
      el('scan-status').textContent = '카메라 권한을 확인하거나 번호를 입력해 주세요.';
    }
  }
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
  if (home) return renderHighlights();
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
  const empty = sources[state.store]?.state === 'unavailable' ? '현재 표시할 행사가 없어요.'
    : '해당하는 행사 상품이 없습니다.';
  el('cards').innerHTML = list.length ? list.slice(0, state.limit).map(card).join('')
    : loading ? '' : (catalogError || awaitingOffers() || pendingStores().includes(state.store)) ? pendingOffersMessage() : `<div class="empty">${empty}</div>`;
  el('more').hidden = list.length <= state.limit;
  el('share').hidden = !state.q || state.tab !== 'all' || !list.length;

}

let acceptedCatalogTime = 0;

function validateRefresh(catalog) {
  const timestamp = Date.parse(catalog.checkedAt);
  if (!Number.isFinite(timestamp) || timestamp < acceptedCatalogTime) {
    throw new Error('Outdated catalog');
  }
  if (!Array.isArray(catalog.products) || !catalog.products.length || !catalog.sources) {
    throw new Error('Incomplete catalog');
  }
  // Validate the publication day, even when opening a cached catalog later.
  const published = seoulDate.format(new Date(timestamp));
  const dates = new Set();
  function validDay(value) {
    if (dates.has(value)) return true;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const day = new Date(value + 'T00:00:00Z');
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) return false;
    dates.add(value);
    return true;
  }
  const counts = new Map(stores.slice(1).map(store => [store, 0]));
  for (const p of catalog.products) {
    if (!counts.has(p.store) || !validDay(p.start) || !validDay(p.end)
        || p.start > published || published > p.end) throw new Error('Invalid offer');
    counts.set(p.store, counts.get(p.store) + 1);
  }
  for (const [store, count] of counts) {
    if (catalog.sources[store]?.count !== count) throw new Error('Incomplete store data');
  }
  return timestamp;
}

async function catalogBytes(signal) {
  const response = await fetch('./data/catalog.json.gz?v=0.5.9', {cache: 'no-cache', signal});
  if (!response.ok || !response.body) throw new Error(response.status);
  return new Uint8Array(await response.arrayBuffer());
}

async function latestCatalog(signal) {
  const key = './data/catalog.json.gz';
  let cache, backup, backupTime = 0;
  try {
    cache = await caches.open('pt-validated-catalog-v1');
    const response = await cache.match(key);
    if (response) {
      const prior = await response.json();
      const time = validateRefresh(prior);
      if (prior.products.some(isCurrent)) {
        backup = prior;
        backupTime = time;
      }
    }
  } catch { /* Storage may be unavailable or damaged. */ }
  try {
    const bytes = await catalogBytes(signal);
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const catalog = gzip
      ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
      : JSON.parse(new TextDecoder().decode(bytes));
    const timestamp = validateRefresh(catalog);
    if (timestamp < backupTime) throw Error('Catalog rollback');
    if (cache && timestamp > backupTime && catalog.products.some(isCurrent)) {
      try {
        await cache.put(key, new Response(JSON.stringify(catalog)));
      } catch { /* A full cache must not block online use. */ }
    }
    return {catalog, timestamp, recovered: false};
  } catch (error) {
    if (!backup) throw error;
    return {catalog: backup, timestamp: backupTime, recovered: true};
  }
}

async function load() {
  const controller = new AbortController();
  const {signal} = controller;
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const [{catalog, timestamp, recovered}, photos, prices] = await Promise.all([
      latestCatalog(signal), loadPhotos(signal), loadPrices(signal),
    ]);
    const next = catalog.products.map(product => {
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
    data = recovered ? next.filter(isCurrent) : next;
    indexProducts(data);
    acceptedCatalogTime = timestamp;
    sources = catalog.sources;
    retryCatalog = recovered;
    catalogError = false;
    if (!awaitingOffers()) updateNotices();
  } catch (error) {
    console.warn('Could not load the official catalog', error);
    retryCatalog = true;
    data = data.filter(isCurrent);
    indexProducts(data);
    catalogError = !data.length;
  } finally {
    clearTimeout(timeout);
    controller.abort();
    loading = false;
    scheduleRefresh();
    render();
  }
}

document.addEventListener('click', event => {
  if (event.target.closest('[data-retry-offers]')) {
    if (!loading) {
      refreshVisibleCatalog();
      render();
    }
    return;
  }
  const selected = event.target.closest('[data-open-product], .product .pack');
  if (selected) {
    const id = selected.dataset.openProduct || selected.closest('.product')?.dataset.productId;
    const p = data.find(item => item.id === id);
    if (p) openComparison(p.name, p);
    return;
  }
  if (event.target.closest('[data-scan]')) {
    el('scanner').showModal();
    el('barcode').value = '';
    startCamera();
    return;
  }
  if (event.target.id === 'clear-recent') {
    recent = [];
    remember('pt-recent', recent);
    render();
  }
  if (event.target.id === 'read-alerts') {
    notices = [];
    remember('pt-notices', notices);
    render();
  }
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
    const known = readList('pt-known').filter(key => !data.some(p => favoriteKey(p.id) === id && offerKey(p) === key));
    if (saved.has(id)) known.push(...data.filter(p => isCurrent(p) && favoriteKey(p.id) === id).map(offerKey));
    remember('pt-known', known);
    if (!awaitingOffers()) updateNotices();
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
  if (next) {
    image.src = next.image;
    return;
  }
  image.closest('.pack')?.remove();
  card.querySelector('.product-thumbnail').hidden = false;
}, true);
el('scanner').addEventListener('close', stopCamera);
el('restart').addEventListener('click', startCamera);
el('lookup').addEventListener('submit', event => {
  event.preventDefault();
  lookupCode(el('barcode').value.trim());
});
window.addEventListener('online', () => {
  if (retryCatalog && !loading) refreshVisibleCatalog();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (el('scanner').open) el('scanner').close();
    stopCamera();
    clearTimeout(refreshTimer);
  } else {
    refreshVisibleCatalog();
  }
});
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
  const url = comparisonLink(new URL(location.href), el('query').value, state.qty);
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
el('install').hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
el('install').addEventListener('click', async () => {
  if (!deferredInstall) {
    el('install-help').showModal();
    return;
  }
  const prompt = deferredInstall;
  deferredInstall = null;
  await prompt.prompt();
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.error);

// A vetted direct sponsor can be configured without injecting third-party scripts or changing rankings.
fetch('./sponsor.json').then(response => response.ok ? response.json() : null).then(ad => {
  if (!ad?.enabled || !ad.label || !https(ad.url)) return;
  el('sponsor').innerHTML = `<strong>광고</strong> · <a href="${https(ad.url)}" target="_blank" rel="sponsored noopener noreferrer">${escape(ad.label)}</a>`;
  el('sponsor').hidden = false;
}).catch(() => {});

fetch('./data/releases.json').then(response => response.json()).then(items => {
  if (!Array.isArray(items)) return;
  releases = items;
  if (state.tab === 'home') render();
}).catch(() => {});
const initial = readComparisonLink(new URL(location.href));
el('query').value = initial.query;
el('qty').value = String(initial.qty);
state.q = normalize(initial.query);
if (initial.query) state.tab = 'all';
state.qty = initial.qty;
render();
load();
scheduleRefresh();
