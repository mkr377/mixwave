import * as FileSystem from 'expo-file-system';
import type {
  DownloadFileOptions,
  DownloadFileResult,
  LocalFileStore,
} from './LocalFileStore';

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
    const resumable = FileSystem.createDownloadResumable(
      url,
      destPath,
      { headers },
      (data) => {
        const total =
          data.totalBytesExpectedToWrite > 0 ? data.totalBytesExpectedToWrite : undefined;
        options.onProgress?.({
          receivedBytes: data.totalBytesWritten,
          totalBytes: total,
        });
      },
    );
    const result = await resumable.downloadAsync();
    if (!result) throw new Error('Download did not complete');
    if (typeof result.status === 'number' && (result.status < 200 || result.status >= 300)) {
      throw new Error(`Download failed with HTTP ${result.status}`);
    }
    const size = await this.getSize(destPath);
    return { bytes: size ?? undefined };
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
