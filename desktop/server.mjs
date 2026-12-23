import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = process.env.MIXWAVE_DIST_DIR
  ? path.resolve(process.env.MIXWAVE_DIST_DIR)
  : fs.existsSync(path.resolve(__dirname, 'dist-web', 'index.html'))
    ? path.resolve(__dirname, 'dist-web')
    : path.resolve(__dirname, '..', 'dist-web');
const DOWNLOADS_DIR = process.env.MIXWAVE_DOWNLOADS_DIR
  ? path.resolve(process.env.MIXWAVE_DOWNLOADS_DIR)
  : path.resolve(__dirname, 'data', 'downloads');
const HOST = '127.0.0.1';
const DEFAULT_PORT = Number(process.env.MIXWAVE_PORT) || 37421;
const MAX_PORT = 37521;
const MAX_REDIRECTS = 5;

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15000 });

const IMAGE_CACHE_MAX_ITEMS = 240;
const IMAGE_CACHE_MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const IMAGE_CACHE_MAX_SINGLE_BYTES = 1024 * 1024;
const imageCache = new Map();
let imageCacheTotalBytes = 0;

function getCachedImage(key) {
  const hit = imageCache.get(key);
  if (!hit) return null;
  imageCache.delete(key);
  imageCache.set(key, hit);
  return hit;
}

function hasValidImageMagic(buf) {
  if (!buf || buf.length < 4) return false;
  // JPEG (FF D8 FF)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG (89 50 4E 47)
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // GIF (47 49 46 38)
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true;
  // RIFF / WebP (52 49 46 46)
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return true;
  // BMP (42 4D)
  if (buf[0] === 0x42 && buf[1] === 0x4d) return true;
  // AVIF / HEIC ftyp box
  if (buf.length >= 12 && buf.slice(4, 8).toString('ascii') === 'ftyp') return true;
  return false;
}

function setCachedImage(key, contentType, buffer) {
  if (!buffer || buffer.length === 0 || buffer.length > IMAGE_CACHE_MAX_SINGLE_BYTES) return;
  if (!hasValidImageMagic(buffer)) return;
  const existing = imageCache.get(key);
  if (existing) {
    imageCacheTotalBytes -= existing.buffer.length;
    imageCache.delete(key);
  }
  imageCache.set(key, { contentType, buffer });
  imageCacheTotalBytes += buffer.length;
  while (imageCache.size > IMAGE_CACHE_MAX_ITEMS || imageCacheTotalBytes > IMAGE_CACHE_MAX_TOTAL_BYTES) {
    const oldestKey = imageCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = imageCache.get(oldestKey);
    imageCache.delete(oldestKey);
    if (oldest) imageCacheTotalBytes -= oldest.buffer.length;
  }
}

function isImageProxyRequest(targetUrl, incomingHeaders) {
  const accept = String(incomingHeaders?.accept || '').toLowerCase();
  if (accept.includes('image/')) return true;
  if (/[?&]type=pic(?:&|$)/i.test(targetUrl)) return true;
  if (/\/albumcover\/|\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(targetUrl)) return true;
  return false;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.lrc': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,HEAD,PUT,DELETE,OPTIONS,PROPFIND,MKCOL',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers':
    'Content-Type,Content-Length,Content-Range,Accept-Ranges,Content-Disposition,ETag,Last-Modified',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
  });
  res.end(payload);
}

function parseHeaderMap(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === undefined || value === null) continue;
      out[String(key)] = Array.isArray(value) ? value.map(String).join(', ') : String(value);
    }
    return out;
  } catch {
    return {};
  }
}

function buildProxyHeaders(req, requestUrl) {
  const forwarded = {};
  const skipIncoming = new Set([
    'host',
    'connection',
    'proxy-connection',
    'x-mixwave-proxy-headers',
    'accept-encoding',
    'content-length',
    'origin',
    'referer',
    'transfer-encoding',
    'upgrade',
    'sec-fetch-mode',
    'sec-fetch-site',
    'sec-fetch-dest',
    'sec-ch-ua',
    'sec-ch-ua-mobile',
    'sec-ch-ua-platform',
  ]);
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (skipIncoming.has(lower)) continue;
    if (!lower.startsWith('sec-')) forwarded[key] = value;
  }

  const customFromHeader = parseHeaderMap(req.headers['x-mixwave-proxy-headers']);
  const customFromQuery = parseHeaderMap(requestUrl.searchParams.get('headers'));
  const custom = { ...customFromHeader, ...customFromQuery };
  for (const [key, value] of Object.entries(custom)) {
    setHeaderCaseInsensitive(forwarded, key, value);
  }

  // Preserve browser Range requests (and let proxy headers override when supplied).
  if (req.headers.range && !custom.Range && !custom.range) {
    setHeaderCaseInsensitive(forwarded, 'Range', req.headers.range);
  }
  return forwarded;
}

