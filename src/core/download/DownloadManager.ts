import type { DownloadRecord, QualityLevel, SourceBinding, UnifiedTrack } from '../models';
import type { LocalFileStore } from './LocalFileStore';

export type QualityPreference = QualityLevel;

export interface ResolvedDownloadSource {
  playUrl: string;
  quality?: QualityLevel;
  coverUrl?: string;
  lrcText?: string;
  lrcUrl?: string;
  headers?: Record<string, string>;
}

export interface DownloadManagerOptions {
  fileStore: LocalFileStore;
  rootDir?: string;
  qualityPreference?: QualityPreference;
  concurrency?: number;
  maxRetries?: number;
  now?: () => number;
  /** Resolve a playable URL for a specific quality (supports downgrade). */
  resolveUrl?: (
    binding: SourceBinding,
    quality: QualityLevel,
    track: UnifiedTrack,
  ) => Promise<ResolvedDownloadSource | null> | ResolvedDownloadSource | null;
  /** Fetch LRC text to persist alongside the audio file. */
  lrcLoader?: (track: UnifiedTrack) => Promise<string | null> | string | null;
  idGenerator?: () => string;
  onChange?: (records: DownloadRecord[]) => void;
}

export interface EnqueueOptions {
  preferredQuality?: QualityPreference;
}

export function qualityFallbackChain(preference: QualityLevel): QualityLevel[] {
  switch (preference) {
    case 'flac':
      return ['flac', '320k', '128k'];
    case '320k':
      return ['320k', '128k'];
    case '128k':
      return ['128k'];
    default:
      return ['320k', '128k'];
  }
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function safeBaseName(canonicalKey: string): string {
  const slug = canonicalKey
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return `${slug || 'track'}_${fnv1a(canonicalKey)}`;
}

function extensionFor(url: string, quality: QualityLevel): string {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const match = /\.(mp3|flac|m4a|aac|ogg|wav)$/.exec(pathname);
    if (match) return match[1];
  } catch {
    const match = /\.(mp3|flac|m4a|aac|ogg|wav)(?:\?|$)/i.exec(url.toLowerCase());
    if (match) return match[1];
  }
  return quality === 'flac' ? 'flac' : 'mp3';
}

const INDEX_FILENAME = 'downloads-index.json';
const MANAGED_SUBDIRS = ['/audio/', '/covers/', '/lyrics/'] as const;

interface PersistedDownloadIndex {
  version: 1;
  records: DownloadRecord[];
}

function rebaseManagedPath(uri: string | undefined, rootDir: string): string | undefined {
  if (!uri) return undefined;
  const normalizedRoot = rootDir.replace(/\/+$/, '');
  if (uri.startsWith(`${normalizedRoot}/`)) return uri;
  for (const marker of MANAGED_SUBDIRS) {
    const idx = uri.lastIndexOf(marker);
    if (idx >= 0) {
      return `${normalizedRoot}${uri.slice(idx)}`;
    }
  }
  return uri;
}

interface QueueTask {
  canonicalKey: string;
  track: UnifiedTrack;
  resolve: (record: DownloadRecord) => void;
}

/**
 * Manages the offline download queue: quality preference with automatic
 * downgrade, concurrency, progress events, retries, local URI lookup and
 * cache cleanup.
 */
export class DownloadManager {
  private readonly fileStore: LocalFileStore;
  private readonly rootDir: string;
  private qualityPreference: QualityPreference;
  private readonly concurrency: number;
  private readonly maxRetries: number;
  private readonly now: () => number;
  private readonly resolveUrl?: DownloadManagerOptions['resolveUrl'];
  private readonly lrcLoader?: DownloadManagerOptions['lrcLoader'];
  private readonly idGenerator: () => string;
  private readonly onChange?: (records: DownloadRecord[]) => void;

  private readonly records = new Map<string, DownloadRecord>();
  private readonly tracks = new Map<string, UnifiedTrack>();
  private readonly queue: QueueTask[] = [];
  private readonly listeners = new Set<(records: DownloadRecord[]) => void>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly idleWaiters: Array<() => void> = [];
  private active = 0;
  private sequence = 0;
  private hydrated = false;
  private hydratePromise: Promise<DownloadRecord[]> | null = null;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(options: DownloadManagerOptions) {
    this.fileStore = options.fileStore;
    this.rootDir = (options.rootDir ?? '/mixwave').replace(/\/+$/, '');
    this.qualityPreference = options.qualityPreference ?? '320k';
    this.concurrency = Math.max(1, options.concurrency ?? 2);
    this.maxRetries = Math.max(1, options.maxRetries ?? 2);
    this.now = options.now ?? (() => Date.now());
    this.resolveUrl = options.resolveUrl;
    this.lrcLoader = options.lrcLoader;
    this.idGenerator =
      options.idGenerator ?? (() => `dl_${this.now()}_${(this.sequence += 1)}`);
    this.onChange = options.onChange;
  }

