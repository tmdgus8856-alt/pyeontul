'use strict';

const CACHE = 'pyeontul-v0711';
const SHELL = ['./', './index.html', './app.js?v=0.7.11', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('pyeontul-') && key !== CACHE)
    .map(key => caches.delete(key)))));
});
self.addEventListener('fetch', event => {
  const {request} = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  const path = url.pathname.slice(scope.pathname.length);
  if (!url.pathname.startsWith(scope.pathname)
      || !(request.mode === 'navigate' || ['data/catalog.json.gz', 'data/photos.json', 'data/prices.json'].includes(path) || SHELL.includes('./' + path + url.search))) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch {
      return await cache.match(request) || (request.mode === 'navigate' && await cache.match('./'))
        || Response.error();
    }
  })());
});
