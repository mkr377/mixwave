import { describe, expect, it } from 'vitest';
import type {
  SyncLibraryDocument,
  SyncPlaylistRecord,
  SyncTrackRecord,
} from '../src/core/models';
import {
  mergeSyncDocuments,
  toSyncTrackRecord,
} from '../src/core/sync/LibraryMerger';
import {
  WebDavClient,
  encodeBase64,
  WebDavError,
} from '../src/core/sync/WebDavClient';
import { SyncManager } from '../src/core/sync/SyncManager';
import type { UnifiedTrack } from '../src/core/models';
import { useLibraryStore } from '../src/store/libraryStore';

function makeRecord(
  overrides: Partial<SyncTrackRecord> & { canonicalKey: string },
): SyncTrackRecord {
  return {
    title: '晴天',
    artists: ['周杰伦'],
    album: '叶惠美',
    durationMs: 269_000,
    primarySource: { providerId: 'netease', sourceTrackId: 'n1', quality: '320k' },
    fallbackSources: [{ providerId: 'bilibili', sourceTrackId: 'b1', quality: '128k' }],
    addedAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeDoc(
  overrides: Partial<SyncLibraryDocument> = {},
): SyncLibraryDocument {
  return {
    schemaVersion: 1,
    deviceId: 'device-a',
    updatedAt: 1000,
    favorites: [],
    playlists: [],
    ...overrides,
  };
}

function makePlaylist(
  overrides: Partial<SyncPlaylistRecord> & { id: string },
): SyncPlaylistRecord {
  return {
    name: '通勤',
    trackKeys: ['晴天|周杰伦'],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('LibraryMerger (LWW + tombstones)', () => {
  it('merges favorites from both sides by canonicalKey without losing additions', () => {
    const local = makeDoc({
      favorites: [makeRecord({ canonicalKey: 'local-only', updatedAt: 1500 })],
    });
    const remote = makeDoc({
      deviceId: 'device-b',
      favorites: [makeRecord({ canonicalKey: 'remote-only', updatedAt: 1600 })],
    });
    const merged = mergeSyncDocuments(local, remote);
    expect(merged.favorites.map((f) => f.canonicalKey)).toEqual([
      'local-only',
      'remote-only',
    ]);
    expect(merged.deviceId).toBe('device-a');
    expect(merged.updatedAt).toBe(1600);
  });

  it('resolves source-change conflicts with item-level LWW', () => {
    const local = makeDoc({
      favorites: [
        makeRecord({
          canonicalKey: 'k1',
          updatedAt: 2000,
          primarySource: { providerId: 'netease', sourceTrackId: 'n1', quality: '320k' },
          fallbackSources: [{ providerId: 'bilibili', sourceTrackId: 'b1', quality: '128k' }],
        }),
      ],
    });
    const remote = makeDoc({
      deviceId: 'device-b',
      favorites: [
        makeRecord({
          canonicalKey: 'k1',
          updatedAt: 3000,
          primarySource: { providerId: 'gomusic', sourceTrackId: 'g1', quality: 'flac' },
          fallbackSources: [{ providerId: 'netease', sourceTrackId: 'n1', quality: '320k' }],
        }),
      ],
    });
    const merged = mergeSyncDocuments(local, remote);
    expect(merged.favorites).toHaveLength(1);
    expect(merged.favorites[0].primarySource).toMatchObject({
      providerId: 'gomusic',
      sourceTrackId: 'g1',
      quality: 'flac',
    });
    expect(merged.favorites[0].fallbackSources[0].providerId).toBe('netease');
    expect(merged.favorites[0].updatedAt).toBe(3000);

    // Newer local record wins over older remote regardless of merge argument order.
    const newerLocal = makeDoc({
      favorites: [
        makeRecord({
          canonicalKey: 'k1',
          updatedAt: 4000,
          primarySource: { providerId: 'netease', sourceTrackId: 'n1', quality: '320k' },
          fallbackSources: [{ providerId: 'bilibili', sourceTrackId: 'b1', quality: '128k' }],
        }),
      ],
    });
    const reverse = mergeSyncDocuments(newerLocal, remote);
    expect(reverse.favorites[0].primarySource.providerId).toBe('netease');
    // Argument order alone does not override timestamps.
    expect(mergeSyncDocuments(remote, local).favorites[0].primarySource.providerId).toBe(
      'gomusic',
    );
  });

  it('propagates deletions via tombstones and does not resurrect deleted tracks', () => {
    const tombstone = makeRecord({
      canonicalKey: 'k-deleted',
      updatedAt: 4000,
      deletedAt: 4000,
    });
    const local = makeDoc({
      favorites: [
        makeRecord({ canonicalKey: 'k-deleted', updatedAt: 1000 }),
        makeRecord({ canonicalKey: 'k-alive', updatedAt: 1000 }),
      ],
    });
    const remote = makeDoc({
      deviceId: 'device-b',
      favorites: [tombstone],
    });
    const merged = mergeSyncDocuments(local, remote);
    const deleted = merged.favorites.find((f) => f.canonicalKey === 'k-deleted');
    expect(deleted?.deletedAt).toBe(4000);
    expect(deleted?.updatedAt).toBe(4000);
    expect(merged.favorites.find((f) => f.canonicalKey === 'k-alive')).toBeDefined();

    // Next round-trip: local still holds old active record, tombstone wins again.
    const second = mergeSyncDocuments(local, merged);
    expect(second.favorites.find((f) => f.canonicalKey === 'k-deleted')?.deletedAt).toBe(4000);
  });

  it('newer local record can win over older tombstone, tie prefers deletion', () => {
    const local = makeDoc({
      favorites: [makeRecord({ canonicalKey: 'k', updatedAt: 5000 })],
    });
    const remote = makeDoc({
      favorites: [makeRecord({ canonicalKey: 'k', updatedAt: 4000, deletedAt: 4000 })],
    });
    expect(mergeSyncDocuments(local, remote).favorites[0].deletedAt).toBeUndefined();

    const tieLocal = makeDoc({
      favorites: [makeRecord({ canonicalKey: 'k', updatedAt: 5000 })],
    });
    const tieRemote = makeDoc({
      favorites: [makeRecord({ canonicalKey: 'k', updatedAt: 5000, deletedAt: 5000 })],
    });
    expect(mergeSyncDocuments(tieLocal, tieRemote).favorites[0].deletedAt).toBe(5000);
  });

  it('merges playlists with LWW and tombstones and does not mutate inputs', () => {
    const localPlaylist = makePlaylist({ id: 'pl1', name: 'Local', updatedAt: 2000 });
    const remotePlaylist = makePlaylist({ id: 'pl1', name: 'Remote', updatedAt: 3000 });
    const deletedRemote = makePlaylist({
      id: 'pl2',
      updatedAt: 5000,
      deletedAt: 5000,
    });
    const local = makeDoc({ playlists: [localPlaylist, makePlaylist({ id: 'pl2', updatedAt: 1000 })] });
    const remote = makeDoc({ playlists: [remotePlaylist, deletedRemote] });
    const snapshot = JSON.stringify(local);
    const merged = mergeSyncDocuments(local, remote);
    expect(JSON.stringify(local)).toBe(snapshot);
    const pl1 = merged.playlists.find((p) => p.id === 'pl1');
    expect(pl1?.name).toBe('Remote');
    expect(pl1?.updatedAt).toBe(3000);
    const pl2 = merged.playlists.find((p) => p.id === 'pl2');
    expect(pl2?.deletedAt).toBe(5000);
  });

  it('handles null remote and converts UnifiedTrack metadata only (no audio)', () => {
    const track: UnifiedTrack = {
      canonicalKey: '晴天|周杰伦',
      meta: {
        title: '晴天',
        artists: ['周杰伦'],
        album: '叶惠美',
        durationMs: 269_000,
        coverUrl: 'https://img/c.jpg',
      },
      primaryBinding: {
        providerId: 'netease',
        sourceTrackId: 'n1',
        quality: '320k',
        playUrl: 'https://cdn/secret-audio.mp3',
      },
      bindings: [
        {
          providerId: 'netease',
          sourceTrackId: 'n1',
          quality: '320k',
          playUrl: 'https://cdn/secret-audio.mp3',
        },
        {
          providerId: 'bilibili',
          sourceTrackId: 'b1',
          quality: '128k',
        },
      ],
    };
    const record = toSyncTrackRecord(track, { addedAt: 100, updatedAt: 200 });
    expect(record.primarySource).toEqual({
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
    });
    expect(record.fallbackSources).toEqual([
      { providerId: 'bilibili', sourceTrackId: 'b1', quality: '128k' },
    ]);
    expect(JSON.stringify(record)).not.toContain('playUrl');
    expect(JSON.stringify(record)).not.toContain('secret-audio');

    const local = makeDoc({ favorites: [record] });
    const merged = mergeSyncDocuments(local, null);
    expect(merged.favorites).toEqual([record]);
  });
});

describe('WebDavClient', () => {
  it('encodes base64 credentials for Basic Auth', () => {
    expect(encodeBase64('user:pass')).toBe('dXNlcjpwYXNz');
    expect(encodeBase64('混合:密码')).toMatch(/^[A-Za-z0-9+/=]+$/);
  });

  it('performs MKCOL/GET/PUT with Basic Auth, paths and ETag preconditions', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const files = new Map<string, { content: string; etag: string }>();
    let etagCounter = 1;

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, body: typeof init?.body === 'string' ? init.body : undefined });
      expect(headers.Authorization).toBe(`Basic ${encodeBase64('alice:secret')}`);

      if (method === 'PROPFIND') {
        return new Response('', { status: 207 });
      }
      if (method === 'MKCOL') {
        return new Response('', { status: 201 });
      }
      const key = new URL(url).pathname;
      if (method === 'GET') {
        const file = files.get(key);
        if (!file) return new Response('', { status: 404 });
        return new Response(file.content, {
          status: 200,
          headers: { ETag: file.etag },
        });
      }
      if (method === 'PUT') {
        const existing = files.get(key);
        if (headers['If-Match'] && existing?.etag !== headers['If-Match']) {
          return new Response('', { status: 412 });
        }
        if (headers['If-None-Match'] === '*' && existing) {
          return new Response('', { status: 412 });
        }
        const etag = `"etag-${etagCounter++}"`;
        files.set(key, { content: String(init?.body ?? ''), etag });
        return new Response('', { status: 201, headers: { ETag: etag } });
      }
      return new Response('', { status: 405 });
    }) as typeof fetch;

    const client = new WebDavClient({
      baseUrl: 'https://dav.example.com/remote.php/dav/files/alice/',
      username: 'alice',
      password: 'secret',
      fetchImpl,
    });

    expect(await client.testConnection()).toBe(true);
    expect(calls[0]).toMatchObject({ method: 'PROPFIND' });

    await client.ensureCollection('/MixWave/Sub');
    expect(calls.filter((c) => c.method === 'MKCOL').map((c) => new URL(c.url).pathname)).toEqual([
      '/remote.php/dav/files/alice/MixWave',
      '/remote.php/dav/files/alice/MixWave/Sub',
    ]);

    expect(await client.getFile('/MixWave/library.v1.json')).toBeNull();
    const put = await client.putFile('/MixWave/library.v1.json', '{"a":1}', {
      ifNoneMatch: '*',
    });
    expect(put.ok).toBe(true);
    expect(put.etag).toBe('"etag-1"');

    const got = await client.getFile('/MixWave/library.v1.json');
    expect(got?.content).toBe('{"a":1}');
    expect(got?.etag).toBe('"etag-1"');

    const conflict = await client.putFile('/MixWave/library.v1.json', '{"a":2}', {
      ifMatch: '"wrong-etag"',
    });
    expect(conflict).toMatchObject({ ok: false, status: 412, conflict: true });

    const updated = await client.putFile('/MixWave/library.v1.json', '{"a":3}', {
      ifMatch: '"etag-1"',
    });
    expect(updated.ok).toBe(true);
    expect(updated.etag).toBe('"etag-2"');
    const putCalls = calls.filter((c) => c.method === 'PUT');
    expect(putCalls[0].headers['If-None-Match']).toBe('*');
    expect(putCalls[1].headers['If-Match']).toBe('"wrong-etag"');
    expect(putCalls[2].headers['If-Match']).toBe('"etag-1"');
  });

  it('throws WebDavError on non-404 GET errors', async () => {
    const client = new WebDavClient({
      baseUrl: 'https://dav.example.com',
      username: 'u',
      password: 'p',
      fetchImpl: (async () => new Response('', { status: 500 })) as typeof fetch,
    });
    await expect(client.getFile('/x.json')).rejects.toBeInstanceOf(WebDavError);
  });
});