function setHeaderCaseInsensitive(headers, name, value) {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) delete headers[key];
  }
  headers[name] = value;
}

function readRequestBody(req) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return Promise.resolve(Buffer.alloc(0));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function proxyForward(
  res,
  targetUrl,
  method,
  headers,
  bodyBuffer,
  redirectsLeft,
  isHead,
  options = {},
) {
  const { isImage = false, cacheKey = null, hasRange = false } = options;
  let target;
  try {
    target = new URL(targetUrl);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid target url' });
    return;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    sendJson(res, 400, { ok: false, error: 'Unsupported protocol' });
    return;
  }

  const outHeaders = { ...headers };
  delete outHeaders['Content-Length'];
  delete outHeaders['content-length'];
  if (bodyBuffer && bodyBuffer.length > 0) {
    outHeaders['Content-Length'] = String(bodyBuffer.length);
  }

  const isHttps = target.protocol === 'https:';
  const transport = isHttps ? https : http;
  const timeoutMs = isImage ? 4500 : hasRange ? 15000 : 10000;
  let settled = false;

  const proxyReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method,
      headers: outHeaders,
      agent: isHttps ? httpsAgent : httpAgent,
    },
    (proxyRes) => {
      const status = proxyRes.statusCode || 502;
      const location = proxyRes.headers.location;
      if (
        location &&
        redirectsLeft > 0 &&
        [301, 302, 303, 307, 308].includes(status)
      ) {
        settled = true;
        proxyRes.resume();
        const nextUrl = new URL(location, targetUrl).href;
        const nextMethod = status === 303 ? 'GET' : method;
        const nextBody = status === 303 ? Buffer.alloc(0) : bodyBuffer;
        const nextHeaders = { ...outHeaders };
        if (status === 303) {
          delete nextHeaders['Content-Type'];
          delete nextHeaders['content-type'];
        }
        proxyForward(res, nextUrl, nextMethod, nextHeaders, nextBody, redirectsLeft - 1, isHead, options);
        return;
      }

      const ct = String(proxyRes.headers['content-type'] || '').toLowerCase();
      if (
        isImage &&
        status >= 200 &&
        status < 300 &&
        ct &&
        !ct.includes('image/') &&
        !ct.includes('octet-stream')
      ) {
        settled = true;
        proxyRes.resume();
        sendJson(res, 502, { ok: false, error: `Upstream returned non-image content-type: ${ct}` });
        return;
      }

      const responseHeaders = { ...CORS_HEADERS };
      for (const [key, value] of Object.entries(proxyRes.headers)) {
        if (value === undefined) continue;
        const lower = key.toLowerCase();
        if (
          lower === 'connection' ||
          lower === 'keep-alive' ||
          lower === 'transfer-encoding' ||
          lower === 'upgrade'
        ) {
          continue;
        }
        responseHeaders[key] = value;
      }

      const shouldCacheImage =
        isImage &&
        !isHead &&
        method === 'GET' &&
        status === 200 &&
        cacheKey &&
        (ct.includes('image/') || ct.includes('octet-stream'));

      if (isImage && status === 200) {
        responseHeaders['Cache-Control'] = 'public, max-age=86400';
      }

      settled = true;
      res.writeHead(status, responseHeaders);
      if (isHead) {
        proxyRes.resume();
        res.end();
        return;
      }

      if (shouldCacheImage) {
        const chunks = [];
        let total = 0;
        let overflow = false;
        proxyRes.on('data', (chunk) => {
          if (!overflow) {
            total += chunk.length;
            if (total <= IMAGE_CACHE_MAX_SINGLE_BYTES) {
              chunks.push(chunk);
            } else {
              overflow = true;
              chunks.length = 0;
            }
          }
        });
        proxyRes.on('end', () => {
          if (!overflow && chunks.length > 0) {
            setCachedImage(cacheKey, responseHeaders['content-type'] || 'image/jpeg', Buffer.concat(chunks));
          }
        });
      }

      proxyRes.pipe(res);
      proxyRes.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      res.on('close', () => {
        if (!res.writableEnded) proxyRes.destroy();
      });
    },
  );

  proxyReq.setTimeout(timeoutMs, () => {
    if (settled) return;
    settled = true;
    proxyReq.destroy();
    if (!res.headersSent) {
      sendJson(res, 504, { ok: false, error: `Proxy upstream timed out after ${timeoutMs}ms` });
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  proxyReq.on('error', (err) => {
    if (settled) return;
    settled = true;
    if (!res.headersSent) {
      sendJson(res, 502, { ok: false, error: `Proxy request failed: ${err.message}` });
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  if (bodyBuffer && bodyBuffer.length > 0) {
    proxyReq.end(bodyBuffer);
  } else {
    proxyReq.end();
  }
}

async function handleProxy(req, res, requestUrl) {
  const targetUrl = requestUrl.searchParams.get('url');
  if (!targetUrl) {
    if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }
    sendJson(res, 400, { ok: false, error: 'Missing url query parameter' });
    return;
  }
  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid url parameter' });
    return;
  }
  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    sendJson(res, 400, { ok: false, error: 'Only http and https urls are supported' });
    return;
  }

  const method = (req.method || 'GET').toUpperCase();
  const isImage = (method === 'GET' || method === 'HEAD') && isImageProxyRequest(targetUrl, req.headers);
  const cacheKey = isImage ? targetUrl : null;
  if (cacheKey && method === 'GET') {
    const cached = getCachedImage(cacheKey);
    if (cached) {
      res.writeHead(200, {
        ...CORS_HEADERS,
        'Content-Type': cached.contentType,
        'Content-Length': cached.buffer.length,
        'Cache-Control': 'public, max-age=86400',
        'X-MixWave-Cache': 'HIT',
      });
      res.end(cached.buffer);
      return;
    }
  }

  const headers = buildProxyHeaders(req, requestUrl);
  let bodyBuffer;
  try {
    bodyBuffer = await readRequestBody(req);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Failed to read request body' });
    return;
  }
  proxyForward(res, targetUrl, method, headers, bodyBuffer, MAX_REDIRECTS, method === 'HEAD', {
    isImage,
    cacheKey,
    hasRange: Boolean(req.headers.range),
  });
}

function serveStatic(req, res, requestUrl) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(requestUrl.pathname);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid path' });
    return;
  }
  const indexPath = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(indexPath)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('dist-web/index.html not found. Run "pnpm run build:web" first.');
    return;
  }

  const relative = pathname.replace(/^\/+/, '');
  let filePath = path.resolve(DIST_DIR, relative);
  if (relative === '' || relative === '/') {
    filePath = indexPath;
  }
  const insideDist = filePath === DIST_DIR || filePath.startsWith(`${DIST_DIR}${path.sep}`);
  if (!insideDist) {
    sendJson(res, 403, { ok: false, error: 'Forbidden' });
    return;
  }

  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    const ext = path.extname(pathname);
    if (ext) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    filePath = indexPath;
    stat = fs.statSync(indexPath);
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control':
      ext === '.html' ? 'no-cache' : ext === '.js' || ext === '.css' ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
  };
  res.writeHead(200, headers);
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath)
    .on('error', () => {
      if (!res.writableEnded) res.end();
    })
    .pipe(res);
}

