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
const HOST = '127.0.0.1';
const DEFAULT_PORT = Number(process.env.MIXWAVE_PORT) || 37421;
const MAX_PORT = 37521;
const MAX_REDIRECTS = 5;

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

function proxyForward(res, targetUrl, method, headers, bodyBuffer, redirectsLeft, isHead) {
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

  const transport = target.protocol === 'https:' ? https : http;
  const proxyReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method,
      headers: outHeaders,
    },
    (proxyRes) => {
      const status = proxyRes.statusCode || 502;
      const location = proxyRes.headers.location;
      if (
        location &&
        redirectsLeft > 0 &&
        [301, 302, 303, 307, 308].includes(status)
      ) {
        proxyRes.resume();
        const nextUrl = new URL(location, targetUrl).href;
        const nextMethod = status === 303 ? 'GET' : method;
        const nextBody = status === 303 ? Buffer.alloc(0) : bodyBuffer;
        const nextHeaders = { ...outHeaders };
        if (status === 303) {
          delete nextHeaders['Content-Type'];
          delete nextHeaders['content-type'];
        }
        proxyForward(res, nextUrl, nextMethod, nextHeaders, nextBody, redirectsLeft - 1, isHead);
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
      res.writeHead(status, responseHeaders);
      if (isHead) {
        proxyRes.resume();
        res.end();
        return;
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

  proxyReq.on('error', (err) => {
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
  const headers = buildProxyHeaders(req, requestUrl);
  let bodyBuffer;
  try {
    bodyBuffer = await readRequestBody(req);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Failed to read request body' });
    return;
  }
  proxyForward(res, targetUrl, method, headers, bodyBuffer, MAX_REDIRECTS, method === 'HEAD');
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

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url || '/', `http://${HOST}`);
    if (requestUrl.pathname === '/__health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (requestUrl.pathname === '/__proxy') {
      await handleProxy(req, res, requestUrl);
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