describe('SyncManager end-to-end with mock WebDAV HTTP', () => {
  function createMockServer() {
    const files = new Map<string, { content: string; etag: string }>();
    const collections = new Set<string>();
    const log: Array<{ method: string; path: string; headers: Record<string, string>; body?: string }> = [];
    let etagCounter = 0;
    let failNextPutOnce = false;

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = typeof init?.body === 'string' ? init.body : undefined;
      log.push({ method, path, headers, body });

      if (method === 'MKCOL') {
        if (collections.has(path)) return new Response('', { status: 405 });
        collections.add(path);
        return new Response('', { status: 201 });
      }
      if (method === 'GET') {
        const file = files.get(path);
        if (!file) return new Response('', { status: 404 });
        return new Response(file.content, { status: 200, headers: { ETag: file.etag } });
      }
      if (method === 'PUT') {
        if (failNextPutOnce) {
          failNextPutOnce = false;
          return new Response('', { status: 412 });
        }
        const existing = files.get(path);
        if (headers['If-Match'] && existing?.etag !== headers['If-Match']) {
          return new Response('', { status: 412 });
        }
        if (headers['If-None-Match'] === '*' && existing) {
          return new Response('', { status: 412 });
        }
        const etag = `"v${++etagCounter}"`;
        files.set(path, { content: body ?? '', etag });
        return new Response('', { status: 201, headers: { ETag: etag } });
      }
      return new Response('', { status: 405 });
    }) as typeof fetch;

    return {
      files,
      collections,
      log,
      fetchImpl,
      setFailNextPutOnce: (value: boolean) => {
        failNextPutOnce = value;
      },
    };
  }

  it('uploads on first sync, skips PUT when unchanged, and merges remote changes on next sync', async () => {
    const server = createMockServer();
    const client = new WebDavClient({
      baseUrl: 'https://dav.example.com/dav',
      username: 'alice',
      password: 'secret',
      fetchImpl: server.fetchImpl,
    });
    const manager = new SyncManager({
      client,
      deviceId: 'device-a',
      now: () => 10_000,
    });

    const local = makeDoc({
      deviceId: 'device-a',
      updatedAt: 1000,
      favorites: [makeRecord({ canonicalKey: 'k1', updatedAt: 1000 })],
      playlists: [makePlaylist({ id: 'pl1', updatedAt: 1000 })],
    });

    const first = await manager.sync(local);
    expect(first.uploaded).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.remoteExisted).toBe(false);
    expect(first.etag).toBe('"v1"');
    expect(server.collections.has('/dav/MixWave')).toBe(true);
    const firstPut = server.log.find((entry) => entry.method === 'PUT');
    expect(firstPut?.path).toBe('/dav/MixWave/library.v1.json');
    expect(firstPut?.headers['If-None-Match']).toBe('*');
    expect(firstPut?.headers['Content-Type']).toContain('application/json');
    expect(firstPut?.body).not.toContain('audioData');
    expect(JSON.parse(firstPut!.body!).schemaVersion).toBe(1);

    // Second sync with identical local document: no PUT.
    const putCountBefore = server.log.filter((e) => e.method === 'PUT').length;
    const second = await manager.sync(first.document);
    expect(second.uploaded).toBe(false);
    expect(second.changed).toBe(false);
    expect(second.etag).toBe('"v1"');
    expect(server.log.filter((e) => e.method === 'PUT').length).toBe(putCountBefore);

    // Remote gets a new favorite + tombstone from another device.
    const remoteDoc = makeDoc({
      deviceId: 'device-b',
      updatedAt: 9000,
      favorites: [
        makeRecord({ canonicalKey: 'k1', updatedAt: 9000, deletedAt: 9000 }),
        makeRecord({ canonicalKey: 'k2', updatedAt: 9000 }),
      ],
      playlists: [],
    });
    server.files.set('/dav/MixWave/library.v1.json', {
      content: JSON.stringify(remoteDoc),
      etag: '"v-remote"',
    });

    const third = await manager.sync(local);
    expect(third.uploaded).toBe(true);
    expect(third.remoteExisted).toBe(true);
    const lastPut = [...server.log].reverse().find((e) => e.method === 'PUT');
    expect(lastPut?.headers['If-Match']).toBe('"v-remote"');
    const uploadedDoc = JSON.parse(lastPut!.body!) as SyncLibraryDocument;
    const k1 = uploadedDoc.favorites.find((f) => f.canonicalKey === 'k1');
    expect(k1?.deletedAt).toBe(9000);
    expect(uploadedDoc.favorites.find((f) => f.canonicalKey === 'k2')).toBeDefined();
    expect(uploadedDoc.favorites.find((f) => f.canonicalKey === 'k1')).toBeDefined();
  });

  it('retries on ETag 412 conflict and merges latest remote state', async () => {
    const server = createMockServer();
    const client = new WebDavClient({
      baseUrl: 'https://dav.example.com',
      username: 'alice',
      password: 'secret',
      fetchImpl: server.fetchImpl,
    });
    const manager = new SyncManager({ client, deviceId: 'device-a', now: () => 20_000 });

    const remoteDoc = makeDoc({
      deviceId: 'device-b',
      updatedAt: 5000,
      favorites: [makeRecord({ canonicalKey: 'remote-track', updatedAt: 5000 })],
    });
    server.files.set('/MixWave/library.v1.json', {
      content: JSON.stringify(remoteDoc),
      etag: '"v-old"',
    });
    server.setFailNextPutOnce(true);

    const local = makeDoc({
      deviceId: 'device-a',
      updatedAt: 6000,
      favorites: [makeRecord({ canonicalKey: 'local-track', updatedAt: 6000 })],
    });
    const result = await manager.sync(local);
    expect(result.conflicts).toBe(1);
    expect(result.uploaded).toBe(true);
    expect(result.document.favorites.map((f) => f.canonicalKey)).toEqual([
      'local-track',
      'remote-track',
    ]);
    const puts = server.log.filter((e) => e.method === 'PUT');
    expect(puts).toHaveLength(2);
    expect(puts[0].headers['If-Match']).toBe('"v-old"');
  });

  it('rejects corrupted or unsupported remote documents', async () => {
    const server = createMockServer();
    const client = new WebDavClient({
      baseUrl: 'https://dav.example.com',
      username: 'alice',
      password: 'secret',
      fetchImpl: server.fetchImpl,
    });
    const manager = new SyncManager({ client, deviceId: 'device-a' });
    server.files.set('/MixWave/library.v1.json', {
      content: JSON.stringify({ schemaVersion: 99, favorites: [], playlists: [] }),
      etag: '"bad"',
    });
    await expect(manager.sync(makeDoc())).rejects.toBeInstanceOf(WebDavError);

    server.files.set('/MixWave/library.v1.json', {
      content: 'not-json',
      etag: '"bad2"',
    });
    await expect(manager.sync(makeDoc())).rejects.toBeInstanceOf(WebDavError);
  });

  it('merges recentTracks history newest-first with LWW and caps at 50 entries', () => {
    const localRecent = [
      makeRecord({ canonicalKey: 'song-a', title: 'Song A', updatedAt: 2000, addedAt: 2000 }),
      makeRecord({ canonicalKey: 'song-b', title: 'Song B', updatedAt: 4000, addedAt: 4000 }),
    ];
    const remoteRecent = [
      makeRecord({ canonicalKey: 'song-a', title: 'Song A Newer', updatedAt: 5000, addedAt: 5000 }),
      makeRecord({ canonicalKey: 'song-c', title: 'Song C', updatedAt: 3000, addedAt: 3000 }),
    ];
    const merged = mergeSyncDocuments(
      makeDoc({ recentTracks: localRecent }),
      makeDoc({ deviceId: 'device-b', recentTracks: remoteRecent }),
    );
    expect(merged.recentTracks?.map((r) => r.canonicalKey)).toEqual([
      'song-a',
      'song-b',
      'song-c',
    ]);
    expect(merged.recentTracks?.[0].title).toBe('Song A Newer');
    expect(merged.recentTracks?.[0].updatedAt).toBe(5000);

    // Cap at 50 most recently played entries
    const manyLocal = Array.from({ length: 40 }, (_, i) =>
      makeRecord({ canonicalKey: `local-${i}`, updatedAt: 1000 + i, addedAt: 1000 + i }),
    );
    const manyRemote = Array.from({ length: 40 }, (_, i) =>
      makeRecord({ canonicalKey: `remote-${i}`, updatedAt: 2000 + i, addedAt: 2000 + i }),
    );
    const capped = mergeSyncDocuments(
      makeDoc({ recentTracks: manyLocal }),
      makeDoc({ deviceId: 'device-b', recentTracks: manyRemote }),
    );
    expect(capped.recentTracks).toHaveLength(50);
    expect(capped.recentTracks?.[0].canonicalKey).toBe('remote-39');
    expect(capped.recentTracks?.[49].canonicalKey).toBe('local-30');
  });

  it('syncs recent playback history, custom covers and playlist tracks via libraryStore + SyncManager', async () => {
    useLibraryStore.getState().reset();
    const server = createMockServer();
    const client = new WebDavClient({
      baseUrl: 'https://dav.example.com',
      username: 'alice',
      password: 'secret',
      fetchImpl: server.fetchImpl,
    });

    const trackA: UnifiedTrack = {
      canonicalKey: '晴天|周杰伦',
      meta: {
        title: '晴天',
        artists: ['周杰伦'],
        durationMs: 269_000,
        coverUrl: 'https://img/qingtian.jpg',
      },
      primaryBinding: { providerId: 'kuwo', sourceTrackId: '101', quality: '320k' },
      bindings: [{ providerId: 'kuwo', sourceTrackId: '101', quality: '320k' }],
    };
    const trackB: UnifiedTrack = {
      canonicalKey: '十年|陈奕迅',
      meta: {
        title: '十年',
        artists: ['陈奕迅'],
        durationMs: 205_000,
        coverUrl: 'https://img/shinian.jpg',
      },
      primaryBinding: { providerId: 'kuwo', sourceTrackId: '202', quality: '320k' },
      bindings: [{ providerId: 'kuwo', sourceTrackId: '202', quality: '320k' }],
    };

    // Device A records recent history, custom favorites cover, and a playlist containing a non-favorite track.
    useLibraryStore.getState().recordRecent(trackA, 10_000);
    useLibraryStore.getState().recordRecent(trackB, 20_000);
    useLibraryStore.getState().setFavoritesCover('https://img/fav-cover.jpg');
    const pl = useLibraryStore.getState().importPlaylist('通勤清单', [trackB]);
    useLibraryStore.getState().setPlaylistCover(pl.id, 'https://img/pl-cover.jpg');

    const managerA = new SyncManager({ client, deviceId: 'device-a', now: () => 25_000 });
    const resA = await managerA.sync(useLibraryStore.getState().exportSyncDocument('device-a', 25_000));
    expect(resA.uploaded).toBe(true);
    expect(resA.document.recentTracks?.map((r) => r.canonicalKey)).toEqual([
      '十年|陈奕迅',
      '晴天|周杰伦',
    ]);

    // Device B starts empty, syncs from WebDAV, and restores history + covers + playlist tracks.
    useLibraryStore.getState().reset();
    const managerB = new SyncManager({ client, deviceId: 'device-b', now: () => 26_000 });
    const resB = await managerB.sync(useLibraryStore.getState().exportSyncDocument('device-b', 26_000));
    useLibraryStore.getState().applySyncDocument(resB.document);

    const stateB = useLibraryStore.getState();
    expect(stateB.recentTracks.map((t) => t.canonicalKey)).toEqual([
      '十年|陈奕迅',
      '晴天|周杰伦',
    ]);
    expect(stateB.recentPlayedAt['十年|陈奕迅']).toBe(20_000);
    expect(stateB.favoritesCoverUrl).toBe('https://img/fav-cover.jpg');
    expect(stateB.playlists).toHaveLength(1);
    expect(stateB.playlists[0].coverUrl).toBe('https://img/pl-cover.jpg');
    expect(stateB.playlists[0].tracks.map((t) => t.canonicalKey)).toEqual(['十年|陈奕迅']);
    useLibraryStore.getState().reset();
  });
});
