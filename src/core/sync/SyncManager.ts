import type { SyncLibraryDocument } from '../models';
import { WebDavClient, WebDavError } from './WebDavClient';
import { mergeSyncDocuments } from './LibraryMerger';

export const DEFAULT_REMOTE_PATH = '/MixWave/library.v1.json';

export interface SyncManagerOptions {
  client: WebDavClient;
  deviceId: string;
  remotePath?: string;
  now?: () => number;
  maxConflictRetries?: number;
}

export interface SyncResult {
  document: SyncLibraryDocument;
  uploaded: boolean;
  changed: boolean;
  remoteExisted: boolean;
  etag?: string;
  conflicts: number;
}

export class SyncManager {
  private readonly client: WebDavClient;
  private readonly deviceId: string;
  readonly remotePath: string;
  private readonly now: () => number;
  private readonly maxConflictRetries: number;

  constructor(options: SyncManagerOptions) {
    this.client = options.client;
    this.deviceId = options.deviceId;
    this.remotePath = options.remotePath ?? DEFAULT_REMOTE_PATH;
    this.now = options.now ?? (() => Date.now());
    this.maxConflictRetries = options.maxConflictRetries ?? 2;
  }

  async testConnection(): Promise<boolean> {
    return this.client.testConnection();
  }

  private parseRemote(content: string): SyncLibraryDocument {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new WebDavError('Remote library document is not valid JSON');
    }
    const doc = parsed as Partial<SyncLibraryDocument>;
    if (
      !doc ||
      doc.schemaVersion !== 1 ||
      !Array.isArray(doc.favorites) ||
      !Array.isArray(doc.playlists)
    ) {
      throw new WebDavError('Unsupported remote library schema');
    }
    return doc as SyncLibraryDocument;
  }

  private canonicalizeTrack(f: SyncLibraryDocument['favorites'][number]) {
    return {
      canonicalKey: f.canonicalKey,
      title: f.title,
      artists: f.artists,
      album: f.album ?? null,
      durationMs: f.durationMs,
      coverUrl: f.coverUrl ?? null,
      primarySource: f.primarySource,
      fallbackSources: f.fallbackSources,
      addedAt: f.addedAt,
      updatedAt: f.updatedAt,
      deletedAt: f.deletedAt ?? null,
    };
  }

  private canonicalize(doc: SyncLibraryDocument): string {
    return JSON.stringify({
      schemaVersion: doc.schemaVersion,
      deviceId: doc.deviceId,
      updatedAt: doc.updatedAt,
      favorites: [...doc.favorites]
        .sort((a, b) => a.canonicalKey.localeCompare(b.canonicalKey))
        .map((f) => this.canonicalizeTrack(f)),
      playlists: [...doc.playlists]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((p) => ({
          id: p.id,
          name: p.name,
          coverUrl: p.coverUrl ?? null,
          trackKeys: p.trackKeys,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          deletedAt: p.deletedAt ?? null,
        })),
      recentTracks: [...(doc.recentTracks ?? [])]
        .sort((a, b) => b.updatedAt - a.updatedAt || a.canonicalKey.localeCompare(b.canonicalKey))
        .map((r) => this.canonicalizeTrack(r)),
      playlistTracks: [...(doc.playlistTracks ?? [])]
        .sort((a, b) => a.canonicalKey.localeCompare(b.canonicalKey))
        .map((t) => this.canonicalizeTrack(t)),
      favoritesCoverUrl: doc.favoritesCoverUrl ?? null,
      favoritesCoverUpdatedAt: doc.favoritesCoverUpdatedAt ?? 0,
    });
  }

  /**
   * Pull remote metadata, merge with local via LWW + tombstones, then push if
   * the merged document differs from remote. Never uploads audio binaries.
   */
  async sync(local: SyncLibraryDocument): Promise<SyncResult> {
    await this.client.ensureParentDirectory(this.remotePath);

    let conflicts = 0;
    let remote = await this.client.getFile(this.remotePath);
    const remoteExisted = remote !== null;

    for (let attempt = 0; attempt <= this.maxConflictRetries; attempt += 1) {
      const remoteDoc = remote ? this.parseRemote(remote.content) : null;
      const merged = mergeSyncDocuments(local, remoteDoc, { now: this.now() });

      if (remoteDoc && this.canonicalize(merged) === this.canonicalize(remoteDoc)) {
        return {
          document: merged,
          uploaded: false,
          changed: false,
          remoteExisted,
          etag: remote?.etag,
          conflicts,
        };
      }

      const putResult = await this.client.putFile(this.remotePath, JSON.stringify(merged, null, 2), {
        ifMatch: remote?.etag,
        ifNoneMatch: remote === null ? '*' : undefined,
        contentType: 'application/json; charset=utf-8',
      });

      if (putResult.ok) {
        return {
          document: merged,
          uploaded: true,
          changed: true,
          remoteExisted,
          etag: putResult.etag,
          conflicts,
        };
      }

      if (putResult.conflict) {
        conflicts += 1;
        remote = await this.client.getFile(this.remotePath);
        continue;
      }
    }

    throw new WebDavError('Sync failed due to repeated ETag conflicts');
  }
}
