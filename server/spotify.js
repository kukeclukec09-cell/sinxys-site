// Reads public info about a Spotify song (title, artists, length, cover).
//
// Spotify's own audio is DRM-protected, so this site never downloads from
// Spotify. It only reads the song's public details, then the downloader finds
// the same song on YouTube and saves that audio (see downloader.js).
//
// No Spotify account or API key is needed. The info comes from the public
// embed page, with the normal song page as a backup.

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 15_000;

export class SpotifyError extends Error {
  constructor(message, detail = null, status = 502, code = 'spotify_failed') {
    super(message);
    this.name = 'SpotifyError';
    this.detail = detail;
    this.status = status;
    this.code = code;
  }
}

export function decodeEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function getText(url) {
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new SpotifyError('We could not reach Spotify.', 'Try again in a moment.', 502, 'spotify_unreachable');
  }
  if (response.status === 404) {
    throw new SpotifyError('That Spotify song is not available.', 'Check the link and try again.', 422, 'unavailable');
  }
  if (!response.ok) {
    throw new SpotifyError('Spotify did not answer that link.', 'Try again in a moment.', 502, 'spotify_failed');
  }
  return { text: await response.text(), finalUrl: response.url };
}

// Follows a spotify.link short link and returns the song id behind it.
export async function resolveShortLink(url) {
  const { finalUrl } = await getText(url);
  let parsed;
  try {
    parsed = new URL(finalUrl);
  } catch {
    parsed = null;
  }
  if (!parsed || parsed.hostname !== 'open.spotify.com') {
    throw new SpotifyError('That Spotify link is not supported.', 'Paste a link to a single song.', 400, 'bad_url');
  }
  const match = parsed.pathname.match(/\/track\/([A-Za-z0-9]{22})/);
  if (!match) {
    throw new SpotifyError('Paste a single Spotify song link.', 'Albums, playlists, and artist pages are not supported yet.', 400, 'not_single');
  }
  return match[1];
}

function findTrackEntity(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return null;
  if (
    Array.isArray(node.artists) &&
    node.artists.some((artist) => artist && typeof artist.name === 'string') &&
    (typeof node.name === 'string' || typeof node.title === 'string')
  ) {
    return node;
  }
  const values = Array.isArray(node) ? node : Object.values(node);
  for (const value of values) {
    const found = findTrackEntity(value, depth + 1);
    if (found) return found;
  }
  return null;
}

function biggestImage(sources) {
  if (!Array.isArray(sources)) return null;
  const valid = sources.filter((source) => source && typeof source.url === 'string' && /^https:\/\//i.test(source.url));
  valid.sort((a, b) => (Number(b.width) || 0) - (Number(a.width) || 0));
  return valid[0]?.url || null;
}

export function parseEmbedPage(html) {
  const match = String(html || '').match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  let data;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return null;
  }
  const entity = findTrackEntity(data);
  if (!entity) return null;

  const artists = entity.artists.map((artist) => String(artist.name || '').trim()).filter(Boolean);
  const title = String(entity.name || entity.title || '').trim();
  if (!title || !artists.length) return null;

  // The embed reports the length in milliseconds.
  const rawDuration = Number(entity.duration ?? entity.duration_ms ?? entity.durationMs);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration > 10_000 ? rawDuration / 1000 : rawDuration) : null;

  const cover =
    biggestImage(entity.coverArt?.sources) ||
    biggestImage(entity.visualIdentity?.image) ||
    biggestImage(entity.album?.images) ||
    null;

  return { title, artists, duration, cover, album: typeof entity.album?.name === 'string' ? entity.album.name : null };
}

function metaContent(html, property) {
  const pattern = new RegExp(`<meta[^>]+(?:property|name)="${property}"[^>]*content="([^"]*)"`, 'i');
  const alt = new RegExp(`<meta[^>]+content="([^"]*)"[^>]*(?:property|name)="${property}"`, 'i');
  const found = String(html || '').match(pattern) || String(html || '').match(alt);
  return found ? decodeEntities(found[1]).trim() : null;
}

export function parseTrackPage(html) {
  const source = String(html || '');
  const titleTag = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleTag ? decodeEntities(titleTag[1]).trim() : '';
  // "Song name - song and lyrics by Artist | Spotify"
  const parts = pageTitle.match(/^(.*?)\s+-\s+(?:song|single)(?:\s+and\s+lyrics)?\s+by\s+(.*?)\s*\|\s*Spotify$/i);

  let title = parts ? parts[1].trim() : metaContent(source, 'og:title');
  let artistText = parts ? parts[2].trim() : null;

  if (!artistText) {
    const description = metaContent(source, 'og:description') || '';
    const pieces = description
      .split('·')
      .map((piece) => piece.trim())
      .filter((piece) => piece && !/^\d{4}$/.test(piece) && !/^song$/i.test(piece));
    artistText = pieces.find((piece) => piece.toLowerCase() !== String(title || '').toLowerCase()) || null;
  }
  if (!title || !artistText) return null;

  const artists = artistText
    .split(/\s*(?:,|&|\band\b)\s*/i)
    .map((name) => name.trim())
    .filter(Boolean);
  const durationRaw = Number(metaContent(source, 'music:duration'));
  const cover = metaContent(source, 'og:image');

  return {
    title,
    artists: artists.length ? artists : [artistText],
    duration: Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : null,
    cover: cover && /^https:\/\//i.test(cover) ? cover : null,
    album: null,
  };
}

export async function fetchSpotifyTrack(id) {
  if (!/^[A-Za-z0-9]{22}$/.test(String(id || ''))) {
    throw new SpotifyError('Paste a single Spotify song link.', 'Albums, playlists, and artist pages are not supported yet.', 400, 'not_single');
  }

  let track = null;
  let firstError = null;

  try {
    const { text } = await getText(`https://open.spotify.com/embed/track/${id}`);
    track = parseEmbedPage(text);
  } catch (error) {
    if (error.code === 'unavailable') throw error;
    firstError = error;
  }

  if (!track) {
    try {
      const { text } = await getText(`https://open.spotify.com/track/${id}`);
      track = parseTrackPage(text);
    } catch (error) {
      throw error.code === 'unavailable' ? error : firstError || error;
    }
  }

  if (!track) {
    throw new SpotifyError(
      'We could not read that Spotify song.',
      'Make sure it is a public song link and try again.',
      502,
      'spotify_unreadable',
    );
  }

  return {
    id,
    title: track.title.slice(0, 200),
    artists: track.artists.slice(0, 6),
    artist: track.artists.slice(0, 6).join(', ').slice(0, 200),
    duration: track.duration,
    cover: track.cover,
    album: track.album,
  };
}
