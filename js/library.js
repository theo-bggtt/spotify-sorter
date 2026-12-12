// Membership index: which track URIs are in which editable playlist.
// Spotify has no "is this track in this playlist" endpoint, so we load
// playlist contents once and keep them in memory, with a best-effort cache.

const CACHE_PREFIX = 'ss.lib.';
const CONCURRENCY = 4;

export function createLibrary({ api, storage, spotify }) {
  const members = new Map(); // playlistId -> Set<uri>
  let edits = 0; // bumped on every local change, so load() can tell it raced with one
  const library = {
    playlists: [],
    load,
    has: (playlistId, uri) => members.get(playlistId)?.has(uri) ?? false,
    setMember,
    refreshPlaylist,
    unsortedLiked: (likedUris) =>
      likedUris.filter((uri) => ![...members.values()].some((set) => set.has(uri))),
  };

  function readCache(id) {
    try {
      return JSON.parse(storage.getItem(CACHE_PREFIX + id));
    } catch {
      return null;
    }
  }

  function writeCache(id, snapshot_id) {
    try {
      storage.setItem(CACHE_PREFIX + id, JSON.stringify({ snapshot_id, uris: [...members.get(id)] }));
    } catch {
      // Quota exceeded or storage unavailable: the cache is optional.
    }
  }

  function pruneCache(keepIds) {
    const stale = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(CACHE_PREFIX) && !keepIds.has(key.slice(CACHE_PREFIX.length))) stale.push(key);
    }
    for (const key of stale) storage.removeItem(key);
  }

  async function load(onProgress = () => {}) {
    // If the user edits a playlist while we are fetching, what we fetched may
    // predate that edit. Fetch again rather than overwrite a newer truth.
    for (let attempt = 1; ; attempt++) {
      const editsAtStart = edits;
      const result = await fetchAll(onProgress);
      const raced = edits !== editsAtStart;
      if (raced && attempt < 3) continue;
      commit(result, raced);
      return;
    }
  }

  async function fetchAll(onProgress) {
    const [me, all] = await Promise.all([spotify.getMe(api), spotify.getMyPlaylists(api)]);
    const editable = all
      .filter((p) => p && (p.owner?.id === me.id || p.collaborative))
      .map((p) => ({
        id: p.id,
        name: p.name,
        uri: p.uri,
        snapshot_id: p.snapshot_id,
        image: p.images?.[0]?.url ?? null,
        total: p.items?.total ?? p.tracks?.total ?? 0,
      }));

    const loaded = new Map();
    const forbidden = new Set();
    let done = 0;
    const queue = [...editable];

    async function worker() {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const cached = readCache(p.id);
        if (cached?.snapshot_id && cached.snapshot_id === p.snapshot_id && Array.isArray(cached.uris)) {
          loaded.set(p.id, { uris: cached.uris, fresh: false });
        } else {
          try {
            loaded.set(p.id, { uris: await spotify.getPlaylistUris(api, p.id), fresh: true });
          } catch (err) {
            if (err?.status !== 403 && err?.status !== 404) throw err;
            forbidden.add(p.id);
          }
        }
        onProgress(++done, editable.length);
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (editable.length === 0) onProgress(0, 0);
    return { playlists: editable.filter((p) => !forbidden.has(p.id)), loaded };
  }

  function commit({ playlists, loaded }, raced) {
    members.clear();
    library.playlists = playlists;
    for (const p of playlists) {
      const { uris, fresh } = loaded.get(p.id);
      members.set(p.id, new Set(uris));
      // After a race we cannot vouch that these URIs match this snapshot.
      if (raced) writeCache(p.id, null);
      else if (fresh) writeCache(p.id, p.snapshot_id);
    }
    pruneCache(new Set(playlists.map((p) => p.id)));
  }

  function setMember(playlistId, uri, member) {
    const set = members.get(playlistId);
    if (!set) return;
    if (member) set.add(uri);
    else set.delete(uri);
    edits++;
    // Our edit changed the playlist's snapshot on Spotify's side, so the
    // cached snapshot no longer identifies it: force a refetch next load.
    writeCache(playlistId, null);
  }

  // Re-reads one playlist from Spotify. Used when we cannot know whether an
  // edit went through (lost response), so we ask instead of guessing.
  async function refreshPlaylist(playlistId) {
    const uris = await spotify.getPlaylistUris(api, playlistId);
    if (!members.has(playlistId)) return;
    members.set(playlistId, new Set(uris));
    edits++;
    writeCache(playlistId, null);
  }

  return library;
}
