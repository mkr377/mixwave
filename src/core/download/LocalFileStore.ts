export interface DownloadProgressEvent {
  receivedBytes: number;
  totalBytes?: number;
}

export interface DownloadFileOptions {
  onProgress?: (event: DownloadProgressEvent) => void;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export interface DownloadFileResult {
  bytes?: number;
}

/**
 * Minimal filesystem abstraction so DownloadManager can be unit-tested with
 * an in-memory implementation and run on-device with expo-file-system.
 */
export interface LocalFileStore {
  ensureDir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  download(url: string, destPath: string, options?: DownloadFileOptions): Promise<DownloadFileResult>;
  writeText(path: string, content: string): Promise<void>;
  readText?(path: string): Promise<string | null>;
  delete(path: string): Promise<void>;
  getSize(path: string): Promise<number | null>;
}

function utf8ByteLength(input: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input).length;
  }
  return input.length;
}

export interface MemoryFileStoreOptions {
  downloadImpl?: (
    url: string,
    destPath: string,
    options?: DownloadFileOptions,
  ) => Promise<DownloadFileResult>;
}

/** In-memory LocalFileStore used by tests and lightweight previews. */
export class MemoryFileStore implements LocalFileStore {
  private readonly files = new Map<string, { content: string; size: number }>();
  private readonly remoteFiles = new Map<string, string>();
  private readonly dirs = new Set<string>();
  readonly downloadCalls: Array<{ url: string; destPath: string }> = [];
  failUrls = new Set<string>();
  private readonly downloadImpl?: MemoryFileStoreOptions['downloadImpl'];

  constructor(options: MemoryFileStoreOptions = {}) {
    this.downloadImpl = options.downloadImpl;
  }

  /** Register a remote URL whose content can be downloaded. */
  setRemote(url: string, content: string): void {
    this.remoteFiles.set(url, content);
  }

  /** Register an existing local file (e.g. to simulate a prior download). */
  registerFile(path: string, content: string): void {
    this.files.set(path, { content, size: utf8ByteLength(content) });
  }

  getFileContent(path: string): string | undefined {
    return this.files.get(path)?.content;
  }

  listFiles(): string[] {
    return [...this.files.keys()];
  }

  async ensureDir(path: string): Promise<void> {
    this.dirs.add(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async download(
    url: string,
    destPath: string,
    options: DownloadFileOptions = {},
  ): Promise<DownloadFileResult> {
    this.downloadCalls.push({ url, destPath });
    if (options.signal?.aborted) {
      throw new Error('Download aborted');
    }
    if (this.downloadImpl) {
      const result = await this.downloadImpl(url, destPath, options);
      if (result.bytes !== undefined) {
        this.files.set(destPath, {
          content: `bytes:${result.bytes}`,
          size: result.bytes,
        });
      }
      return result;
    }
    if (this.failUrls.has(url)) {
      throw new Error(`Download failed for ${url}`);
    }
    const content = this.remoteFiles.get(url);
    if (content === undefined) {
      throw new Error(`Remote file not found: ${url}`);
    }
    const size = utf8ByteLength(content);
    options.onProgress?.({ receivedBytes: Math.floor(size / 2), totalBytes: size });
    options.onProgress?.({ receivedBytes: size, totalBytes: size });
    if (options.signal?.aborted) {
      throw new Error('Download aborted');
    }
    this.files.set(destPath, { content, size });
    return { bytes: size };
  }

  async writeText(path: string, content: string): Promise<void> {
    this.files.set(path, { content, size: utf8ByteLength(content) });
  }

  async readText(path: string): Promise<string | null> {
    return this.files.get(path)?.content ?? null;
  }

  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }

  async getSize(path: string): Promise<number | null> {
    return this.files.get(path)?.size ?? null;
  }
}
