import type {
  SyncLibraryDocument,
  SyncPlaylistRecord,
  SyncTrackRecord,
  UnifiedTrack,
} from '../models';

export interface MergeOptions {
  /** Optional clock used when updating document updatedAt. */
  now?: number;
}

export const MAX_SYNC_RECENT_TRACKS = 50;

function cloneTrack(record: SyncTrackRecord): SyncTrackRecord {
  return {
    ...record,
    artists: [...record.artists],
    primarySource: { ...record.primarySource },
    fallbackSources: record.fallbackSources.map((s) => ({ ...s })),
  };
}

function clonePlaylist(record: SyncPlaylistRecord): SyncPlaylistRecord {
  return { ...record, trackKeys: [...record.trackKeys] };
}

/**
 * Pick the winning version of two records using Last-Write-Wins.
 * On identical timestamps a tombstone (deletedAt) wins so deletions are not
 * accidentally resurrected.
 */
export function pickLww<T extends { updatedAt: number; deletedAt?: number }>(
  local: T | undefined,
  remote: T | undefined,
): T | undefined {
  if (!local) return remote ? { ...remote } : undefined;
  if (!remote) return { ...local };
  if (local.updatedAt > remote.updatedAt) return { ...local };
  if (remote.updatedAt > local.updatedAt) return { ...remote };
  // Tie-break: deletion wins; otherwise keep local (the device performing merge).
  if (local.deletedAt !== undefined && remote.deletedAt === undefined) return { ...local };
  if (remote.deletedAt !== undefined && local.deletedAt === undefined) return { ...remote };
  return { ...local };
}

/**
 * Item-level LWW + tombstone bidirectional merge for favorites and playlists.
 * Pure function; inputs are not mutated.
 */
