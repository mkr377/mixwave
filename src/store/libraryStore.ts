import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { appStateStorage } from './storage';
import type {
  SourceBinding,
  SyncLibraryDocument,
  SyncPlaylistRecord,
  SyncTrackRecord,
  UnifiedTrack,
} from '../core/models';
import {
  toSyncPlaylistRecord,
  toSyncTrackRecord,
} from '../core/sync/LibraryMerger';
import { isUnreliableCoverUrl } from '../utils/coverUrlCheck';

export interface Playlist {
  id: string;
  name: string;
  coverUrl?: string;
  tracks: UnifiedTrack[];
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface LibraryState {
  favorites: UnifiedTrack[];
  favoritesCoverUrl?: string;
  favoritesCoverUpdatedAt: number;
  favoriteAddedAt: Record<string, number>;
  favoriteUpdatedAt: Record<string, number>;
  favoriteTombstones: SyncTrackRecord[];
  playlists: Playlist[];
  playlistTombstones: SyncPlaylistRecord[];
  recentTracks: UnifiedTrack[];
  recentPlayedAt: Record<string, number>;
  pendingSyncKeys: string[];

  isFavorite: (canonicalKey: string) => boolean;
  toggleFavorite: (track: UnifiedTrack) => void;
  addFavorite: (track: UnifiedTrack) => void;
  addFavorites: (tracks: UnifiedTrack[]) => number;
  setFavoritesCover: (coverUrl?: string) => void;
  removeFavorite: (canonicalKey: string) => void;
  reorderFavorite: (fromIndex: number, toIndex: number) => void;
  recordRecent: (track: UnifiedTrack, playedAt?: number) => void;
  createPlaylist: (name: string) => Playlist;
  importPlaylist: (name: string, tracks: UnifiedTrack[]) => Playlist;
  renamePlaylist: (id: string, name: string) => void;
  setPlaylistCover: (id: string, coverUrl?: string) => void;
  deletePlaylist: (id: string) => void;
  addTrackToPlaylist: (playlistId: string, track: UnifiedTrack) => void;
  removeTrackFromPlaylist: (playlistId: string, canonicalKey: string) => void;
  reorderPlaylistTrack: (playlistId: string, fromIndex: number, toIndex: number) => void;
  updateTrackBindings: (track: UnifiedTrack) => void;
  setTrackCover: (
    canonicalKey: string,
    coverUrl: string,
    options?: { force?: boolean },
  ) => void;
  setTrackCovers: (
    updates: Record<string, string>,
    options?: { force?: boolean },
  ) => void;
  markSynced: (keys?: string[]) => void;
  exportSyncDocument: (deviceId: string, now?: number) => SyncLibraryDocument;
  applySyncDocument: (doc: SyncLibraryDocument) => void;
  reset: () => void;
}

let playlistCounter = 0;

function nextPlaylistId(): string {
  playlistCounter += 1;
  return `pl_${Date.now().toString(36)}_${playlistCounter}`;
}

function sameSource(a: SourceBinding, b: SourceBinding): boolean {
  return (
    a.providerId === b.providerId &&
    a.sourceTrackId === b.sourceTrackId &&
    (a.subSource ?? '') === (b.subSource ?? '')
  );
}

/** Rehydrate a UnifiedTrack from sync metadata, preserving cached play URLs. */
function rehydrateTrack(record: SyncTrackRecord, existing?: UnifiedTrack): UnifiedTrack {
  const primarySource = record.primarySource;
  const existingPrimary = existing?.bindings.find(
    (b) =>
      b.providerId === primarySource.providerId &&
      b.sourceTrackId === primarySource.sourceTrackId &&
      (b.subSource ?? '') === (primarySource.subSource ?? ''),
  );
  const primaryBinding: SourceBinding = {
    providerId: primarySource.providerId,
    sourceTrackId: primarySource.sourceTrackId,
    subSource: primarySource.subSource,
    quality: primarySource.quality ?? 'unknown',
    playUrl: existingPrimary?.playUrl,
    expiresAt: existingPrimary?.expiresAt,
    verifiedAt: existingPrimary?.verifiedAt,
    latencyMs: existingPrimary?.latencyMs,
  };
  const bindings: SourceBinding[] = [primaryBinding];
  for (const source of record.fallbackSources) {
    const cached = existing?.bindings.find(
      (b) =>
        b.providerId === source.providerId &&
        b.sourceTrackId === source.sourceTrackId &&
        (b.subSource ?? '') === (source.subSource ?? ''),
    );
    const binding: SourceBinding = {
      providerId: source.providerId,
      sourceTrackId: source.sourceTrackId,
      subSource: source.subSource,
      quality: source.quality ?? 'unknown',
      playUrl: cached?.playUrl,
      expiresAt: cached?.expiresAt,
      verifiedAt: cached?.verifiedAt,
      latencyMs: cached?.latencyMs,
    };
    if (!bindings.some((b) => sameSource(b, binding))) bindings.push(binding);
  }
  const preferredCover =
    record.coverUrl && !isUnreliableCoverUrl(record.coverUrl)
      ? record.coverUrl
      : existing?.meta.coverUrl && !isUnreliableCoverUrl(existing.meta.coverUrl)
        ? existing.meta.coverUrl
        : record.coverUrl ?? existing?.meta.coverUrl;
  return {
    canonicalKey: record.canonicalKey,
    meta: {
      title: record.title,
      artists: [...record.artists],
      album: record.album ?? existing?.meta.album,
      durationMs: record.durationMs || existing?.meta.durationMs || 0,
      coverUrl: preferredCover,
      lrcUrl: existing?.meta.lrcUrl,
    },
    primaryBinding,
    bindings,
  };
}

function trackFromSyncRecord(record: SyncTrackRecord): UnifiedTrack {
  return rehydrateTrack(record);
}

const initialLibrary = {
  favorites: [] as UnifiedTrack[],
  favoritesCoverUrl: undefined as string | undefined,
  favoritesCoverUpdatedAt: 0,
  favoriteAddedAt: {} as Record<string, number>,
  favoriteUpdatedAt: {} as Record<string, number>,
  favoriteTombstones: [] as SyncTrackRecord[],
  playlists: [] as Playlist[],
  playlistTombstones: [] as SyncPlaylistRecord[],
  recentTracks: [] as UnifiedTrack[],
  recentPlayedAt: {} as Record<string, number>,
  pendingSyncKeys: [] as string[],
};

export const LIBRARY_STORAGE_KEY = 'mixwave-library-v1';

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
      ...initialLibrary,