  setQualityPreference(preference: QualityPreference): void {
    this.qualityPreference = preference;
  }

  getQualityPreference(): QualityPreference {
    return this.qualityPreference;
  }

  subscribe(listener: (records: DownloadRecord[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private indexPath(): string {
    return `${this.rootDir}/${INDEX_FILENAME}`;
  }

  private persistCompletedRecords(): Promise<void> {
    const completed = [...this.records.values()]
      .filter((r) => r.status === 'completed' && Boolean(r.localUri))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((r) => this.snapshot(r));
    const payload: PersistedDownloadIndex = {
      version: 1,
      records: completed,
    };
    const serialized = JSON.stringify(payload);
    const task = this.persistChain
      .catch(() => undefined)
      .then(async () => {
        await this.fileStore.ensureDir(this.rootDir);
        await this.fileStore.writeText(this.indexPath(), serialized);
      })
      .catch(() => {
        // Non-fatal: keep in-memory state intact if storage is temporarily unavailable.
      });
    this.persistChain = task;
    return task;
  }

  flushPersistence(): Promise<void> {
    return this.persistChain;
  }

  /**
   * Restores completed downloads persisted in `<rootDir>/downloads-index.json`,
   * rebasing sandbox paths (e.g. after iOS/LiveContainer container UUID changes)
   * and pruning entries whose backing audio file no longer exists on disk.
   */
  async hydrate(): Promise<DownloadRecord[]> {
    if (this.hydrated) return this.listDownloads();
    if (this.hydratePromise) return this.hydratePromise;

    this.hydratePromise = (async () => {
      let restoredAny = false;
      let dirty = false;
      try {
        const raw = this.fileStore.readText
          ? await this.fileStore.readText(this.indexPath())
          : null;
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PersistedDownloadIndex> | DownloadRecord[];
          const rawList = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.records)
              ? parsed.records
              : [];

          for (const item of rawList) {
            if (
              !item ||
              typeof item !== 'object' ||
              typeof item.canonicalKey !== 'string' ||
              !item.canonicalKey ||
              item.status !== 'completed' ||
              typeof item.localUri !== 'string' ||
              !item.localUri
            ) {
              dirty = true;
              continue;
            }
            if (this.records.has(item.canonicalKey)) continue;

            const rebasedLocalUri = rebaseManagedPath(item.localUri, this.rootDir);
            if (!rebasedLocalUri) {
              dirty = true;
              continue;
            }
            const audioExists = await this.fileStore.exists(rebasedLocalUri).catch(() => false);
            if (!audioExists) {
              dirty = true;
              continue;
            }
            if (rebasedLocalUri !== item.localUri) dirty = true;

            let rebasedCoverUri = rebaseManagedPath(item.coverUri, this.rootDir);
            if (rebasedCoverUri) {
              const coverExists = await this.fileStore.exists(rebasedCoverUri).catch(() => false);
              if (!coverExists) {
                rebasedCoverUri = undefined;
                dirty = true;
              } else if (rebasedCoverUri !== item.coverUri) {
                dirty = true;
              }
            }

            let rebasedLrcUri = rebaseManagedPath(item.lrcUri, this.rootDir);
            if (rebasedLrcUri) {
              const lrcExists = await this.fileStore.exists(rebasedLrcUri).catch(() => false);
              if (!lrcExists) {
                rebasedLrcUri = undefined;
                dirty = true;
              } else if (rebasedLrcUri !== item.lrcUri) {
                dirty = true;
              }
            }

            const restored: DownloadRecord = {
              ...item,
              artists: Array.isArray(item.artists) ? [...item.artists] : [],
              status: 'completed',
              progress: 1,
              localUri: rebasedLocalUri,
              coverUri: rebasedCoverUri,
              lrcUri: rebasedLrcUri,
              error: undefined,
            };
            this.records.set(restored.canonicalKey, restored);
            restoredAny = true;
          }
        }
      } catch {
        // Ignore malformed or missing index file on startup.
      } finally {
        this.hydrated = true;
        this.hydratePromise = null;
      }

      if (restoredAny) {
        this.emit();
      }
      if (dirty) {
        await this.persistCompletedRecords();
      }
      return this.listDownloads();
    })();

    return this.hydratePromise;
  }

  private emit(): void {
    const snapshot = this.listDownloads();
    for (const listener of this.listeners) listener(snapshot);
    this.onChange?.(snapshot);
  }

  private snapshot(record: DownloadRecord): DownloadRecord {
    return { ...record, artists: [...record.artists] };
  }

  listDownloads(): DownloadRecord[] {
    return [...this.records.values()]
      .map((r) => this.snapshot(r))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  getRecord(canonicalKey: string): DownloadRecord | undefined {
    const record = this.records.get(canonicalKey);
    return record ? this.snapshot(record) : undefined;
  }

  private updateRecord(
    canonicalKey: string,
    patch: Partial<DownloadRecord>,
  ): DownloadRecord | undefined {
    const current = this.records.get(canonicalKey);
    if (!current) return undefined;
    const updated: DownloadRecord = {
      ...current,
      ...patch,
      updatedAt: this.now(),
    };
    this.records.set(canonicalKey, updated);
    this.emit();
    return updated;
  }

  enqueue(track: UnifiedTrack, options: EnqueueOptions = {}): DownloadRecord {
    const key = track.canonicalKey;
    this.tracks.set(key, track);
    const existing = this.records.get(key);
    if (
      existing &&
      (existing.status === 'queued' ||
        existing.status === 'downloading' ||
        existing.status === 'completed')
    ) {
      return this.snapshot(existing);
    }
    const preferred = options.preferredQuality ?? this.qualityPreference;
    const now = this.now();
    const record: DownloadRecord = {
      id: existing?.id ?? this.idGenerator(),
      canonicalKey: key,
      title: track.meta.title,
      artists: [...track.meta.artists],
      album: track.meta.album,
      durationMs: track.meta.durationMs,
      providerId: track.primaryBinding.providerId,
      sourceTrackId: track.primaryBinding.sourceTrackId,
      requestedQuality: preferred,
      quality: preferred,
      status: 'queued',
      progress: 0,
      coverUrl: track.meta.coverUrl,
      attempts: 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.records.set(key, record);
    this.emit();
    this.queue.push({ canonicalKey: key, track, resolve: () => undefined });
    this.pump();
    return this.snapshot(record);
  }

  /** Enqueue and wait until the download finishes (success or failure). */
  async download(track: UnifiedTrack, options: EnqueueOptions = {}): Promise<DownloadRecord> {
    const key = track.canonicalKey;
    const existing = this.records.get(key);
    if (existing && existing.status === 'completed') return this.snapshot(existing);
    if (!existing || existing.status === 'failed' || existing.status === 'cancelled') {
      this.enqueue(track, options);
    }
    await this.waitForIdle();
    return this.getRecord(key) ?? this.enqueue(track, options);
  }

  waitForIdle(): Promise<void> {
    if (this.active === 0 && this.queue.length === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private resolveWaitersIfIdle(): void {
    if (this.active === 0 && this.queue.length === 0) {
      const waiters = this.idleWaiters.splice(0, this.idleWaiters.length);
      for (const resolve of waiters) resolve();
    }
  }

  private pump(): void {
    while (this.active < this.concurrency && this.queue.length > 0) {
      const task = this.queue.shift()!;
      const record = this.records.get(task.canonicalKey);
      if (!record || record.status === 'cancelled') {
        if (record) task.resolve(this.snapshot(record));
        continue;
      }
      this.active += 1;
      void this.processTask(task)
        .then((finalRecord) => task.resolve(finalRecord))
        .finally(() => {
          this.active -= 1;
          this.resolveWaitersIfIdle();
          if (this.queue.length > 0) this.pump();
        });
    }
    this.resolveWaitersIfIdle();
  }

  private defaultResolve(
    binding: SourceBinding,
    quality: QualityLevel,
  ): ResolvedDownloadSource | null {
    if (!binding.playUrl) return null;
    if (binding.quality !== 'unknown') {
      if (binding.quality === quality) {
        return { playUrl: binding.playUrl, quality: binding.quality };
      }
      return null;
    }
    return { playUrl: binding.playUrl, quality };
  }

  private async resolveSource(
    track: UnifiedTrack,
    binding: SourceBinding,
    quality: QualityLevel,
  ): Promise<ResolvedDownloadSource | null> {
    if (this.resolveUrl) {
      try {
        const resolved = await this.resolveUrl(binding, quality, track);
        if (resolved && resolved.playUrl) {
          return { ...resolved, quality: resolved.quality ?? quality };
        }
        return null;
      } catch {
        return null;
      }
    }
    return this.defaultResolve(binding, quality);
  }

  private async processTask(task: QueueTask): Promise<DownloadRecord> {
    const key = task.canonicalKey;
    const track = task.track;
    const record = this.records.get(key);
    if (!record) throw new Error('Missing download record');

    if (record.status === 'cancelled') return this.snapshot(record);

    const controller = new AbortController();
    this.abortControllers.set(key, controller);
    this.updateRecord(key, { status: 'downloading', progress: 0, error: undefined });

    const baseName = safeBaseName(key);
    const audioDir = `${this.rootDir}/audio`;
    const chain = qualityFallbackChain(record.requestedQuality);
    let lastError = 'No available quality';

    try {
      await this.fileStore.ensureDir(audioDir);
      for (const quality of chain) {
        if (controller.signal.aborted) break;
        const source = await this.resolveSource(track, track.primaryBinding, quality);
        if (!source) {
          if (lastError === 'No available quality') {
            lastError = `Quality ${quality} unavailable`;
          }
          continue;
        }
        const ext = extensionFor(source.playUrl, quality);
        const destPath = `${audioDir}/${baseName}.${ext}`;
        this.updateRecord(key, { attempts: 0 });
        for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
          if (controller.signal.aborted) break;
          const attempts = (this.records.get(key)?.attempts ?? 0) + 1;
          this.updateRecord(key, { attempts, progress: 0, downloadedBytes: 0 });
          try {
            const result = await this.fileStore.download(source.playUrl, destPath, {
              signal: controller.signal,
              headers: source.headers,
              onProgress: (event) => {
                if (controller.signal.aborted) return;
                const current = this.records.get(key);
                if (!current || current.status !== 'downloading') return;
                const total = event.totalBytes && event.totalBytes > 0 ? event.totalBytes : undefined;
                const progress =
                  total !== undefined
                    ? Math.max(0, Math.min(1, event.receivedBytes / total))
                    : current.progress;
                this.updateRecord(key, {
                  progress,
                  downloadedBytes: event.receivedBytes,
                  totalBytes: total ?? current.totalBytes,
                });
              },
            });
            const size = result.bytes ?? (await this.fileStore.getSize(destPath)) ?? undefined;
            if (controller.signal.aborted) {
              await this.fileStore.delete(destPath).catch(() => undefined);
              break;
            }
            const actualQuality = source.quality ?? quality;
            const updated = this.updateRecord(key, {
              status: 'completed',
              quality: actualQuality,
              progress: 1,
              localUri: destPath,
              downloadedBytes: size,
              totalBytes: size ?? this.records.get(key)?.totalBytes,
              error: undefined,
            });
            await this.persistCompletedRecords();

            // Persist optional LRC and cover assets in parallel with a short timeout
            // so slow lyric/cover hosts never hold up the download queue slot.
            await Promise.race([
              this.saveSidecars(key, track, source, baseName, controller.signal),
              new Promise<void>((resolve) => setTimeout(resolve, 4000)),
            ]);
            await this.persistCompletedRecords();

            const latest = this.records.get(key) ?? updated;
            return latest ? this.snapshot(latest) : this.snapshot(this.records.get(key)!);
          } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
            if (controller.signal.aborted) break;
          }
        }
        if (controller.signal.aborted) break;
      }

      if (controller.signal.aborted) {
        const cancelled = this.updateRecord(key, {
          status: 'cancelled',
          error: undefined,
        });
        return this.snapshot(cancelled ?? this.records.get(key)!);
      }
      const failed = this.updateRecord(key, {
        status: 'failed',
        error: lastError,
      });
      return this.snapshot(failed ?? this.records.get(key)!);
    } finally {
      this.abortControllers.delete(key);
    }
  }

  private async saveSidecars(
    key: string,
    track: UnifiedTrack,
    source: ResolvedDownloadSource,
    baseName: string,
    signal: AbortSignal,
  ): Promise<void> {
    const saveLrc = async (): Promise<void> => {
      try {
        let lrcText = source.lrcText ?? null;
        if (!lrcText && this.lrcLoader) {
          lrcText = await this.lrcLoader(track);
        }
        if (lrcText) {
          const lrcDir = `${this.rootDir}/lyrics`;
          await this.fileStore.ensureDir(lrcDir);
          const lrcPath = `${lrcDir}/${baseName}.lrc`;
          await this.fileStore.writeText(lrcPath, lrcText);
          this.updateRecord(key, { lrcUri: lrcPath });
          void this.persistCompletedRecords();
        }
      } catch {
        // Non-fatal.
      }
    };

    const saveCover = async (): Promise<void> => {
      try {
        const coverUrl = source.coverUrl ?? track.meta.coverUrl;
        if (coverUrl) {
          this.updateRecord(key, { coverUrl });
          const coverDir = `${this.rootDir}/covers`;
          await this.fileStore.ensureDir(coverDir);
          const coverPath = `${coverDir}/${baseName}.jpg`;
          await this.fileStore.download(coverUrl, coverPath, { signal });
          this.updateRecord(key, { coverUri: coverPath });
          void this.persistCompletedRecords();
        }
      } catch {
        // Non-fatal.
      }
    };

    await Promise.allSettled([saveLrc(), saveCover()]);
  }

  async getPlayableLocalUri(canonicalKey: string): Promise<string | null> {
    if (!this.hydrated) {
      await this.hydrate();
    }
    const record = this.records.get(canonicalKey);
    if (!record || record.status !== 'completed' || !record.localUri) return null;
    const exists = await this.fileStore.exists(record.localUri);
    return exists ? record.localUri : null;
  }

  async getLocalLyrics(canonicalKey: string): Promise<string | null> {
    if (!this.hydrated) {
      await this.hydrate();
    }
    const record = this.records.get(canonicalKey);
    if (!record || record.status !== 'completed' || !record.lrcUri) return null;
    try {
      return this.fileStore.readText
        ? await this.fileStore.readText(record.lrcUri)
        : null;
    } catch {
      return null;
    }
  }

  async deleteDownload(canonicalKey: string): Promise<boolean> {
    if (!this.hydrated) {
      await this.hydrate();
    }
    const record = this.records.get(canonicalKey);
    if (!record) return false;
    if (record.status === 'downloading') {
      this.abortControllers.get(canonicalKey)?.abort();
    }
    for (const path of [record.localUri, record.coverUri, record.lrcUri]) {
      if (path) await this.fileStore.delete(path).catch(() => undefined);
    }
    this.records.delete(canonicalKey);
    this.tracks.delete(canonicalKey);
    this.emit();
    await this.persistCompletedRecords();
    return true;
  }

  async clearCompleted(): Promise<number> {
    if (!this.hydrated) {
      await this.hydrate();
    }
    const completed = [...this.records.values()].filter((r) => r.status === 'completed');
    if (completed.length === 0) return 0;
    for (const record of completed) {
      for (const path of [record.localUri, record.coverUri, record.lrcUri]) {
        if (path) await this.fileStore.delete(path).catch(() => undefined);
      }
      this.records.delete(record.canonicalKey);
      this.tracks.delete(record.canonicalKey);
    }
    this.emit();
    await this.persistCompletedRecords();
    return completed.length;
  }

  async retry(canonicalKey: string): Promise<DownloadRecord | null> {
    const record = this.records.get(canonicalKey);
    const track = this.tracks.get(canonicalKey);
    if (!record || !track) return null;
    if (record.status === 'downloading' || record.status === 'queued') return this.snapshot(record);
    this.records.delete(canonicalKey);
    this.enqueue(track, { preferredQuality: record.requestedQuality });
    await this.waitForIdle();
    return this.getRecord(canonicalKey) ?? null;
  }

  cancel(canonicalKey: string): void {
    const record = this.records.get(canonicalKey);
    if (!record) return;
    if (record.status === 'queued') {
      this.updateRecord(canonicalKey, { status: 'cancelled' });
      return;
    }
    if (record.status === 'downloading') {
      this.abortControllers.get(canonicalKey)?.abort();
    }
  }

  async getStorageUsage(): Promise<number> {
    if (!this.hydrated) {
      await this.hydrate();
    }
    let total = 0;
    for (const record of this.records.values()) {
      if (record.status !== 'completed') continue;
      for (const path of [record.localUri, record.coverUri, record.lrcUri]) {
        if (!path) continue;
        const size = await this.fileStore.getSize(path).catch(() => null);
        if (size) total += size;
      }
    }
    return total;
  }
}