export function mergeSyncDocuments(
  local: SyncLibraryDocument,
  remote: SyncLibraryDocument | null,
  options: MergeOptions = {},
): SyncLibraryDocument {
  const favoriteMap = new Map<string, SyncTrackRecord>();
  for (const record of local.favorites ?? []) {
    favoriteMap.set(record.canonicalKey, cloneTrack(record));
  }
  for (const record of remote?.favorites ?? []) {
    const existing = favoriteMap.get(record.canonicalKey);
    const winner = pickLww(existing, record);
    if (winner) favoriteMap.set(record.canonicalKey, cloneTrack(winner as SyncTrackRecord));
  }

  const playlistMap = new Map<string, SyncPlaylistRecord>();
  for (const playlist of local.playlists ?? []) {
    playlistMap.set(playlist.id, clonePlaylist(playlist));
  }
  for (const playlist of remote?.playlists ?? []) {
    const existing = playlistMap.get(playlist.id);
    const winner = pickLww(existing, playlist);
    if (winner) playlistMap.set(playlist.id, clonePlaylist(winner as SyncPlaylistRecord));
  }

  const recentMap = new Map<string, SyncTrackRecord>();
  for (const record of local.recentTracks ?? []) {
    recentMap.set(record.canonicalKey, cloneTrack(record));
  }
  for (const record of remote?.recentTracks ?? []) {
    const existing = recentMap.get(record.canonicalKey);
    const winner = pickLww(existing, record);
    if (winner) recentMap.set(record.canonicalKey, cloneTrack(winner as SyncTrackRecord));
  }

  const favorites = [...favoriteMap.values()].sort((a, b) =>
    a.canonicalKey.localeCompare(b.canonicalKey),
  );
  const playlists = [...playlistMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const recentTracks = [...recentMap.values()]
    .filter((r) => r.deletedAt === undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.canonicalKey.localeCompare(b.canonicalKey))
    .slice(0, MAX_SYNC_RECENT_TRACKS);

  const referencedPlaylistKeys = new Set<string>();
  for (const playlist of playlists) {
    if (playlist.deletedAt !== undefined) continue;
    for (const key of playlist.trackKeys) {
      referencedPlaylistKeys.add(key);
    }
  }
  const activeFavoriteKeys = new Set(
    favorites.filter((f) => f.deletedAt === undefined).map((f) => f.canonicalKey),
  );
  const playlistTrackMap = new Map<string, SyncTrackRecord>();
  for (const record of local.playlistTracks ?? []) {
    playlistTrackMap.set(record.canonicalKey, cloneTrack(record));
  }
  for (const record of remote?.playlistTracks ?? []) {
    const existing = playlistTrackMap.get(record.canonicalKey);
    const winner = pickLww(existing, record);
    if (winner) {
      playlistTrackMap.set(record.canonicalKey, cloneTrack(winner as SyncTrackRecord));
    }
  }
  const playlistTracks = [...playlistTrackMap.values()]
    .filter(
      (record) =>
        record.deletedAt === undefined &&
        referencedPlaylistKeys.has(record.canonicalKey) &&
        !activeFavoriteKeys.has(record.canonicalKey),
    )
    .sort((a, b) => a.canonicalKey.localeCompare(b.canonicalKey));

  const localFavCoverUpdatedAt = local.favoritesCoverUpdatedAt ?? 0;
  const remoteFavCoverUpdatedAt = remote?.favoritesCoverUpdatedAt ?? 0;
  let favoritesCoverUrl: string | undefined;
  let favoritesCoverUpdatedAt: number | undefined;
  if (localFavCoverUpdatedAt > 0 || remoteFavCoverUpdatedAt > 0) {
    if (remoteFavCoverUpdatedAt > localFavCoverUpdatedAt) {
      favoritesCoverUrl = remote?.favoritesCoverUrl;
      favoritesCoverUpdatedAt = remoteFavCoverUpdatedAt;
    } else {
      favoritesCoverUrl = local.favoritesCoverUrl;
      favoritesCoverUpdatedAt = localFavCoverUpdatedAt;
    }
  } else if (local.favoritesCoverUrl || remote?.favoritesCoverUrl) {
    favoritesCoverUrl = local.favoritesCoverUrl ?? remote?.favoritesCoverUrl;
  }

  const updatedAt = Math.max(
    local.updatedAt ?? 0,
    remote?.updatedAt ?? 0,
    options.now ?? 0,
    favoritesCoverUpdatedAt ?? 0,
    ...favorites.map((f) => f.updatedAt ?? 0),
    ...playlists.map((p) => p.updatedAt ?? 0),
    ...recentTracks.map((r) => r.updatedAt ?? 0),
    ...playlistTracks.map((t) => t.updatedAt ?? 0),
  );

  const mergedDoc: SyncLibraryDocument = {
    schemaVersion: 1,
    deviceId: local.deviceId || remote?.deviceId || 'unknown-device',
    updatedAt,
    favorites,
    playlists,
  };
  if (recentTracks.length > 0 || local.recentTracks !== undefined || remote?.recentTracks !== undefined) {
    mergedDoc.recentTracks = recentTracks;
  }
  if (playlistTracks.length > 0) {
    mergedDoc.playlistTracks = playlistTracks;
  }
  if (favoritesCoverUrl !== undefined) {
    mergedDoc.favoritesCoverUrl = favoritesCoverUrl;
  }
  if (favoritesCoverUpdatedAt !== undefined && favoritesCoverUpdatedAt > 0) {
    mergedDoc.favoritesCoverUpdatedAt = favoritesCoverUpdatedAt;
  }
  return mergedDoc;
}

/** Convert a live UnifiedTrack into a sync record (no audio, metadata only). */
export function toSyncTrackRecord(
  track: UnifiedTrack,
  options: { addedAt?: number; updatedAt?: number } = {},
): SyncTrackRecord {
  const now = options.updatedAt ?? Date.now();
  return {
    canonicalKey: track.canonicalKey,
    title: track.meta.title,
    artists: [...track.meta.artists],
    album: track.meta.album,
    durationMs: track.meta.durationMs,
    coverUrl: track.meta.coverUrl,
    primarySource: {
      providerId: track.primaryBinding.providerId,
      sourceTrackId: track.primaryBinding.sourceTrackId,
      subSource: track.primaryBinding.subSource,
      quality: track.primaryBinding.quality,
    },
    fallbackSources: track.bindings
      .filter(
        (b) =>
          !(
            b.providerId === track.primaryBinding.providerId &&
            b.sourceTrackId === track.primaryBinding.sourceTrackId &&
            b.subSource === track.primaryBinding.subSource
          ),
      )
      .map((b) => ({
        providerId: b.providerId,
        sourceTrackId: b.sourceTrackId,
        subSource: b.subSource,
        quality: b.quality,
      })),
    addedAt: options.addedAt ?? now,
    updatedAt: now,
  };
}

export function toSyncPlaylistRecord(
  playlist: {
    id: string;
    name: string;
    coverUrl?: string;
    trackKeys: string[];
    createdAt: number;
    updatedAt: number;
    deletedAt?: number;
  },
): SyncPlaylistRecord {
  return {
    id: playlist.id,
    name: playlist.name,
    ...(playlist.coverUrl ? { coverUrl: playlist.coverUrl } : {}),
    trackKeys: [...playlist.trackKeys],
    createdAt: playlist.createdAt,
    updatedAt: playlist.updatedAt,
    deletedAt: playlist.deletedAt,
  };
}