  isFavorite: (canonicalKey) =>
    get().favorites.some((track) => track.canonicalKey === canonicalKey),

  addFavorite: (track) =>
    set((state) => {
      const now = Date.now();
      const exists = state.favorites.some(
        (t) => t.canonicalKey === track.canonicalKey,
      );
      if (exists) return state;
      const pending = state.pendingSyncKeys.includes(track.canonicalKey)
        ? state.pendingSyncKeys
        : [...state.pendingSyncKeys, track.canonicalKey];
      return {
        favorites: [track, ...state.favorites],
        favoriteAddedAt: { ...state.favoriteAddedAt, [track.canonicalKey]: now },
        favoriteUpdatedAt: { ...state.favoriteUpdatedAt, [track.canonicalKey]: now },
        favoriteTombstones: state.favoriteTombstones.filter(
          (t) => t.canonicalKey !== track.canonicalKey,
        ),
        pendingSyncKeys: pending,
      };
    }),

  addFavorites: (tracks) => {
    let addedCount = 0;
    set((state) => {
      const now = Date.now();
      const existingKeys = new Set(state.favorites.map((t) => t.canonicalKey));
      const additions: UnifiedTrack[] = [];
      const nextAddedAt = { ...state.favoriteAddedAt };
      const nextUpdatedAt = { ...state.favoriteUpdatedAt };
      const addedKeys = new Set<string>();

      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i];
        if (existingKeys.has(track.canonicalKey)) continue;
        existingKeys.add(track.canonicalKey);
        addedKeys.add(track.canonicalKey);
        additions.push(track);
        const ts = Math.max(1, now - i);
        nextAddedAt[track.canonicalKey] = ts;
        nextUpdatedAt[track.canonicalKey] = ts;
      }
      addedCount = additions.length;
      if (addedCount === 0) return state;

      const pendingSet = new Set(state.pendingSyncKeys);
      for (const key of addedKeys) pendingSet.add(key);

      return {
        favorites: [...additions, ...state.favorites],
        favoriteAddedAt: nextAddedAt,
        favoriteUpdatedAt: nextUpdatedAt,
        favoriteTombstones: state.favoriteTombstones.filter(
          (t) => !addedKeys.has(t.canonicalKey),
        ),
        pendingSyncKeys: [...pendingSet],
      };
    });
    return addedCount;
  },

  setFavoritesCover: (coverUrl) =>
    set((state) => {
      const now = Date.now();
      const pending = state.pendingSyncKeys.includes('favorites:cover')
        ? state.pendingSyncKeys
        : [...state.pendingSyncKeys, 'favorites:cover'];
      return {
        favoritesCoverUrl: coverUrl?.trim() || undefined,
        favoritesCoverUpdatedAt: now,
        pendingSyncKeys: pending,
      };
    }),

  removeFavorite: (canonicalKey) =>
    set((state) => {
      const track = state.favorites.find((t) => t.canonicalKey === canonicalKey);
      if (!track) return state;
      const now = Date.now();
      const addedAt = state.favoriteAddedAt[canonicalKey] ?? now;
      const tombstone: SyncTrackRecord = {
        ...toSyncTrackRecord(track, { addedAt, updatedAt: now }),
        deletedAt: now,
      };
      const pending = state.pendingSyncKeys.includes(canonicalKey)
        ? state.pendingSyncKeys
        : [...state.pendingSyncKeys, canonicalKey];
      return {
        favorites: state.favorites.filter((t) => t.canonicalKey !== canonicalKey),
        favoriteTombstones: [
          ...state.favoriteTombstones.filter(
            (t) => t.canonicalKey !== canonicalKey,
          ),
          tombstone,
        ],
        favoriteUpdatedAt: { ...state.favoriteUpdatedAt, [canonicalKey]: now },
        pendingSyncKeys: pending,
      };
    }),

  reorderFavorite: (fromIndex, toIndex) =>
    set((state) => {
      const len = state.favorites.length;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= len ||
        toIndex >= len
      ) {
        return state;
      }
      const nextFavorites = [...state.favorites];
      const [moved] = nextFavorites.splice(fromIndex, 1);
      nextFavorites.splice(toIndex, 0, moved);
      const baseTs = Date.now() + len;
      const nextAddedAt = { ...state.favoriteAddedAt };
      const nextUpdatedAt = { ...state.favoriteUpdatedAt };
      const pendingSet = new Set(state.pendingSyncKeys);
      for (let i = 0; i < nextFavorites.length; i += 1) {
        const key = nextFavorites[i].canonicalKey;
        const ts = baseTs - i;
        nextAddedAt[key] = ts;
        nextUpdatedAt[key] = ts;
        pendingSet.add(key);
      }
      return {
        favorites: nextFavorites,
        favoriteAddedAt: nextAddedAt,
        favoriteUpdatedAt: nextUpdatedAt,
        pendingSyncKeys: [...pendingSet],
      };
    }),

  toggleFavorite: (track) => {
    if (get().isFavorite(track.canonicalKey)) get().removeFavorite(track.canonicalKey);
    else get().addFavorite(track);
  },

  recordRecent: (track, playedAt = Date.now()) =>
    set((state) => {
      const existingCover =
        track.meta.coverUrl ||
        state.recentTracks.find((t) => t.canonicalKey === track.canonicalKey && t.meta.coverUrl)
          ?.meta.coverUrl ||
        state.favorites.find((t) => t.canonicalKey === track.canonicalKey && t.meta.coverUrl)?.meta
          .coverUrl ||
        state.playlists
          .flatMap((p) => p.tracks)
          .find((t) => t.canonicalKey === track.canonicalKey && t.meta.coverUrl)?.meta.coverUrl;

      const resolvedTrack: UnifiedTrack =
        existingCover && existingCover !== track.meta.coverUrl
          ? {
              ...track,
              meta: {
                ...track.meta,
                coverUrl: existingCover,
              },
            }
          : track;

      const next = [
        resolvedTrack,
        ...state.recentTracks.filter((t) => t.canonicalKey !== resolvedTrack.canonicalKey),
      ].slice(0, 50);
      const nextPlayedAt: Record<string, number> = {};
      for (const item of next) {
        if (item.canonicalKey === resolvedTrack.canonicalKey) {
          nextPlayedAt[item.canonicalKey] = playedAt;
        } else if (state.recentPlayedAt[item.canonicalKey] !== undefined) {
          nextPlayedAt[item.canonicalKey] = state.recentPlayedAt[item.canonicalKey];
        }
      }
      const syncKey = `recent:${resolvedTrack.canonicalKey}`;
      const pending = state.pendingSyncKeys.includes(syncKey)
        ? state.pendingSyncKeys
        : [...state.pendingSyncKeys, syncKey];
      return {
        recentTracks: next,
        recentPlayedAt: nextPlayedAt,
        pendingSyncKeys: pending,
      };
    }),

  createPlaylist: (name) => {
    const now = Date.now();
    const playlist: Playlist = {
      id: nextPlaylistId(),
      name: name.trim() || '新建歌单',
      tracks: [],
      createdAt: now,
      updatedAt: now,
    };
    set((state) => ({
      playlists: [...state.playlists, playlist],
      pendingSyncKeys: [...state.pendingSyncKeys, `playlist:${playlist.id}`],
    }));
    return playlist;
  },

  importPlaylist: (name, tracks) => {
    const now = Date.now();
    const seen = new Set<string>();
    const uniqueTracks: UnifiedTrack[] = [];
    for (const track of tracks) {
      const uniqueId = `${track.canonicalKey}::${track.primaryBinding.providerId}:${track.primaryBinding.sourceTrackId}`;
      if (seen.has(uniqueId)) continue;
      seen.add(uniqueId);
      uniqueTracks.push(track);
    }
    const playlist: Playlist = {
      id: nextPlaylistId(),
      name: name.trim() || '导入的歌单',
      tracks: uniqueTracks,
      createdAt: now,
      updatedAt: now,
    };
    set((state) => ({
      playlists: [playlist, ...state.playlists],
      pendingSyncKeys: [...state.pendingSyncKeys, `playlist:${playlist.id}`],
    }));
    return playlist;
  },

  renamePlaylist: (id, name) =>
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === id
          ? { ...playlist, name: name.trim() || playlist.name, updatedAt: Date.now() }
          : playlist,
      ),
      pendingSyncKeys: state.pendingSyncKeys.includes(`playlist:${id}`)
        ? state.pendingSyncKeys
        : [...state.pendingSyncKeys, `playlist:${id}`],
    })),

  setPlaylistCover: (id, coverUrl) =>
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === id
          ? { ...playlist, coverUrl: coverUrl?.trim() || undefined, updatedAt: Date.now() }
          : playlist,
      ),
      pendingSyncKeys: state.pendingSyncKeys.includes(`playlist:${id}`)
        ? state.pendingSyncKeys
        : [...state.pendingSyncKeys, `playlist:${id}`],
    })),

  deletePlaylist: (id) =>
    set((state) => {
      const playlist = state.playlists.find((p) => p.id === id);
      if (!playlist) return state;
      const now = Date.now();
      const record = toSyncPlaylistRecord({
        id: playlist.id,
        name: playlist.name,
        trackKeys: playlist.tracks.map((t) => t.canonicalKey),
        createdAt: playlist.createdAt,
        updatedAt: now,
        deletedAt: now,
      });
      return {
        playlists: state.playlists.filter((p) => p.id !== id),
        playlistTombstones: [
          ...state.playlistTombstones.filter((p) => p.id !== id),
          record,
        ],
        pendingSyncKeys: [...state.pendingSyncKeys, `playlist:${id}`],
      };
    }),

  addTrackToPlaylist: (playlistId, track) =>
    set((state) => {
      const now = Date.now();
      return {
        playlists: state.playlists.map((playlist) => {
          if (playlist.id !== playlistId) return playlist;
          if (playlist.tracks.some((t) => t.canonicalKey === track.canonicalKey)) {
            return playlist;
          }
          return {
            ...playlist,
            tracks: [...playlist.tracks, track],
            updatedAt: now,
          };
        }),
        pendingSyncKeys: state.pendingSyncKeys.includes(`playlist:${playlistId}`)
          ? state.pendingSyncKeys
          : [...state.pendingSyncKeys, `playlist:${playlistId}`],
      };
    }),

  removeTrackFromPlaylist: (playlistId, canonicalKey) =>
    set((state) => {
      const now = Date.now();
      return {
        playlists: state.playlists.map((playlist) =>
          playlist.id === playlistId
            ? {
                ...playlist,
                tracks: playlist.tracks.filter(
                  (t) => t.canonicalKey !== canonicalKey,
                ),
                updatedAt: now,
              }
            : playlist,
        ),
        pendingSyncKeys: state.pendingSyncKeys.includes(`playlist:${playlistId}`)
          ? state.pendingSyncKeys
          : [...state.pendingSyncKeys, `playlist:${playlistId}`],
      };
    }),

  reorderPlaylistTrack: (playlistId, fromIndex, toIndex) =>
    set((state) => {
      const target = state.playlists.find((p) => p.id === playlistId);
      if (!target) return state;
      const len = target.tracks.length;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= len ||
        toIndex >= len
      ) {
        return state;
      }
      const nextTracks = [...target.tracks];
      const [moved] = nextTracks.splice(fromIndex, 1);
      nextTracks.splice(toIndex, 0, moved);
      const now = Date.now();
      return {
        playlists: state.playlists.map((p) =>
          p.id === playlistId ? { ...p, tracks: nextTracks, updatedAt: now } : p,
        ),
        pendingSyncKeys: state.pendingSyncKeys.includes(`playlist:${playlistId}`)
          ? state.pendingSyncKeys
          : [...state.pendingSyncKeys, `playlist:${playlistId}`],
      };
    }),

  updateTrackBindings: (track) =>
    set((state) => {
      const now = Date.now();
      const key = track.canonicalKey;
      const favorite = state.favorites.some((t) => t.canonicalKey === key);
      const inPlaylist = state.playlists.some((p) =>
        p.tracks.some((t) => t.canonicalKey === key),
      );
      const inRecent = state.recentTracks.some((t) => t.canonicalKey === key);
      if (!favorite && !inPlaylist && !inRecent) return state;
      const preservedCover =
        track.meta.coverUrl ||
        state.favorites.find((t) => t.canonicalKey === key && t.meta.coverUrl)?.meta.coverUrl ||
        state.recentTracks.find((t) => t.canonicalKey === key && t.meta.coverUrl)?.meta.coverUrl ||
        state.playlists
          .flatMap((p) => p.tracks)
          .find((t) => t.canonicalKey === key && t.meta.coverUrl)?.meta.coverUrl;
      const resolvedTrack: UnifiedTrack =
        preservedCover && preservedCover !== track.meta.coverUrl
          ? { ...track, meta: { ...track.meta, coverUrl: preservedCover } }
          : track;
      const pending = state.pendingSyncKeys.includes(key)
        ? state.pendingSyncKeys
        : [...state.pendingSyncKeys, key];
      return {
        favorites: state.favorites.map((t) =>
          t.canonicalKey === key ? resolvedTrack : t,
        ),
        favoriteUpdatedAt: favorite
          ? { ...state.favoriteUpdatedAt, [key]: now }
          : state.favoriteUpdatedAt,
        playlists: state.playlists.map((playlist) =>
          playlist.tracks.some((t) => t.canonicalKey === key)
            ? {
                ...playlist,
                tracks: playlist.tracks.map((t) =>
                  t.canonicalKey === key ? resolvedTrack : t,
                ),
                updatedAt: now,
              }
            : playlist,
        ),
        recentTracks: state.recentTracks.map((t) =>
          t.canonicalKey === key ? resolvedTrack : t,
        ),
        pendingSyncKeys: pending,
      };
    }),

  setTrackCover: (canonicalKey, coverUrl, options) => {
    const cleaned = coverUrl.trim();
    if (!cleaned) return;
    get().setTrackCovers({ [canonicalKey]: cleaned }, options);
  },

  setTrackCovers: (updates, options) =>
    set((state) => {
      const cleanedMap = new Map<string, string>();
      for (const [key, rawUrl] of Object.entries(updates)) {
        const cleaned = rawUrl?.trim();
        if (cleaned) cleanedMap.set(key, cleaned);
      }
      if (cleanedMap.size === 0) return state;

      const force = Boolean(options?.force);
      const shouldReplace = (t: UnifiedTrack): string | null => {
        const next = cleanedMap.get(t.canonicalKey);
        if (!next || t.meta.coverUrl === next) return null;
        if (force || isUnreliableCoverUrl(t.meta.coverUrl)) return next;
        return null;
      };
      const patch = (t: UnifiedTrack): UnifiedTrack => {
        const next = shouldReplace(t);
        return next ? { ...t, meta: { ...t.meta, coverUrl: next } } : t;
      };

      const recentChanged = state.recentTracks.some((t) => shouldReplace(t) !== null);
      const favoritesChanged = state.favorites.some((t) => shouldReplace(t) !== null);
      const playlistsChanged = state.playlists.some(
        (p) =>
          p.tracks.some((t) => shouldReplace(t) !== null) ||
          (Boolean(p.coverUrl) && isUnreliableCoverUrl(p.coverUrl)),
      );
      const favCoverBroken =
        Boolean(state.favoritesCoverUrl) && isUnreliableCoverUrl(state.favoritesCoverUrl);

      if (!recentChanged && !favoritesChanged && !playlistsChanged && !favCoverBroken) {
        return state;
      }

      const nextFavorites = favoritesChanged ? state.favorites.map(patch) : state.favorites;
      const nextPlaylists = playlistsChanged
        ? state.playlists.map((playlist) => {
            const tracksChanged = playlist.tracks.some((t) => shouldReplace(t) !== null);
            const coverBroken =
              Boolean(playlist.coverUrl) && isUnreliableCoverUrl(playlist.coverUrl);
            if (!tracksChanged && !coverBroken) return playlist;
            const nextTracks = tracksChanged ? playlist.tracks.map(patch) : playlist.tracks;
            return {
              ...playlist,
              tracks: nextTracks,
              coverUrl: coverBroken ? undefined : playlist.coverUrl,
            };
          })
        : state.playlists;

      return {
        recentTracks: recentChanged ? state.recentTracks.map(patch) : state.recentTracks,
        favorites: nextFavorites,
        favoritesCoverUrl: favCoverBroken ? undefined : state.favoritesCoverUrl,
        playlists: nextPlaylists,
      };
    }),

  markSynced: (keys) =>
    set((state) => ({
      pendingSyncKeys: keys
        ? state.pendingSyncKeys.filter((k) => !keys.includes(k))
        : [],
    })),

  exportSyncDocument: (deviceId, now = Date.now()) => {
    const state = get();
    let prevAddedAt = Number.POSITIVE_INFINITY;
    const activeFavorites = state.favorites.map((track, index) => {
      const rawAddedAt = state.favoriteAddedAt[track.canonicalKey] ?? Math.max(1, now - index);
      const addedAt =
        rawAddedAt >= prevAddedAt ? Math.max(1, prevAddedAt - 1) : rawAddedAt;
      prevAddedAt = addedAt;
      const updatedAt = state.favoriteUpdatedAt[track.canonicalKey] ?? addedAt;
      return toSyncTrackRecord(track, { addedAt, updatedAt });
    });
    const favorites = [
      ...activeFavorites,
      ...state.favoriteTombstones.filter(
        (t) => !state.favorites.some((f) => f.canonicalKey === t.canonicalKey),
      ),
    ];
    const activePlaylists = state.playlists.map((playlist) =>
      toSyncPlaylistRecord({
        id: playlist.id,
        name: playlist.name,
        coverUrl: playlist.coverUrl,
        trackKeys: playlist.tracks.map((t) => t.canonicalKey),
        createdAt: playlist.createdAt,
        updatedAt: playlist.updatedAt,
        deletedAt: playlist.deletedAt,
      }),
    );
    const playlists = [
      ...activePlaylists,
      ...state.playlistTombstones.filter(
        (t) => !state.playlists.some((p) => p.id === t.id),
      ),
    ];
    const recentTracks = state.recentTracks.slice(0, 50).map((track, index) => {
      const playedAt =
        state.recentPlayedAt[track.canonicalKey] ?? Math.max(1, now - index);
      return toSyncTrackRecord(track, { addedAt: playedAt, updatedAt: playedAt });
    });

    const favoriteKeySet = new Set(state.favorites.map((t) => t.canonicalKey));
    const playlistTrackMap = new Map<string, SyncTrackRecord>();
    for (const playlist of state.playlists) {
      for (const track of playlist.tracks) {
        if (favoriteKeySet.has(track.canonicalKey)) continue;
        if (playlistTrackMap.has(track.canonicalKey)) continue;
        playlistTrackMap.set(
          track.canonicalKey,
          toSyncTrackRecord(track, {
            addedAt: playlist.createdAt,
            updatedAt: playlist.updatedAt,
          }),
        );
      }
    }
    const playlistTracks = [...playlistTrackMap.values()];

    return {
      schemaVersion: 1,
      deviceId,
      updatedAt: now,
      favorites,
      playlists,
      recentTracks,
      ...(playlistTracks.length > 0 ? { playlistTracks } : {}),
      ...(state.favoritesCoverUrl ? { favoritesCoverUrl: state.favoritesCoverUrl } : {}),
      ...(state.favoritesCoverUpdatedAt > 0
        ? { favoritesCoverUpdatedAt: state.favoritesCoverUpdatedAt }
        : {}),
    };
  },

  applySyncDocument: (doc) =>
    set((state) => {
      const existingMap = new Map<string, UnifiedTrack>();
      for (const t of [
        ...state.recentTracks,
        ...state.favorites,
        ...state.playlists.flatMap((p) => p.tracks),
      ]) {
        if (!existingMap.has(t.canonicalKey)) existingMap.set(t.canonicalKey, t);
      }

      const favoriteAddedAt: Record<string, number> = {};
      const favoriteUpdatedAt: Record<string, number> = {};
      const activeFavoriteRecords: Array<{ track: UnifiedTrack; addedAt: number }> = [];
      const favoriteTombstones: SyncTrackRecord[] = [];
      for (const record of doc.favorites) {
        if (record.deletedAt !== undefined) {
          favoriteTombstones.push(record);
          continue;
        }
        const existing = existingMap.get(record.canonicalKey);
        const track = rehydrateTrack(record, existing);
        existingMap.set(record.canonicalKey, track);
        activeFavoriteRecords.push({ track, addedAt: record.addedAt });
        favoriteAddedAt[record.canonicalKey] = record.addedAt;
        favoriteUpdatedAt[record.canonicalKey] = record.updatedAt;
      }
      activeFavoriteRecords.sort(
        (a, b) => b.addedAt - a.addedAt || a.track.canonicalKey.localeCompare(b.track.canonicalKey),
      );
      const favorites = activeFavoriteRecords.map((item) => item.track);

      for (const record of doc.playlistTracks ?? []) {
        if (record.deletedAt !== undefined) continue;
        const existing = existingMap.get(record.canonicalKey);
        const track = rehydrateTrack(record, existing);
        existingMap.set(record.canonicalKey, track);
      }

      let recentTracks = state.recentTracks;
      let recentPlayedAt = state.recentPlayedAt;
      if (Array.isArray(doc.recentTracks)) {
        const nextRecentRecords = doc.recentTracks
          .filter((r) => r.deletedAt === undefined)
          .sort(
            (a, b) => b.updatedAt - a.updatedAt || a.canonicalKey.localeCompare(b.canonicalKey),
          )
          .slice(0, 50);
        const nextRecentTracks: UnifiedTrack[] = [];
        const nextRecentPlayedAt: Record<string, number> = {};
        for (const record of nextRecentRecords) {
          const existing = existingMap.get(record.canonicalKey);
          const track = rehydrateTrack(record, existing);
          existingMap.set(record.canonicalKey, track);
          nextRecentTracks.push(track);
          nextRecentPlayedAt[record.canonicalKey] = record.updatedAt;
        }
        recentTracks = nextRecentTracks;
        recentPlayedAt = nextRecentPlayedAt;
      }

      const playlists: Playlist[] = [];
      const playlistTombstones: SyncPlaylistRecord[] = [];
      for (const record of doc.playlists) {
        if (record.deletedAt !== undefined) {
          playlistTombstones.push(record);
          continue;
        }
        const tracks: UnifiedTrack[] = [];
        for (const key of record.trackKeys) {
          const track = existingMap.get(key);
          if (track) tracks.push(track);
        }
        playlists.push({
          id: record.id,
          name: record.name,
          coverUrl: record.coverUrl,
          tracks,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        });
      }

      const nextFavoritesCoverUpdatedAt =
        doc.favoritesCoverUpdatedAt ?? state.favoritesCoverUpdatedAt;
      const nextFavoritesCoverUrl =
        doc.favoritesCoverUpdatedAt !== undefined
          ? doc.favoritesCoverUrl
          : doc.favoritesCoverUrl ?? state.favoritesCoverUrl;

      return {
        favorites,
        favoritesCoverUrl: nextFavoritesCoverUrl,
        favoritesCoverUpdatedAt: nextFavoritesCoverUpdatedAt,
        favoriteAddedAt,
        favoriteUpdatedAt,
        favoriteTombstones,
        playlists,
        playlistTombstones,
        recentTracks,
        recentPlayedAt,
      };
    }),

      reset: () => set({ ...initialLibrary }),
    }),
    {
      name: LIBRARY_STORAGE_KEY,
      storage: createJSONStorage(() => appStateStorage),
      partialize: (state) => ({
        favorites: state.favorites,
        favoritesCoverUrl: state.favoritesCoverUrl,
        favoritesCoverUpdatedAt: state.favoritesCoverUpdatedAt,
        favoriteAddedAt: state.favoriteAddedAt,
        favoriteUpdatedAt: state.favoriteUpdatedAt,
        favoriteTombstones: state.favoriteTombstones,
        playlists: state.playlists,
        playlistTombstones: state.playlistTombstones,
        recentTracks: state.recentTracks,
        recentPlayedAt: state.recentPlayedAt,
        pendingSyncKeys: state.pendingSyncKeys,
      }),
    },
  ),
);

export { trackFromSyncRecord, rehydrateTrack };
