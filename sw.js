// VOP offline support. Keeps what the player has already loaded so the app opens and plays
// without a connection: the page (network first, cached copy when offline), built scripts
// and styles (cache first; their names change with every build), game content (cached copy
// at once, refreshed in the background) and the fonts. Never caches the community API or
// the party relay.

const CACHE = 'vop-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

/** The built files a page names, such as "assets/index-AbC123.js". */
const builtFiles = (html) => new Set(html.match(/assets\/[\w.-]+/g) ?? []);

/**
 * Every build has new file names, so without this each update would leave the last one behind
 * for good. When the page names a different main script, built files it does not name are dropped.
 */
async function dropOldBuild(cache, before, html) {
  const now = builtFiles(html);
  const then = builtFiles(before);
  if (!now.size || !then.size || [...now].every((f) => then.has(f))) return;
  for (const req of await cache.keys()) {
    const at = new URL(req.url).pathname.indexOf('/assets/');
    if (at >= 0 && !now.has(new URL(req.url).pathname.slice(at + 1))) await cache.delete(req);
  }
}

const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && !FONT_HOSTS.includes(url.hostname)) return;
  if (sameOrigin && (url.pathname.includes('/api/') || url.pathname.endsWith('/mp'))) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const c = await caches.open(CACHE);
          const home = new URL('./', self.registration.scope).href;
          if (fresh.ok) {
            const copy = fresh.clone();
            const html = fresh.clone();
            e.waitUntil(
              (async () => {
                const old = await c.match(home);
                if (old) await dropOldBuild(c, await old.text(), await html.text());
                await c.put(home, copy);
              })().catch(() => {}),
            );
          }
          return fresh;
        } catch {
          return (await caches.match(new URL('./', self.registration.scope).href)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  const immutable = sameOrigin && url.pathname.includes('/assets/');
  e.respondWith(
    (async () => {
      const c = await caches.open(CACHE);
      const hit = await c.match(req);
      if (hit && immutable) return hit;
      const refresh = fetch(req)
        .then((res) => {
          if (res.ok || res.type === 'opaque') void c.put(req, res.clone());
          return res;
        })
        .catch(() => null);
      if (hit) {
        e.waitUntil(refresh);
        return hit;
      }
      return (await refresh) ?? Response.error();
    })(),
  );
});
