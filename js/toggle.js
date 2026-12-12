// Optimistic add/remove of the playing track in a playlist.

const isTrackUri = (uri) => typeof uri === 'string' && uri.startsWith('spotify:track:');

export function createToggler({ api, library, spotify, onChange, onError }) {
  const pending = new Set();
  const key = (playlistId, uri) => `${playlistId}\n${uri}`;

  async function toggle(playlistId, uri) {
    if (!isTrackUri(uri)) return;
    const k = key(playlistId, uri);
    if (pending.has(k)) return;

    const wasMember = library.has(playlistId, uri);
    pending.add(k);
    library.setMember(playlistId, uri, !wasMember);
    onChange();

    try {
      const result = wasMember
        ? await spotify.removeFromPlaylist(api, playlistId, uri)
        : await spotify.addToPlaylist(api, playlistId, uri);
      pending.delete(k);
      library.confirmSnapshot(playlistId, result?.snapshot_id);
      onChange();
    } catch (err) {
      pending.delete(k);
      library.setMember(playlistId, uri, wasMember);
      onChange();
      onError(err, { playlistId, uri, wasMember });
    }
  }

  return { toggle, isPending: (playlistId, uri) => pending.has(key(playlistId, uri)) };
}