function resolveDownloadFilePath(rawRelPath) {
  if (!rawRelPath || rawRelPath.includes('\0')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawRelPath);
  } catch {
    return null;
  }
  const normalized = decoded
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^web-downloads\/mixwave\//i, '')
    .replace(/^mixwave\//i, '');
  if (!normalized || normalized.includes('\0')) return null;
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
    return null;
  }
  const resolved = path.resolve(DOWNLOADS_DIR, ...segments);
  const rootWithSep = DOWNLOADS_DIR.endsWith(path.sep) ? DOWNLOADS_DIR : `${DOWNLOADS_DIR}${path.sep}`;
  if (!resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

function buildDefaultDownloadHeaders(targetUrl, extraHeaders) {
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept-Encoding': 'identity',
  };
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    if (host.endsWith('bilivideo.com') || host.endsWith('hdslb.com') || host.endsWith('bilibili.com')) {
      headers.Referer = 'https://www.bilibili.com/';
    } else if (host.endsWith('kuwo.cn')) {
      headers.Referer = 'https://www.kuwo.cn/';
    } else if (host.endsWith('126.net') || host.endsWith('163.com')) {
      headers.Referer = 'https://music.163.com/';
    } else if (host.endsWith('qq.com') || host.endsWith('gtimg.cn')) {
      headers.Referer = 'https://y.qq.com/';
    }
  } catch {
    // Ignore malformed URL.
  }
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) {
        setHeaderCaseInsensitive(headers, String(k), String(v));
      }
    }
  }
  return headers;
}

