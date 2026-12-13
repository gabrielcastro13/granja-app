/* SmartEggs — Service Worker (uso offline)
   O que faz:
   1) Guarda o programa (index.html) no aparelho. Com internet, sempre usa a versão mais nova do servidor
      (rede primeiro, com limite de 4 s para sinal fraco); sem internet, abre a última versão guardada.
   2) Guarda fontes, ícones e bibliotecas externas (Chart.js, QRCode, Tabler Icons, Google Fonts).
   3) NUNCA guarda nem intercepta chamadas ao Supabase: os dados continuam vindo direto do banco.
   Quando mudar a lista de bibliotecas externas abaixo, aumente EXT_V. O index.html não precisa de versão. */
const SHELL_C = 'smarteggs-shell-v1';
const EXT_V = 'v1';
const EXT_C = 'smarteggs-ext-' + EXT_V;
const SHELL_URLS = ['/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
const EXT_URLS = [
  'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
  'https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.46.0/dist/tabler-icons.min.css',
  'https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@400;500;600&display=swap'
];
const EXT_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

async function guardarExterno(cache, url) {
  try {
    const r = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!r || !r.ok) return;
    await cache.put(url, r.clone());
    if (/\.css(\?|$)|fonts\.googleapis\.com/.test(url)) {     // CSS: guarda também as fontes que ele pede
      const txt = await r.text();
      const achados = [...txt.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map(m => m[1]).filter(u => !u.startsWith('data:'));
      for (const rel of achados) {
        let abs; try { abs = new URL(rel, url).href; } catch (e) { continue; }
        if (!/\.(woff2?|ttf|otf)(\?|$)/i.test(abs)) continue;
        if (await cache.match(abs)) continue;
        try { const f = await fetch(abs, { mode: 'cors', credentials: 'omit' }); if (f && f.ok) await cache.put(abs, f); } catch (e) {}
      }
    }
  } catch (e) { console.warn('SW: não guardou', url, e && e.message); /* sem internet agora: o próximo acesso online completa */ }
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL_C);
    for (const u of SHELL_URLS) { try { const r = await fetch(u, { cache: 'reload' }); if (r && r.ok && !r.redirected) await shell.put(u, r); } catch (err) {} }
    const ext = await caches.open(EXT_C);
    for (const u of EXT_URLS) await guardarExterno(ext, u);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter(n => n !== SHELL_C && n !== EXT_C && n.startsWith('smarteggs-')).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

async function navegacao(req) {
  const cache = await caches.open(SHELL_C);
  const guardado = await cache.match('/index.html');
  const rede = fetch(req).then(r => {
    if (r && r.ok && !r.redirected && r.type === 'basic') cache.put('/index.html', r.clone());
    return r;
  });
  rede.catch(() => {});
  if (!guardado) return rede;
  try {
    return await Promise.race([rede, new Promise((_, rej) => setTimeout(() => rej(new Error('lento')), 4000))]);
  } catch (e) { return guardado; }
}

async function externo(req) {
  const cache = await caches.open(EXT_C);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const r = await fetch(req);
  if (r && r.ok) cache.put(req.url, r.clone());
  return r;
}

async function mesmoSite(req) {            // manifest e ícones: usa o guardado e atualiza em segundo plano
  const cache = await caches.open(SHELL_C);
  const hit = await cache.match(new URL(req.url).pathname);
  const rede = fetch(req).then(r => { if (r && r.ok && !r.redirected) cache.put(new URL(req.url).pathname, r.clone()); return r; });
  rede.catch(() => {});
  return hit || rede;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url; try { url = new URL(req.url); } catch (err) { return; }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return;
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') { e.respondWith(navegacao(req)); return; }
    if (SHELL_URLS.includes(url.pathname) && url.pathname !== '/index.html') { e.respondWith(mesmoSite(req)); return; }
    return;                                  // sw.js, funções do Netlify etc.: direto da rede
  }
  if (EXT_HOSTS.includes(url.hostname)) { e.respondWith(externo(req)); return; }
  // Supabase e qualquer outro endereço: não mexe
});
