'use strict';

const CACHE_NAME = 't3-swipe-shell-v12';

const SHELL_ASSETS = [
  '/',
  '/feed.css',
  '/feed.js',
  '/attention.js',
  '/thread-links.js',
  '/decisions.js',
  '/decisions.css',
  '/i18n.js',
  '/manifest.ru.webmanifest',
  '/markdown.js',
  '/marked.js',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-maskable.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

const SHELL_PATHS = new Set(SHELL_ASSETS);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('t3-swipe-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isPrivateOrDynamic(request, url) {
  if (request.method !== 'GET') return true;
  if (url.origin !== self.location.origin) return true;
  if (url.pathname.startsWith('/api/')) return true;
  if (url.pathname === '/api') return true;
  if (request.headers.has('authorization')) return true;
  if (request.cache === 'no-store') return true;
  return false;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (isPrivateOrDynamic(request, url)) {
    return;
  }

  const path = request.mode === 'navigate' ? '/' : url.pathname;
  if (!SHELL_PATHS.has(path)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request);
      if (response.ok && response.type === 'basic' && !response.redirected &&
          !response.headers.get('cache-control')?.includes('no-store')) {
        await cache.put(path, response.clone());
      }
      return response;
    } catch {
      return (await cache.match(path)) || Response.error();
    }
  })());
});