function streamRemoteToFile(targetUrl, destPath, headers, options = {}) {
  const { redirectsLeft = MAX_REDIRECTS, onProgress, signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Download aborted'));
      return;
    }
    let target;
    try {
      target = new URL(targetUrl);
    } catch {
      reject(new Error('Invalid download URL'));
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      reject(new Error('Unsupported download protocol'));
      return;
    }
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;
    let settled = false;
    let outStream = null;
    let tmpPath = null;

    const cleanupTmp = () => {
      if (outStream) {
        outStream.destroy();
        outStream = null;
      }
      if (tmpPath) {
        const toDelete = tmpPath;
        tmpPath = null;
        fs.promises.unlink(toDelete).catch(() => undefined);
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      cleanupTmp();
      reject(err);
    };

    const req = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        family: 4,
        headers,
        agent: isHttps ? httpsAgent : httpAgent,
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        const location = upstreamRes.headers.location;
        if (location && redirectsLeft > 0 && [301, 302, 303, 307, 308].includes(status)) {
          settled = true;
          if (signal) signal.removeEventListener('abort', onAbort);
          upstreamRes.resume();
          const nextUrl = new URL(location, targetUrl).href;
          streamRemoteToFile(nextUrl, destPath, headers, {
            redirectsLeft: redirectsLeft - 1,
            onProgress,
            signal,
          }).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          upstreamRes.resume();
          fail(new Error(`Download failed with HTTP ${status}`));
          return;
        }
        const lengthHeader = Number(upstreamRes.headers['content-length'] || '');
        const totalBytes = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : undefined;

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        tmpPath = `${destPath}.${process.pid}.${Date.now()}.part`;
        const out = fs.createWriteStream(tmpPath, { highWaterMark: 256 * 1024 });
        outStream = out;
        let bytes = 0;
        let lastEmitAt = 0;
        let lastEmitRatio = -1;

        upstreamRes.on('data', (chunk) => {
          bytes += chunk.length;
          if (onProgress) {
            const now = Date.now();
            const ratio = totalBytes ? bytes / totalBytes : -1;
            const timeElapsed = now - lastEmitAt >= 120;
            const ratioAdvanced = ratio >= 0 && (lastEmitRatio < 0 || ratio - lastEmitRatio >= 0.02);
            if (timeElapsed || ratioAdvanced) {
              lastEmitAt = now;
              if (ratio >= 0) lastEmitRatio = ratio;
              onProgress({ receivedBytes: bytes, totalBytes });
            }
          }
        });
        upstreamRes.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => {
          if (settled) return;
          settled = true;
          if (signal) signal.removeEventListener('abort', onAbort);
          const finishedTmp = tmpPath;
          tmpPath = null;
          outStream = null;
          if (!finishedTmp) {
            reject(new Error('Temporary file missing'));
            return;
          }
          fs.promises
            .rename(finishedTmp, destPath)
            .then(() => {
              onProgress?.({ receivedBytes: bytes, totalBytes: totalBytes ?? bytes });
              resolve({ bytes });
            })
            .catch((err) => {
              fs.promises.unlink(finishedTmp).catch(() => undefined);
              reject(err);
            });
        });
        upstreamRes.pipe(out);
      },
    );

    const onAbort = () => {
      req.destroy(new Error('Download aborted'));
      fail(new Error('Download aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    req.setTimeout(45000, () => {
      req.destroy(new Error('Download timed out'));
    });
    req.on('error', fail);
    req.end();
  });
}

