// 離線開啟用的 service worker。
//
// 更新規則（改版時請照著做）：
// - index.html 直接改就好。有網路時一律先拿最新版，不必改這個檔案。
// - vendor/ 裡的檔案存過就不再重抓。內容要換，就要換檔名，例如 jszip-3.10.2.min.js。
// - 使用者的歌和定調在 localStorage，這裡完全不碰。

const CACHE = 'sax-practice-v1';
const WAIT_MS = 3000;                    // 網路這麼久沒回應，就先用存好的版本
const INDEX = new URL('./', self.location).href;
const EXTRAS = ['manifest.json', 'icon-180.png', 'icon-512.png'].map(p => new URL(p, INDEX).href);

async function fetchOk(url, init) {
  const res = await fetch(url, init);
  if (!res.ok || res.redirected) throw new Error('拿不到 ' + url + '（' + res.status + '）');
  return res;
}

// 拿最新的 index.html，連同它用到的 vendor/ 檔案一起存好。
// vendor/ 有任何一個拿不到就整個放棄，繼續用舊版，不會存成半新半舊。
async function refresh(mustStore) {
  const res = await fetchOk(INDEX, { cache: 'no-cache' });
  const html = await res.clone().text();
  const wanted = [...new Set(html.match(/vendor\/[\w.-]+/g) || [])].map(p => new URL(p, INDEX).href);
  const cache = await caches.open(CACHE);
  for (const url of wanted) {
    if (await cache.match(url)) continue;
    const file = await fetchOk(url);
    try { await cache.put(url, file); } catch (e) { if (mustStore) throw e; return res; }
  }
  try { await cache.put(INDEX, res.clone()); } catch (e) { if (mustStore) throw e; return res; }
  for (const { url } of await cache.keys()) {
    if (url.startsWith(INDEX + 'vendor/') && !wanted.includes(url)) await cache.delete(url);
  }
  return res;
}

async function openPage(event) {
  const cached = await (await caches.open(CACHE)).match(INDEX);
  const latest = refresh(false);
  event.waitUntil(latest.catch(() => {}));       // 等太久先開舊版時，背景仍會把新版存完
  if (!cached) return latest.catch(() => fetch(INDEX));
  const timeout = new Promise(resolve => setTimeout(resolve, WAIT_MS, cached));
  return Promise.race([latest.catch(() => cached), timeout]);
}

async function openVendor(url) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(url);
  if (cached) return cached;
  const res = await fetch(url);
  if (res.ok) await cache.put(url, res.clone()).catch(() => {});
  return res;
}

async function openExtra(url) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetchOk(url);
    await cache.put(url, res.clone()).catch(() => {});
    return res;
  } catch {
    return (await cache.match(url)) || Response.error();
  }
}

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(refresh(true).then(() => Promise.all(EXTRAS.map(openExtra))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // 同一個 github.io 網域可能有別的專案，只清自己的舊快取
    for (const name of await caches.keys()) {
      if (name.startsWith('sax-practice-') && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = event.request.url.split(/[?#]/)[0];
  if (url === INDEX || url === INDEX + 'index.html') event.respondWith(openPage(event));
  else if (url.startsWith(INDEX + 'vendor/')) event.respondWith(openVendor(url));
  else if (EXTRAS.includes(url)) event.respondWith(openExtra(url));
});
