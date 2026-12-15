/** Core domain models shared by every MixWave module. */

export type QualityLevel = '128k' | '320k' | 'flac' | 'unknown';

export interface TrackMeta {
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
  coverUrl?: string;
  lrcUrl?: string;
}

export interface SourceBinding {
  providerId: string;
  sourceTrackId: string;
  subSource?: string;
  quality: QualityLevel;
  playUrl?: string;
  /** Optional HTTP headers required to probe or stream playUrl (e.g. Referer / User-Agent). */
  playHeaders?: Record<string, string>;
  /** Epoch milliseconds after which the play URL is no longer trusted. */
  expiresAt?: number;
  /** Epoch milliseconds when the URL was last verified. */
  verifiedAt?: number;
  latencyMs?: number;
}

export interface UnifiedTrack {
  /** Normalized fingerprint shared across providers. */
  canonicalKey: string;
  meta: TrackMeta;
  primaryBinding: SourceBinding;
  bindings: SourceBinding[];
}

/* -------------------------------------------------------------------------- */
/* Sync document models                                                        */
/* -------------------------------------------------------------------------- */

export interface SyncTrackSource {
  providerId: string;
  sourceTrackId: string;
  subSource?: string;
  quality?: QualityLevel;
}

export interface SyncTrackRecord {
  canonicalKey: string;
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
  coverUrl?: string;
  primarySource: SyncTrackSource;
  fallbackSources: SyncTrackSource[];
  addedAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface SyncPlaylistRecord {
  id: string;
  name: string;
  coverUrl?: string;
  trackKeys: string[];
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface SyncLibraryDocument {
  schemaVersion: 1;
  deviceId: string;
  updatedAt: number;
  favorites: SyncTrackRecord[];
  playlists: SyncPlaylistRecord[];
  /** Recently played track history (metadata only, ordered newest-first). */
  recentTracks?: SyncTrackRecord[];
  /** Additional playlist track metadata not present in favorites/recentTracks. */
  playlistTracks?: SyncTrackRecord[];
  /** Custom cover URL for the Favorites collection. */
  favoritesCoverUrl?: string;
  favoritesCoverUpdatedAt?: number;
}

/* -------------------------------------------------------------------------- */
/* Download models                                                             */
/* -------------------------------------------------------------------------- */

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DownloadRecord {
  id: string;
  canonicalKey: string;
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
  providerId: string;
  sourceTrackId: string;
  requestedQuality: QualityLevel;
  quality: QualityLevel;
  status: DownloadStatus;
  progress: number;
  localUri?: string;
  coverUrl?: string;
  coverUri?: string;
  lrcUri?: string;
  totalBytes?: number;
  downloadedBytes?: number;
  error?: string;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

/* -------------------------------------------------------------------------- */
/* Lyrics models                                                               */
/* -------------------------------------------------------------------------- */

export interface LrcLine {
  timeMs: number;
  text: string;
}

export interface ParsedLyrics {
  lines: LrcLine[];
  meta: Record<string, string>;
  offsetMs: number;
}

/* -------------------------------------------------------------------------- */
/* Player models                                                               */
/* -------------------------------------------------------------------------- */

export type RepeatMode = 'off' | 'all' | 'one';

export interface PlaybackSourceNotice {
  providerId: string;
  providerName: string;
  message: string;
  at: number;
}
