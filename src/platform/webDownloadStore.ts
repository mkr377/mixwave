import type { DownloadFileOptions, DownloadFileResult, LocalFileStore } from '../core/download/LocalFileStore';

interface WebStoredFile {
  blobUrl?: string;
  size: number;
  text?: string;
}

const webFiles = new Map<string, WebStoredFile>();

function hasDesktopDownloadServer(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  const { protocol, hostname } = window.location;
  if (protocol !== 'http:' && protocol !== 'https:') return false;
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

function toRelativeDownloadPath(virtualPath: string): string {
  return virtualPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^web-downloads\/mixwave\//i, '')
    .replace(/^web-downloads\//i, '')
    .replace(/^mixwave\//i, '');
}

function buildDesktopDownloadUrl(virtualPath: string): string | null {
  if (!hasDesktopDownloadServer()) return null;
  const rel = toRelativeDownloadPath(virtualPath);
  if (!rel) return null;
  const encoded = rel
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${window.location.origin}/__downloads/${encoded}`;
}

/**
 * Returns the persistent desktop server URL (or in-memory Blob object URL in
 * browser-only mode) backing a downloaded file on web, or the original path
 * when it is not a web download.
 */
export function resolveWebDownloadUri(path: string): string {
  if (path.startsWith('/web-downloads/')) {
    const desktopUrl = buildDesktopDownloadUrl(path);
    if (desktopUrl) return desktopUrl;
  }
  return webFiles.get(path)?.blobUrl ?? path;
}

function buildProxiedWebDownloadUrl(
  url: string,
  extraHeaders?: Record<string, string>,
): string {
  if (typeof window === 'undefined' || !window.location?.origin) return url;
  try {
    const resolved = new URL(url, window.location.href);
    if (
      (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
      resolved.origin !== window.location.origin
    ) {
      const headers: Record<string, string> = {};
      const host = resolved.hostname.toLowerCase();
      if (host.endsWith('bilivideo.com') || host.endsWith('hdslb.com') || host.endsWith('bilibili.com')) {
        headers.Referer = 'https://www.bilibili.com/';
      } else if (host.endsWith('kuwo.cn')) {
        headers.Referer = 'https://www.kuwo.cn/';
      } else if (host.endsWith('126.net') || host.endsWith('163.com')) {
        headers.Referer = 'https://music.163.com/';
      } else if (host.endsWith('qq.com') || host.endsWith('gtimg.cn')) {
        headers.Referer = 'https://y.qq.com/';
      }
      if (extraHeaders) Object.assign(headers, extraHeaders);
      const headersParam = encodeURIComponent(JSON.stringify(headers));
      return `${window.location.origin}/__proxy?url=${encodeURIComponent(resolved.href)}&headers=${headersParam}`;
    }
  } catch {
    // Keep original URL on parse failure.
  }
  return url;
}

/**
 * Web/Desktop LocalFileStore.
 * - On MixWave Desktop (`desktop/server.mjs`), persists audio, covers, lyrics
 *   and `downloads-index.json` to disk under `data/downloads/` via `/__downloads`.
 * - In standalone browser previews without the desktop server, falls back to
 *   in-memory Blob object URLs.
 */
export const webFileStore: LocalFileStore = {
  async ensureDir(): Promise<void> {
    // Directories are created automatically by the desktop server or virtual in memory.
  },

  async exists(path: string): Promise<boolean> {
    const desktopUrl = buildDesktopDownloadUrl(path);
    if (desktopUrl) {
      try {
        const res = await fetch(desktopUrl, { method: 'HEAD', cache: 'no-store' });
        return res.ok;
      } catch {
        return false;
      }
    }
    return webFiles.has(path);
  },

  async download(
    url: string,
    destPath: string,
    options: DownloadFileOptions = {},
  ): Promise<DownloadFileResult> {
    if (options.signal?.aborted) throw new Error('Download aborted');

    if (hasDesktopDownloadServer()) {
      const relPath = toRelativeDownloadPath(destPath);
      const wantStream = Boolean(options.onProgress);
      const res = await fetch(`${window.location.origin}/__downloads/fetch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(wantStream ? { 'X-MixWave-Stream-Progress': '1' } : {}),
        },
        body: JSON.stringify({
          path: relPath,
          url,
          headers: options.headers,
        }),
        signal: options.signal,
      });
      if (!res.ok) {
        let message = `Download failed with HTTP ${res.status}`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) message = data.error;
        } catch {
          // Keep HTTP status message.
        }
        throw new Error(message);
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('application/x-ndjson') && res.body?.getReader) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalBytes: number | undefined;
        while (true) {
          const { value, done } = await reader.read();
          if (value) {
            buffer += decoder.decode(value, { stream: !done });
            let newlineIdx = buffer.indexOf('\n');
            while (newlineIdx >= 0) {
              const line = buffer.slice(0, newlineIdx).trim();
              buffer = buffer.slice(newlineIdx + 1);
              if (line) {
                const msg = JSON.parse(line) as {
                  type?: string;
                  receivedBytes?: number;
                  totalBytes?: number;
                  bytes?: number;
                  error?: string;
                };
                if (msg.type === 'progress' && typeof msg.receivedBytes === 'number') {
                  options.onProgress?.({
                    receivedBytes: msg.receivedBytes,
                    totalBytes: typeof msg.totalBytes === 'number' ? msg.totalBytes : undefined,
                  });
                } else if (msg.type === 'done') {
                  finalBytes = typeof msg.bytes === 'number' ? msg.bytes : finalBytes;
                } else if (msg.type === 'error') {
                  throw new Error(msg.error || 'Download failed');
                }
              }
              newlineIdx = buffer.indexOf('\n');
            }
          }
          if (done) break;
        }
        const tail = buffer.trim();
        if (tail) {
          const msg = JSON.parse(tail) as { type?: string; bytes?: number; error?: string };
          if (msg.type === 'done' && typeof msg.bytes === 'number') {
            finalBytes = msg.bytes;
          } else if (msg.type === 'error') {
            throw new Error(msg.error || 'Download failed');
          }
        }
        return { bytes: finalBytes };
      }

      const data = (await res.json()) as { bytes?: number };
      const bytes = typeof data?.bytes === 'number' ? data.bytes : undefined;
      if (bytes !== undefined) {
        options.onProgress?.({ receivedBytes: bytes, totalBytes: bytes });
      }
      return { bytes };
    }

    const fetchUrl = buildProxiedWebDownloadUrl(url, options.headers);
    const res = await fetch(fetchUrl, { signal: options.signal });
    if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
    const lengthHeader = Number(res.headers.get('content-length') ?? '');
    const totalBytes = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : undefined;
    const blob = await res.blob();
    if (options.signal?.aborted) throw new Error('Download aborted');
    options.onProgress?.({ receivedBytes: blob.size, totalBytes: totalBytes ?? blob.size });
    const previous = webFiles.get(destPath);
    if (previous?.blobUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(previous.blobUrl);
    }
    const blobUrl =
      typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : undefined;
    webFiles.set(destPath, { blobUrl, size: blob.size });
    return { bytes: blob.size };
  },

  async writeText(path: string, content: string): Promise<void> {
    const desktopUrl = buildDesktopDownloadUrl(path);
    if (desktopUrl) {
      const res = await fetch(desktopUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: content,
      });
      if (!res.ok) {
        throw new Error(`Write failed with HTTP ${res.status}`);
      }
      return;
    }
    webFiles.set(path, { size: content.length, text: content });
  },

  async readText(path: string): Promise<string | null> {
    const desktopUrl = buildDesktopDownloadUrl(path);
    if (desktopUrl) {
      try {
        const res = await fetch(desktopUrl, { method: 'GET', cache: 'no-store' });
        if (res.status === 404) return null;
        if (!res.ok) return null;
        return await res.text();
      } catch {
        return null;
      }
    }
    return webFiles.get(path)?.text ?? null;
  },

  async delete(path: string): Promise<void> {
    const desktopUrl = buildDesktopDownloadUrl(path);
    if (desktopUrl) {
      await fetch(desktopUrl, { method: 'DELETE' }).catch(() => undefined);
      return;
    }
    const file = webFiles.get(path);
    if (file?.blobUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(file.blobUrl);
    }
    webFiles.delete(path);
  },

  async getSize(path: string): Promise<number | null> {
    const desktopUrl = buildDesktopDownloadUrl(path);
    if (desktopUrl) {
      try {
        const res = await fetch(desktopUrl, { method: 'HEAD', cache: 'no-store' });
        if (!res.ok) return null;
        const len = Number(res.headers.get('content-length') ?? '');
        return Number.isFinite(len) && len >= 0 ? len : null;
      } catch {
        return null;
      }
    }
    return webFiles.get(path)?.size ?? null;
  },
};
