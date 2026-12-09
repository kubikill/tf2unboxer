const CACHE_PREFIX = 'unboxertf';
const CACHE_NAME = process.env.SENTRY_RELEASE || `${CACHE_PREFIX}@dev`;
const STATIC_EXTENSIONS = new Set(['avif', 'png', 'mp3', 'woff2', 'ttf', 'woff', 'svg']);

self.addEventListener('install', event => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache => cache.addAll(['./']))
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                keys
                    .filter(key => key !== CACHE_NAME && key.startsWith(CACHE_PREFIX))
                    .map(key => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || !url.protocol.startsWith('http')) {
        return;
    }
    const isStatic = STATIC_EXTENSIONS.has(url.pathname.split('.').pop().toLowerCase());
    if (request.headers.has('range')) {
        if (isStatic && url.origin === self.location.origin) {
            event.respondWith(rangeFromCache(event, request));
        }
        return;
    }
    const key = request.mode === 'navigate' ? url.origin + url.pathname : request;
    event.respondWith(isStatic ? cacheFirst(event, request) : networkFirst(event, request, key));
});

function store(event, cache, key, response) {
    if (response.ok && response.status !== 206 && response.type !== 'opaque') {
        event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
    }
}

async function cacheFirst(event, request) {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) {
        return cached;
    }
    const response = await fetch(request);
    store(event, cache, request, response);
    return response;
}

async function networkFirst(event, request, key) {
    const cache = await caches.open(CACHE_NAME);
    try {
        const response = await fetch(request);
        store(event, cache, key, response);
        return response;
    } catch (err) {
        const cached = await cache.match(key) ?? (request.mode === 'navigate' ? await cache.match('./') : undefined);
        if (cached) {
            return cached;
        }
        throw err;
    }
}

async function rangeFromCache(event, request) {
    const full = await cacheFirst(event, new Request(request.url));
    if (!full.ok) {
        return full;
    }
    return sliceRange(request.headers.get('range'), await full.blob(), full.headers.get('Content-Type'));
}

function sliceRange(range, blob, contentType) {
    const headers = new Headers();
    if (contentType) {
        headers.set('Content-Type', contentType);
    }
    const size = blob.size;
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2])) {
        headers.set('Content-Length', String(size));
        return new Response(blob, { status: 200, headers });
    }
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start > end) {
        headers.set('Content-Range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(blob.slice(start, end + 1), { status: 206, headers });
}
