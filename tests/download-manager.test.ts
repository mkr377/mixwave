import { describe, expect, it, vi } from 'vitest';
import type { SourceBinding, UnifiedTrack } from '../src/core/models';
import {
  DownloadManager,
  qualityFallbackChain,
} from '../src/core/download/DownloadManager';
import { MemoryFileStore } from '../src/core/download/LocalFileStore';
import { FallbackResolver } from '../src/core/fallback/FallbackResolver';
import { PlaybackValidator } from '../src/core/fallback/PlaybackValidator';
import { SourceHealthTracker } from '../src/core/fallback/SourceHealthTracker';

function makeTrack(
  canonicalKey = '晴天|周杰伦',
  bindingOverrides: Partial<SourceBinding> = {},
): UnifiedTrack {
  const binding: SourceBinding = {
    providerId: 'netease',
    sourceTrackId: 'n1',
    quality: '320k',
    playUrl: 'https://cdn.example.com/320.mp3',
    ...bindingOverrides,
  };
  return {
    canonicalKey,
    meta: {
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationMs: 269_000,
    },
    primaryBinding: binding,
    bindings: [binding],
  };
}

describe('quality fallback chain', () => {
  it('builds downgrade chains from preference to 128k', () => {
    expect(qualityFallbackChain('flac')).toEqual(['flac', '320k', '128k']);
    expect(qualityFallbackChain('320k')).toEqual(['320k', '128k']);
    expect(qualityFallbackChain('128k')).toEqual(['128k']);
    expect(qualityFallbackChain('unknown')).toEqual(['320k', '128k']);
  });
});