async function handleDownloads(req, res, requestUrl) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  const subPath = requestUrl.pathname.slice('/__downloads'.length).replace(/^\/+/, '');

  if (method === 'POST' && subPath === 'fetch') {
    let bodyBuf;
    try {
      bodyBuf = await readRequestBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Failed to read request body' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(bodyBuf.toString('utf8'));
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON payload' });
      return;
    }
    const filePath = resolveDownloadFilePath(String(payload?.path || ''));
    const targetUrl = String(payload?.url || '');
    if (!filePath || !targetUrl) {
      sendJson(res, 400, { ok: false, error: 'Missing path or url' });
      return;
    }
    const streamProgress = String(req.headers['x-mixwave-stream-progress'] || '') === '1';
    const controller = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.on('close', onClientClose);

    if (streamProgress) {
      res.writeHead(200, {
        ...CORS_HEADERS,
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });
      try {
        const headers = buildDefaultDownloadHeaders(targetUrl, payload?.headers);
        const result = await streamRemoteToFile(targetUrl, filePath, headers, {
          signal: controller.signal,
          onProgress: ({ receivedBytes, totalBytes }) => {
            if (!res.writableEnded) {
              res.write(`${JSON.stringify({ type: 'progress', receivedBytes, totalBytes })}\n`);
            }
          },
        });
        if (!res.writableEnded) {
          res.write(`${JSON.stringify({ type: 'done', ok: true, bytes: result.bytes })}\n`);
          res.end();
        }
      } catch (err) {
        if (!res.writableEnded) {
          res.write(
            `${JSON.stringify({
              type: 'error',
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })}\n`,
          );
          res.end();
        }
      } finally {
        req.removeListener('close', onClientClose);
      }
      return;
    }

    try {
      const headers = buildDefaultDownloadHeaders(targetUrl, payload?.headers);
      const result = await streamRemoteToFile(targetUrl, filePath, headers, {
        signal: controller.signal,
      });
      sendJson(res, 200, { ok: true, bytes: result.bytes });
    } catch (err) {
      sendJson(res, 502, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      req.removeListener('close', onClientClose);
    }
    return;
  }

  const filePath = resolveDownloadFilePath(subPath);
  if (!filePath) {
    sendJson(res, 400, { ok: false, error: 'Invalid download path' });
    return;
  }

  if (method === 'PUT') {
    let bodyBuf;
    try {
      bodyBuf = await readRequestBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Failed to read request body' });
      return;
    }
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tmpPath, bodyBuf);
    await fs.promises.rename(tmpPath, filePath);
    sendJson(res, 200, { ok: true, bytes: bodyBuf.length });
    return;
  }

  if (method === 'DELETE') {
    await fs.promises.unlink(filePath).catch((err) => {
      if (err && err.code !== 'ENOENT') throw err;
    });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  let stat = null;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = ext === '.json' || ext === '.lrc' ? 'no-store' : 'public, max-age=3600';
  const totalSize = stat.size;
  const rangeHeader = req.headers.range;

  if (rangeHeader && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const [rawStart, rawEnd] = rangeHeader.slice('bytes='.length).split(',')[0].trim().split('-');
    let start = rawStart === '' ? NaN : Number.parseInt(rawStart, 10);
    let end = rawEnd === '' ? NaN : Number.parseInt(rawEnd, 10);
    if (Number.isNaN(start) && !Number.isNaN(end)) {
      start = Math.max(0, totalSize - end);
      end = totalSize - 1;
    } else if (!Number.isNaN(start) && Number.isNaN(end)) {
      end = totalSize - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || end >= totalSize || start > end) {
      res.writeHead(416, {
        'Content-Range': `bytes */${totalSize}`,
        ...CORS_HEADERS,
      });
      res.end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...CORS_HEADERS,
      'Content-Type': contentType,
      'Content-Length': chunkSize,
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath, { start, end })
      .on('error', () => {
        if (!res.writableEnded) res.end();
      })
      .pipe(res);
    return;
  }

  res.writeHead(200, {
    ...CORS_HEADERS,
    'Content-Type': contentType,
    'Content-Length': totalSize,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath)
    .on('error', () => {
      if (!res.writableEnded) res.end();
    })
    .pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url || '/', `http://${HOST}`);
    if (requestUrl.pathname === '/__health') {
      sendJson(res, 200, { ok: true, downloads: true });
      return;
    }
    if (requestUrl.pathname === '/__proxy') {
      await handleProxy(req, res, requestUrl);
      return;
    }
    if (requestUrl.pathname === '/__downloads' || requestUrl.pathname.startsWith('/__downloads/')) {
      await handleDownloads(req, res, requestUrl);
      return;
    }
    serveStatic(req, res, requestUrl);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

function listen(port) {
  const onError = (err) => {
    if (err && err.code === 'EADDRINUSE' && port < MAX_PORT) {
      console.log(`[MixWave] Port ${port} is in use, trying ${port + 1}...`);
      listen(port + 1);
      return;
    }
    console.error(`[MixWave] Server failed to start: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  };
  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    console.log(`[MixWave] Desktop server running at http://${HOST}:${port}`);
    console.log(`[MixWave] Serving ${DIST_DIR}`);
  });
}

listen(DEFAULT_PORT);

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
