import * as FileSystem from 'expo-file-system';
import type {
  DownloadFileOptions,
  DownloadFileResult,
  LocalFileStore,
} from './LocalFileStore';

const PROGRESS_THROTTLE_MS = 250;
const PROGRESS_MIN_DELTA = 0.03;
const DOWNLOAD_STALL_TIMEOUT_MS = 18_000;

function asDirectory(path: string): string {
  return path.endsWith('/') ? path : `${path}/`;
}

function buildNativeDownloadHeaders(
  url: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    'Accept-Encoding': 'identity',
  };
  try {
    const host = new URL(url).hostname.toLowerCase();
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
    // Ignore invalid URL.
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return headers;
}

/**
 * expo-file-system backed LocalFileStore used on Android/iOS. Kept out of the
 * core barrel so Node-based unit tests never import native modules.
 */
export class ExpoFileStore implements LocalFileStore {
  async ensureDir(path: string): Promise<void> {
    await FileSystem.makeDirectoryAsync(asDirectory(path), { intermediates: true });
  }

  async exists(path: string): Promise<boolean> {
    try {
      const info = await FileSystem.getInfoAsync(path);
      return info.exists;
    } catch {
      return false;
    }
  }

  async download(
    url: string,
    destPath: string,
    options: DownloadFileOptions = {},
  ): Promise<DownloadFileResult> {
    if (options.signal?.aborted) throw new Error('Download aborted');
    const headers = buildNativeDownloadHeaders(url, options.headers);

    // Lightweight path for small assets (e.g. cover art) without progress tracking.
    if (!options.onProgress) {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      const result = await Promise.race([
        FileSystem.downloadAsync(url, destPath, { headers }),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error('Download timed out')),
            DOWNLOAD_STALL_TIMEOUT_MS,
          );
        }),
      ]).finally(() => {
        if (timeoutId) clearTimeout(timeoutId);
      });
      if (typeof result.status === 'number' && (result.status < 200 || result.status >= 300)) {
        throw new Error(`Download failed with HTTP ${result.status}`);
      }
      const size = await this.getSize(destPath);
      return { bytes: size ?? undefined };
    }

    let lastEmitAt = 0;
    let lastEmitRatio = -1;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    let rejectStall: ((err: Error) => void) | null = null;

    const clearStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    const resumable = FileSystem.createDownloadResumable(
      url,
      destPath,
      { headers },
      (data) => {
        if (settled) return;
        resetStallTimer();
        const total =
          data.totalBytesExpectedToWrite > 0 ? data.totalBytesExpectedToWrite : undefined;
        const now = Date.now();
        const ratio = total ? data.totalBytesWritten / total : -1;
        const isComplete = total !== undefined && data.totalBytesWritten >= total;
        const timeElapsed = now - lastEmitAt >= PROGRESS_THROTTLE_MS;
        const ratioAdvanced =
          ratio >= 0 && (lastEmitRatio < 0 || ratio - lastEmitRatio >= PROGRESS_MIN_DELTA);
        if (!isComplete && !timeElapsed && !ratioAdvanced) {
          return;
        }
        lastEmitAt = now;
        if (ratio >= 0) lastEmitRatio = ratio;
        options.onProgress?.({
          receivedBytes: data.totalBytesWritten,
          totalBytes: total,
        });
      },
    );

    const resetStallTimer = () => {
      clearStallTimer();
      stallTimer = setTimeout(() => {
        if (settled) return;
        void resumable.cancelAsync().catch(() => undefined);
        rejectStall?.(new Error('Download stalled'));
      }, DOWNLOAD_STALL_TIMEOUT_MS);
    };

    const onAbort = () => {
      if (settled) return;
      clearStallTimer();
      void resumable.cancelAsync().catch(() => undefined);
      rejectStall?.(new Error('Download aborted'));
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });
    resetStallTimer();

    try {
      const result = await Promise.race([
        resumable.downloadAsync(),
        new Promise<never>((_, reject) => {
          rejectStall = reject;
        }),
      ]);
      settled = true;
      clearStallTimer();
      if (!result) throw new Error('Download did not complete');
      if (typeof result.status === 'number' && (result.status < 200 || result.status >= 300)) {
        throw new Error(`Download failed with HTTP ${result.status}`);
      }
      const size = await this.getSize(destPath);
      return { bytes: size ?? undefined };
    } finally {
      settled = true;
      clearStallTimer();
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  async writeText(path: string, content: string): Promise<void> {
    await FileSystem.writeAsStringAsync(path, content);
  }

  async readText(path: string): Promise<string | null> {
    if (!(await this.exists(path))) return null;
    return FileSystem.readAsStringAsync(path);
  }

  async delete(path: string): Promise<void> {
    await FileSystem.deleteAsync(path, { idempotent: true });
  }

  async getSize(path: string): Promise<number | null> {
    try {
      const info = await FileSystem.getInfoAsync(path);
      if (!info.exists) return null;
      const size = (info as { size?: number }).size;
      return typeof size === 'number' ? size : null;
    } catch {
      return null;
    }
  }
}
