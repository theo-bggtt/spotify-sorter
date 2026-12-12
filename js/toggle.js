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
      if (wasMember) await spotify.removeFromPlaylist(api, playlistId, uri);
      else await spotify.addToPlaylist(api, playlistId, uri);
      // Re-assert the state: this marks the playlist as edited *now*, so a
      // library load that was fetching during the request knows to refetch.
      library.setMember(playlistId, uri, !wasMember);
    } catch (err) {
      await recover(err, playlistId, uri, wasMember);
      pending.delete(k);
      onChange();
      onError(err, { playlistId, uri, wasMember });
      return;
    }
    pending.delete(k);
    onChange();
  }

  // A 4xx means Spotify refused: nothing changed, restore the previous state.
  // Anything else (lost connection, 5xx) is ambiguous: the edit may have been
  // applied. Rolling back blindly would invite a duplicate on retry, so ask.
  async function recover(err, playlistId, uri, wasMember) {
    const refused = err?.status >= 400 && err?.status < 500;
    if (!refused) {
      try {
        await library.refreshPlaylist(playlistId);
        return;
      } catch {
        // Still unreachable: fall through to the previous known state.
      }
    }
    library.setMember(playlistId, uri, wasMember);
  }

  return { toggle, isPending: (playlistId, uri) => pending.has(key(playlistId, uri)) };
}