describe('DownloadManager quality downgrade and offline storage', () => {
  it('automatically downgrades FLAC -> 320k -> 128k when higher qualities are unavailable', async () => {
    const store = new MemoryFileStore();
    store.setRemote('https://cdn/128.mp3', 'audio-128-data');
    const requestedQualities: string[] = [];
    const resolveUrl = vi.fn(async (_binding: SourceBinding, quality: string) => {
      requestedQualities.push(quality);
      if (quality === 'flac' || quality === '320k') return null;
      return { playUrl: 'https://cdn/128.mp3', quality: '128k' as const };
    });
    const manager = new DownloadManager({
      fileStore: store,
      rootDir: '/mixwave',
      qualityPreference: 'flac',
      resolveUrl,
      maxRetries: 1,
      now: () => 1000,
    });
    const track = makeTrack();
    const record = await manager.download(track);

    expect(requestedQualities).toEqual(['flac', '320k', '128k']);
    expect(record.status).toBe('completed');
    expect(record.requestedQuality).toBe('flac');
    expect(record.quality).toBe('128k');
    expect(record.progress).toBe(1);
    expect(record.localUri).toBeDefined();
    expect(record.localUri).toContain('/mixwave/audio/');
    expect(record.localUri?.endsWith('.mp3')).toBe(true);
    expect(await store.exists(record.localUri!)).toBe(true);
    expect(store.getFileContent(record.localUri!)).toBe('audio-128-data');
    expect(await manager.getPlayableLocalUri(track.canonicalKey)).toBe(record.localUri);
    expect(store.downloadCalls.map((c) => c.url)).toEqual(['https://cdn/128.mp3']);
    expect(record.attempts).toBe(1);
  });

  it('transitions queued -> downloading -> completed and reports progress', async () => {
    const store = new MemoryFileStore();
    store.setRemote('https://cdn.example.com/320.mp3', 'a'.repeat(100));
    const manager = new DownloadManager({
      fileStore: store,
      rootDir: '/mw',
      resolveUrl: (binding) => ({
        playUrl: binding.playUrl!,
        quality: binding.quality,
      }),
    });
    const snapshots: Array<{ status: string; progress: number }> = [];
    const unsubscribe = manager.subscribe((records) => {
      const rec = records[0];
      if (rec) snapshots.push({ status: rec.status, progress: rec.progress });
    });

    const track = makeTrack();
    const pending = manager.download(track);
    await pending;
    unsubscribe();

    const statuses = snapshots.map((s) => s.status);
    expect(statuses[0]).toBe('queued');
    expect(statuses).toContain('downloading');
    expect(statuses[statuses.length - 1]).toBe('completed');
    expect(snapshots.some((s) => s.status === 'downloading' && s.progress > 0 && s.progress < 1)).toBe(
      true,
    );
    expect(snapshots[snapshots.length - 1].progress).toBe(1);
    const final = manager.getRecord(track.canonicalKey);
    expect(final?.status).toBe('completed');
    expect(final?.downloadedBytes).toBe(100);
    expect(final?.totalBytes).toBe(100);
  });

  it('retries transient download failures and reports permanent failure', async () => {
    let calls = 0;
    const store = new MemoryFileStore({
      downloadImpl: async (_url, _dest, options) => {
        calls += 1;
        if (calls === 1) throw new Error('transient network error');
        options?.onProgress?.({ receivedBytes: 10, totalBytes: 10 });
        return { bytes: 10 };
      },
    });
    const manager = new DownloadManager({
      fileStore: store,
      rootDir: '/mw',
      maxRetries: 2,
      resolveUrl: (binding) => ({
        playUrl: binding.playUrl!,
        quality: binding.quality,
      }),
    });
    const okRecord = await manager.download(makeTrack('transient|A'));
    expect(okRecord.status).toBe('completed');
    expect(okRecord.attempts).toBe(2);
    expect(calls).toBe(2);

    let alwaysFail = true;
    const failingStore = new MemoryFileStore({
      downloadImpl: async () => {
        if (alwaysFail) throw new Error('network down');
        return { bytes: 12 };
      },
    });
    const failingManager = new DownloadManager({
      fileStore: failingStore,
      rootDir: '/mw',
      maxRetries: 2,
      resolveUrl: (binding, quality) =>
        quality === '320k'
          ? { playUrl: binding.playUrl!, quality: binding.quality }
          : null,
    });
    const failed = await failingManager.download(makeTrack('permanent|B'));
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('network down');
    expect(failed.attempts).toBe(2);
    expect(await failingManager.getPlayableLocalUri('permanent|B')).toBeNull();

    alwaysFail = false;
    const retried = await failingManager.retry('permanent|B');
    expect(retried?.status).toBe('completed');
    expect(await failingManager.getPlayableLocalUri('permanent|B')).toBe(
      retried?.localUri,
    );
  });

  it('persists LRC sidecar files alongside audio', async () => {
    const store = new MemoryFileStore();
    store.setRemote('https://cdn.example.com/320.mp3', 'audio');
    const manager = new DownloadManager({
      fileStore: store,
      rootDir: '/mw',
      resolveUrl: (binding) => ({ playUrl: binding.playUrl!, quality: binding.quality }),
      lrcLoader: () => '[00:00.00]故事的小黄花',
    });
    const record = await manager.download(makeTrack());
    expect(record.lrcUri).toBeDefined();
    expect(store.getFileContent(record.lrcUri!)).toContain('故事的小黄花');
  });

  it('deletes local files and clears offline lookup', async () => {
    const store = new MemoryFileStore();
    store.setRemote('https://cdn.example.com/320.mp3', 'audio');
    const manager = new DownloadManager({
      fileStore: store,
      rootDir: '/mw',
      resolveUrl: (binding) => ({ playUrl: binding.playUrl!, quality: binding.quality }),
    });
    const record = await manager.download(makeTrack());
    expect(await manager.getPlayableLocalUri('晴天|周杰伦')).toBe(record.localUri);
    expect(await manager.deleteDownload('晴天|周杰伦')).toBe(true);
    expect(await store.exists(record.localUri!)).toBe(false);
    expect(manager.listDownloads()).toHaveLength(0);
    expect(await manager.getPlayableLocalUri('晴天|周杰伦')).toBeNull();
  });

  it('respects concurrency limit and supports cancelling queued items', async () => {
    let active = 0;
    let maxActive = 0;
    const store = new MemoryFileStore({
      downloadImpl: async (_url, _dest, options) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        options?.onProgress?.({ receivedBytes: 5, totalBytes: 10 });
        active -= 1;
        return { bytes: 10 };
      },
    });
    const manager = new DownloadManager({
      fileStore: store,
      rootDir: '/mw',
      concurrency: 1,
      resolveUrl: (binding) => ({ playUrl: binding.playUrl!, quality: binding.quality }),
    });
    const trackA = makeTrack('A|1');
    const trackB = makeTrack('B|2');
    const trackC = makeTrack('C|3');
    const pA = manager.download(trackA);
    const pB = manager.download(trackB);
    const pC = manager.download(trackC);
    manager.cancel('B|2');
    const [a, b, c] = await Promise.all([pA, pB, pC]);
    expect(maxActive).toBe(1);
    expect(a.status).toBe('completed');
    expect(b.status).toBe('cancelled');
    expect(c.status).toBe('completed');
  });

  it('offline-first playback uses downloaded local file without network search', async () => {
    const store = new MemoryFileStore();
    store.setRemote('https://cdn.example.com/320.mp3', 'audio');
    const manager = new DownloadManager({
      fileStore: store,
      rootDir: '/mw',
      resolveUrl: (binding) => ({ playUrl: binding.playUrl!, quality: binding.quality }),
    });
    const track = makeTrack();
    const record = await manager.download(track);

    const search = vi.fn(async () => [] as UnifiedTrack[]);
    const resolver = new FallbackResolver({
      health: new SourceHealthTracker(),
      validator: new PlaybackValidator({ now: () => 50_000 }),
      now: () => 50_000,
      search,
      getLocalUri: (t) => manager.getPlayableLocalUri(t.canonicalKey),
    });
    const expiredTrack = makeTrack('晴天|周杰伦', { expiresAt: 1 });
    const result = await resolver.resolvePlayback(expiredTrack);
    expect(result.ok).toBe(true);
    expect(result.origin).toBe('local');
    expect(result.localUri).toBe(record.localUri);
    expect(result.switched).toBe(false);
    expect(search).not.toHaveBeenCalled();
  });

  it('persists completed downloads across restarts and restores audio, cover, and lyrics', async () => {
    const store = new MemoryFileStore();
    store.setRemote('https://cdn.example.com/320.mp3', 'audio-bytes');
    store.setRemote('https://cdn.example.com/cover.jpg', 'cover-bytes');

    const firstManager = new DownloadManager({
      fileStore: store,
      rootDir: '/mixwave',
      resolveUrl: (binding) => ({
        playUrl: binding.playUrl!,
        quality: binding.quality,
        coverUrl: 'https://cdn.example.com/cover.jpg',
      }),
      lrcLoader: () => '[00:00.00]晴天歌词',
    });
    const downloaded = await firstManager.download(makeTrack());
    await firstManager.flushPersistence();

    const restarted = new DownloadManager({
      fileStore: store,
      rootDir: '/mixwave',
    });
    const restored = await restarted.hydrate();
    expect(restored).toHaveLength(1);
    expect(restored[0].canonicalKey).toBe('晴天|周杰伦');
    expect(restored[0].localUri).toBe(downloaded.localUri);
    expect(restored[0].coverUri).toBe(downloaded.coverUri);
    expect(restored[0].lrcUri).toBe(downloaded.lrcUri);
    expect(await restarted.getPlayableLocalUri('晴天|周杰伦')).toBe(downloaded.localUri);
    expect(await restarted.getLocalLyrics('晴天|周杰伦')).toContain('晴天歌词');

    await restarted.deleteDownload('晴天|周杰伦');
    const afterDelete = new DownloadManager({
      fileStore: store,
      rootDir: '/mixwave',
    });
    expect(await afterDelete.hydrate()).toHaveLength(0);
  });

  it('rebases managed paths when iOS/LiveContainer sandbox root changes and prunes missing files', async () => {
    const oldRoot = 'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/mixwave';
    const newRoot = 'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/mixwave';
    const store = new MemoryFileStore();
    store.setRemote('https://cdn.example.com/320.mp3', 'audio-data');
    store.setRemote('https://cdn.example.com/cover.jpg', 'cover-data');

    const first = new DownloadManager({
      fileStore: store,
      rootDir: oldRoot,
      resolveUrl: (binding) => ({
        playUrl: binding.playUrl!,
        quality: binding.quality,
        coverUrl: 'https://cdn.example.com/cover.jpg',
      }),
      lrcLoader: () => '[00:01.00]hello',
    });
    const kept = await first.download(makeTrack('保留|歌手'));
    const missing = await first.download(makeTrack('丢失|歌手'));
    await first.flushPersistence();

    // Simulate container UUID change: mirror index + kept files under newRoot, omit missing audio.
    const indexText = await store.readText(`${oldRoot}/downloads-index.json`);
    expect(indexText).toBeTruthy();
    await store.writeText(`${newRoot}/downloads-index.json`, indexText!);

    const keptAudioRel = kept.localUri!.slice(oldRoot.length);
    const keptCoverRel = kept.coverUri!.slice(oldRoot.length);
    const keptLrcRel = kept.lrcUri!.slice(oldRoot.length);
    await store.writeText(`${newRoot}${keptAudioRel}`, 'audio-data');
    await store.writeText(`${newRoot}${keptCoverRel}`, 'cover-data');
    await store.writeText(`${newRoot}${keptLrcRel}`, '[00:01.00]hello');
    expect(missing.localUri).toBeDefined();

    const second = new DownloadManager({
      fileStore: store,
      rootDir: newRoot,
    });
    const restored = await second.hydrate();
    expect(restored).toHaveLength(1);
    expect(restored[0].canonicalKey).toBe('保留|歌手');
    expect(restored[0].localUri).toBe(`${newRoot}${keptAudioRel}`);
    expect(restored[0].coverUri).toBe(`${newRoot}${keptCoverRel}`);
    expect(restored[0].lrcUri).toBe(`${newRoot}${keptLrcRel}`);
    expect(await second.getPlayableLocalUri('保留|歌手')).toBe(`${newRoot}${keptAudioRel}`);
    expect(await second.getPlayableLocalUri('丢失|歌手')).toBeNull();
  });
});
