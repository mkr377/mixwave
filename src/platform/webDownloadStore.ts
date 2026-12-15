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
    const res = await fetch(url, { signal: options.signal });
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
