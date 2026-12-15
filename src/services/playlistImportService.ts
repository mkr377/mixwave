import {
  importExternalPlaylist,
  type ImportedPlaylistResult,
  type PlaylistPlatformInput,
} from '../core/playlist/PlaylistImporter';
import { useLibraryStore, type Playlist } from '../store/libraryStore';
import { useSyncStore } from '../store/syncStore';
import { enrichMissingTrackCovers, needsCoverEnrichment } from './coverEnrichService';

export interface ImportAndSavePlaylistResult {
  playlist: Playlist;
  imported: ImportedPlaylistResult;
}

export async function importAndSavePlaylist(
  input: string,
  options: {
    platform?: PlaylistPlatformInput;
    customName?: string;
  } = {},
): Promise<ImportAndSavePlaylistResult> {
  const imported = await importExternalPlaylist(input, {
    platform: options.platform ?? 'auto',
  });
  const finalName = options.customName?.trim() || imported.name;
  const playlist = useLibraryStore.getState().importPlaylist(finalName, imported.tracks);
  useSyncStore.getState().markDirty(`playlist:${playlist.id}`);
  if (playlist.tracks.some(needsCoverEnrichment)) {
    void enrichMissingTrackCovers(playlist.tracks, playlist.tracks.length);
  }
  return { playlist, imported };
}
