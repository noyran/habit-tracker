// Service worker: офлайн-режим и быстрая загрузка.
// Данные привычек хранятся в localStorage, а запросы к Supabase в кеш не попадают никогда.
//
// Как это работает на опубликованном сайте:
//  • все файлы сайта лежат в кеше одной версии и отдаются из него сразу — без ожидания сети
//    (быстро на плохом мобильном интернете, работает офлайн, старые и новые файлы не смешиваются);
//  • при публикации GitHub Actions подставляет в VERSION номер коммита → браузер видит новый sw.js,
//    скачивает новую версию целиком в фоне и переключается на неё (страница перезагружается сама,
//    если не открыт диалог; см. app.js). Вручную поднимать VERSION не нужно.
// Локально (localhost / 127.0.0.1) файлы всегда берутся из сети, чтобы правки были видны сразу.
const VERSION = "dev";
const CACHE = `habit-tracker-${VERSION}`;
const DEV = ["localhost", "127.0.0.1", "[::1]"].includes(self.location.hostname);
const SHELL = [
  "./",
  "index.html",
  "css/style.css",
  "js/app.js",
  "js/store.js",
  "js/sync.js",
  "js/dates.js",
  "config.js",
  "manifest.webmanifest",
  "favicon.ico",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/apple-touch-icon.png",
];
// Модуль supabase-js с CDN (точная версия, файлы не меняются) — тоже в кеш,
// чтобы синхронизация поднималась после офлайн-запуска. Он тянет зависимости с того же CDN.
const CDN = "https://cdn.jsdelivr.net/npm/";

self.addEventListener("install", (e) => {
  // cache: "reload" — мимо HTTP-кеша браузера (GitHub Pages разрешает хранить файлы 10 минут),
  // иначе в кеш новой версии могли бы попасть старые файлы.
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("habit-tracker-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const sameOrigin = new URL(req.url).origin === self.location.origin;
  if (!sameOrigin && !req.url.startsWith(CDN)) return; // Supabase API и прочее — напрямую в сеть
  e.respondWith(DEV ? networkFirst(req, sameOrigin) : cacheFirst(req, sameOrigin));
});

const fromCache = (req, sameOrigin) =>
  caches
    .match(req, { ignoreSearch: sameOrigin })
    .then((hit) => hit || (req.mode === "navigate" ? caches.match("index.html") : undefined));

function save(req, res, sameOrigin) {
  if (res.ok && (sameOrigin || res.type === "cors")) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}

/** Опубликованный сайт: из кеша текущей версии; чего нет в кеше — из сети (и сохранить). */
async function cacheFirst(req, sameOrigin) {
  const hit = await fromCache(req, sameOrigin);
  if (hit) return hit;
  try {
    return save(req, await fetch(req), sameOrigin);
  } catch (err) {
    return Response.error();
  }
}

/** Локальная разработка: из сети, а без сети — из кеша. */
async function networkFirst(req, sameOrigin) {
  try {
    return save(req, await fetch(req), sameOrigin);
  } catch (err) {
    return (await fromCache(req, sameOrigin)) || Response.error();
  }
}
