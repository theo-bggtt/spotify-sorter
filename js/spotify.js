// One function per Spotify Web API endpoint the app uses.
// Playlist endpoints are the /items family (the /tracks ones were removed in Feb 2026).

const ITEM_FIELDS = 'next,items(item(uri),track(uri))';

const entryUri = (entry) => (entry?.item ?? entry?.track)?.uri;

export const getMe = (api) => api.request('GET', '/me');

export const getMyPlaylists = (api) => api.getAll('/me/playlists', { limit: 50 });

export async function getPlaylistUris(api, playlistId) {
  const path = `/playlists/${encodeURIComponent(playlistId)}/items`;
  let entries = await api.getAll(path, { limit: 100, fields: ITEM_FIELDS });
  // If the fields filter ever stops matching the response shape we would get
  // entries with no URI and wrongly show every track as absent. Refetch in full.
  if (entries.length > 0 && !entries.some(entryUri)) {
    entries = await api.getAll(path, { limit: 100 });
  }
  return entries.map(entryUri).filter(Boolean);
}

export async function getLikedUris(api, max = 500) {
  const uris = [];
  let page = await api.request('GET', '/me/tracks', { query: { limit: 50 } });
  for (;;) {
    for (const entry of page?.items ?? []) {
      if (entry?.track?.uri && uris.length < max) uris.push(entry.track.uri);
    }
    if (uris.length >= max || !page?.next) return uris;
    page = await api.request('GET', page.next);
  }
}

export const addToPlaylist = (api, playlistId, uri) =>
  api.request('POST', `/playlists/${encodeURIComponent(playlistId)}/items`, { body: { uris: [uri] } });

export const removeFromPlaylist = (api, playlistId, uri) =>
  api.request('DELETE', `/playlists/${encodeURIComponent(playlistId)}/items`, { body: { items: [{ uri }] } });

export const getPlayback = (api) =>
  api.request('GET', '/me/player', { query: { additional_types: 'track,episode' } });

export const play = (api, body = undefined) => api.request('PUT', '/me/player/play', { body });
export const pause = (api) => api.request('PUT', '/me/player/pause');
export const next = (api) => api.request('POST', '/me/player/next');
export const previous = (api) => api.request('POST', '/me/player/previous');
export const seek = (api, positionMs) =>
  api.request('PUT', '/me/player/seek', { query: { position_ms: Math.round(positionMs) } });
