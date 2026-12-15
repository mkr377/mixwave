import type { DownloadFileOptions, DownloadFileResult, LocalFileStore } from '../core/download/LocalFileStore';

interface WebStoredFile {
  blobUrl?: string;
  size: number;
  text?: string;
}

const webFiles = new Map<string, WebStoredFile>();

/**
 * Returns the object URL backing a downloaded file on the web build, or the
 * original path when it is not a web download.
 */
export function resolveWebDownloadUri(path: string): string {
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
 * Browser LocalFileStore used instead of expo-file-system on web. Keeps files
 * as Blob object URLs in memory so downloads degrade safely without throwing.
 */
export const webFileStore: LocalFileStore = {
  async ensureDir(): Promise<void> {
    // Directories are virtual in the browser store.
  },

  async exists(path: string): Promise<boolean> {
    return webFiles.has(path);
  },

  async download(
    url: string,
    destPath: string,
    options: DownloadFileOptions = {},
  ): Promise<DownloadFileResult> {
    if (options.signal?.aborted) throw new Error('Download aborted');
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
    webFiles.set(path, { size: content.length, text: content });
  },

  async readText(path: string): Promise<string | null> {
    return webFiles.get(path)?.text ?? null;
  },

  async delete(path: string): Promise<void> {
    const file = webFiles.get(path);
    if (file?.blobUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(file.blobUrl);
    }
    webFiles.delete(path);
  },

  async getSize(path: string): Promise<number | null> {
    return webFiles.get(path)?.size ?? null;
  },
};
