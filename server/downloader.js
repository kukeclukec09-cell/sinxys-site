import './env.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startWarpProxy, restartWarpProxy, warpGeneration, warpProxyUrl, warpStatus } from './warp.js';
import { SpotifyError, fetchSpotifyTrack, resolveShortLink } from './spotify.js';
import { WorkerError, runWorkerTask, workerOnline } from './worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOWNLOAD_ROOT = path.join(os.tmpdir(), 'sinxy-downloads');
const PROBE_TIMEOUT_MS = 90_000;
// If no data arrives for this long, the download is restarted on a fresh
// connection instead of waiting for the full timeout.
const STALL_IDLE_MS = Math.max(10_000, Number(process.env.STALL_IDLE_SECONDS || 60) * 1000);
const STALL_FIRST_FAST_MS = Math.max(10_000, Number(process.env.STALL_FIRST_FAST_SECONDS || 90) * 1000);
const STALL_FIRST_NORMAL_MS = Math.max(10_000, Number(process.env.STALL_FIRST_NORMAL_SECONDS || 300) * 1000);
// Also restart when data trickles in far too slowly (under ~50 KB/s for a minute).
const CRAWL_WINDOW_MS = Math.max(5_000, Number(process.env.CRAWL_WINDOW_SECONDS || 60) * 1000);
const CRAWL_MIN_BYTES = Math.floor((CRAWL_WINDOW_MS / 1000) * 50 * 1024);
const DOWNLOAD_TIMEOUT_MS = Math.max(60_000, Number(process.env.DOWNLOAD_TIMEOUT_SECONDS || 1800) * 1000);
const JOB_TTL_MS = Math.max(60_000, Number(process.env.JOB_TTL_MINUTES || 30) * 60_000);
const MAX_ACTIVE = Math.max(1, Number(process.env.MAX_ACTIVE_JOBS || 2));
const MAX_WAITING = 30;
const INFO_TTL_MS = 10 * 60_000;
const PROGRESS_PREFIX = 'SINXY_PROGRESS ';
const VALID_FORMAT_ID = /^[A-Za-z0-9_.-]+$/;
const YT_HOSTS = new Set(['youtube.com', 'youtu.be', 'music.youtube.com', 'youtube-nocookie.com']);
const TIKTOK_SHORT_HOSTS = new Set(['vm.tiktok.com', 'vt.tiktok.com']);
// A YouTube answer is "good enough" once it offers at least this much video
// (short side, so vertical Shorts count too). Below it, other clients get a try.
const GOOD_ENOUGH_SIDE = 1000;

function resolveBinary(envName, localName, fallback) {
  const configured = process.env[envName];
  if (configured) return configured;
  const local = path.join(ROOT, '.tools', localName);
  return fs.existsSync(local) ? local : fallback;
}

const YTDLP = resolveBinary('YTDLP_PATH', 'yt-dlp', 'yt-dlp');
const FFMPEG = resolveBinary('FFMPEG_PATH', 'ffmpeg', 'ffmpeg');
const FFMPEG_LOCATION = FFMPEG.includes(path.sep) ? FFMPEG : null;
const FFPROBE =
  process.env.FFPROBE_PATH || (FFMPEG.includes(path.sep) ? path.join(path.dirname(FFMPEG), 'ffprobe') : 'ffprobe');

const COOKIE_STATUS = { configured: false, source: null, rows: 0, youtube: 0, signedIn: false, valid: false };
const AUTH_COOKIE = /^(SID|HSID|SSID|APISID|SAPISID|LOGIN_INFO|__Secure-1PSID|__Secure-3PSID|__Secure-1PAPISID|__Secure-3PAPISID)$/;

// Browser extensions mark login cookies as "#HttpOnly_<domain>". Those lines
// start with "#" but are real cookies, so they must be counted.
function cookieRows(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .map((line) => (line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line))
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('\t'))
    .filter((parts) => parts.length >= 7);
}

export function readCookieStats(text) {
  const rows = cookieRows(text);
  const ytRows = rows.filter((parts) => /(^|\.)(youtube\.com|google\.com)$/i.test(parts[0].trim()));
  return {
    rows: rows.length,
    youtube: ytRows.length,
    signedIn: ytRows.some((parts) => AUTH_COOKIE.test(parts[5].trim())),
  };
}

// Accepts what people actually paste: tabs turned into spaces, Windows line
// endings, a missing header line, quotes around everything, or the JSON export.
export function normalizeCookies(input) {
  let text = String(input || '').replace(/^\uFEFF/, '').trim();
  if (text.length > 1 && /^["'`]/.test(text) && text[0] === text[text.length - 1]) text = text.slice(1, -1).trim();
  if (!text.includes('\n') && text.includes('\\n')) text = text.replace(/\\n/g, '\n');

  if (/^[[{]/.test(text)) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.cookies) ? parsed.cookies : [];
      text = list
        .filter((cookie) => cookie && cookie.domain && cookie.name)
        .map((cookie) => {
          const domain = String(cookie.domain);
          return [
            `${cookie.httpOnly ? '#HttpOnly_' : ''}${domain}`,
            domain.startsWith('.') ? 'TRUE' : 'FALSE',
            cookie.path || '/',
            cookie.secure ? 'TRUE' : 'FALSE',
            Math.floor(Number(cookie.expirationDate || cookie.expires || 0)) || 0,
            cookie.name,
            cookie.value ?? '',
          ].join('\t');
        })
        .join('\n');
    } catch {
      // Not JSON after all; fall through to the line handling.
    }
  }

  const lines = text.split(/\r?\n/).map((raw) => {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) return null;
    if (line.startsWith('#') && !line.startsWith('#HttpOnly_')) return line;
    if (line.split('\t').length >= 7) return line;
    const tokens = line.trim().split(/\s+/);
    if (tokens.length >= 7) return [...tokens.slice(0, 6), tokens.slice(6).join(' ')].join('\t');
    return line;
  });
  const body = lines.filter((line) => line !== null).join('\n');
  return /^#\s*(Netscape|HTTP Cookie File)/i.test(body) ? body : `# Netscape HTTP Cookie File\n${body}`;
}

// Optional Instagram login. Instagram often refuses servers unless a signed-in
// session is sent: INSTAGRAM_COOKIES_CONTENT (or _B64, or a file path in
// INSTAGRAM_COOKIES), same format as the YouTube cookies.
function resolveInstagramCookies() {
  const direct = String(process.env.INSTAGRAM_COOKIES || '').trim();
  if (direct && fs.existsSync(direct)) return direct;
  let text = String(process.env.INSTAGRAM_COOKIES_CONTENT || '').trim();
  const encoded = String(process.env.INSTAGRAM_COOKIES_B64 || '').trim();
  if (!text && encoded) {
    try {
      text = Buffer.from(encoded, 'base64').toString('utf8').trim();
    } catch {
      text = '';
    }
  }
  if (!text) return null;
  const file = path.join(os.tmpdir(), 'sinxy-instagram-cookies.txt');
  fs.writeFileSync(file, `${normalizeCookies(text)}\n`, { mode: 0o600 });
  return file;
}
const IG_COOKIES = resolveInstagramCookies();
const HAS_IG_COOKIES = Boolean(IG_COOKIES);

function resolveCookies() {
  const raw = String(process.env.YTDLP_COOKIES_CONTENT || '').trim();
  const encoded = String(process.env.YTDLP_COOKIES_B64 || '').trim();
  let text = raw;
  if (!text && encoded) {
    COOKIE_STATUS.configured = true;
    COOKIE_STATUS.source = 'YTDLP_COOKIES_B64';
    try {
      text = Buffer.from(encoded, 'base64').toString('utf8').trim();
    } catch {
      console.warn('[sinxy] YTDLP_COOKIES_B64 is not valid base64.');
      return null;
    }
  }
  if (text) {
    COOKIE_STATUS.configured = true;
    COOKIE_STATUS.source = 'YTDLP_COOKIES_CONTENT';
    text = normalizeCookies(text);
    Object.assign(COOKIE_STATUS, readCookieStats(text));
    const file = path.join(os.tmpdir(), `sinxy-cookies-${process.pid}.txt`);
    try {
      fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`, { mode: 0o600 });
      return file;
    } catch (error) {
      console.warn(`[sinxy] Could not write cookies from env: ${error.message}`);
    }
  }
  const filePath = process.env.YTDLP_COOKIES ? path.resolve(ROOT, process.env.YTDLP_COOKIES) : null;
  if (filePath) {
    COOKIE_STATUS.configured = true;
    COOKIE_STATUS.source = 'YTDLP_COOKIES';
  }
  return filePath;
}

const COOKIES = resolveCookies();
const PROXY = process.env.YTDLP_PROXY || null;
const HAS_COOKIES = Boolean(COOKIES && fs.existsSync(COOKIES));
if (COOKIES && !HAS_COOKIES) {
  console.warn(`[sinxy] YTDLP_COOKIES points to a missing file: ${COOKIES}`);
}
if (HAS_COOKIES && COOKIE_STATUS.rows === 0) {
  try {
    Object.assign(COOKIE_STATUS, readCookieStats(fs.readFileSync(COOKIES, 'utf8')));
  } catch {
    // Leave the stats empty.
  }
}
COOKIE_STATUS.valid = HAS_COOKIES && COOKIE_STATUS.youtube > 0;
console.log(
  `[sinxy] YouTube cookies: ${
    HAS_COOKIES
      ? `loaded from ${COOKIE_STATUS.source} (${COOKIE_STATUS.youtube} YouTube cookie lines, signed in: ${COOKIE_STATUS.signedIn ? 'yes' : 'no'})`
      : COOKIE_STATUS.configured
        ? 'set but the cookie file is missing'
        : 'not set'
  }`,
);

// Warm up the WARP proxy at boot so the first YouTube link is fast.
void startWarpProxy();

export function cookieStatus() {
  return { ...COOKIE_STATUS, warp: warpStatus() };
}

export class UserError extends Error {
  constructor(message, detail = null, status = 400, code = null) {
    super(message);
    this.name = 'UserError';
    this.detail = detail;
    this.status = status;
    this.code = code;
  }
}

export function toPublicError(error) {
  if (error instanceof UserError) {
    return { message: error.message, detail: error.detail || null, code: error.code || null };
  }
  console.error('[sinxy] Unexpected error:', error);
  return {
    message: 'Something went wrong on our side.',
    detail: 'Try again in a moment.',
    code: 'internal',
  };
}

/* ------------------------------------------------------------------ */
/* Link parsing                                                        */
/* ------------------------------------------------------------------ */

export function normalizeUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new UserError('Paste a link first.', 'Copy a YouTube or TikTok video link and drop it in the box.', 400, 'empty');
  }

  const match = raw.trim().match(/https?:\/\/[^\s<>"'`]+/i);
  if (!match) {
    throw new UserError('That does not look like a link.', 'Paste the full YouTube or TikTok URL, starting with https://.', 400, 'bad_url');
  }

  let parsed;
  try {
    parsed = new URL(match[0]);
  } catch {
    throw new UserError('That link is not valid.', 'Check for missing characters and try again.', 400, 'bad_url');
  }

  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new UserError('That link is not supported.', 'Paste a normal YouTube or TikTok video link.', 400, 'bad_url');
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  if (host === 'open.spotify.com') {
    const track = pathname.match(/^\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/([A-Za-z0-9]{22})\/?$/i);
    if (track) {
      return { platform: 'spotify', url: `https://open.spotify.com/track/${track[1]}`, id: track[1] };
    }
    throw new UserError(
      'Paste a single Spotify song link.',
      'Albums, playlists, and artist pages are not supported yet. Open the song and use Share → Copy link.',
      400,
      'not_single',
    );
  }
  if (host === 'spotify.link') {
    const code = pathname.replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9]+$/.test(code)) {
      throw new UserError('That Spotify link is incomplete.', 'Copy it again with Spotify\'s Share button.', 400, 'bad_url');
    }
    return { platform: 'spotify', url: `https://spotify.link/${code}`, id: null };
  }

  const ytHost = host.replace(/^www\./, '');
  if (YT_HOSTS.has(ytHost)) {
    if (ytHost === 'youtu.be') {
      const id = pathname.split('/').filter(Boolean)[0] || '';
      return youtubeTarget(id);
    }
    if (ytHost === 'youtube.com' || ytHost === 'youtube-nocookie.com') {
      if (pathname === '/watch') return youtubeTarget(parsed.searchParams.get('v') || '');
      const parts = pathname.split('/').filter(Boolean);
      if (['shorts', 'embed', 'live', 'v'].includes(parts[0])) return youtubeTarget(parts[1] || '');
    }
    if (ytHost === 'music.youtube.com' && pathname === '/watch') {
      return youtubeTarget(parsed.searchParams.get('v') || '');
    }
    throw new UserError('Paste a single YouTube video link.', 'Channel, playlist, and search links do not point to one video.', 400, 'not_single');
  }

  if (TIKTOK_SHORT_HOSTS.has(host)) {
    const code = pathname.replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9]+$/.test(code)) {
      throw new UserError('That TikTok link is incomplete.', 'Copy it again with TikTok\'s Share button.', 400, 'bad_url');
    }
    return { platform: 'tiktok', url: `https://${host}/${code}/`, id: code };
  }

  const igHost = host.replace(/^(www\.|m\.)/, '');
  if (igHost === 'instagram.com' || igHost === 'instagr.am') {
    const share = pathname.match(/^\/share\/(?:(reel|p)\/)?([A-Za-z0-9_-]{5,40})\/?$/);
    if (share) {
      return { platform: 'instagram', url: `https://www.instagram.com/share/${share[1] ? `${share[1]}/` : ''}${share[2]}/`, id: share[2] };
    }
    const igPath = pathname.replace(/^\/[A-Za-z0-9._]+(?=\/(?:reel|reels|p|tv)\/)/, '');
    const post = igPath.match(/^\/(reel|reels|p|tv)\/([A-Za-z0-9_-]{5,30})\/?$/);
    if (post) {
      const kind = post[1] === 'reels' ? 'reel' : post[1];
      return { platform: 'instagram', url: `https://www.instagram.com/${kind}/${post[2]}/`, id: post[2] };
    }
    throw new UserError(
      'Paste a single Instagram reel or post link.',
      'Profile, story, and highlight links do not point to one post. Open the reel and use Share → Copy link.',
      400,
      'not_single',
    );
  }

  const bareHost = host.replace(/^(www\.|m\.)/, '');
  if (bareHost === 'tiktok.com') {
    const video = pathname.match(/^\/@([^/]+)\/video\/(\d{8,25})\/?$/);
    if (video) {
      return {
        platform: 'tiktok',
        url: `https://www.tiktok.com/@${video[1]}/video/${video[2]}`,
        id: video[2],
      };
    }

    const short = pathname.match(/^\/t\/([A-Za-z0-9]+)\/?$/);
    if (short) {
      return { platform: 'tiktok', url: `https://www.tiktok.com/t/${short[1]}/`, id: short[1] };
    }

    throw new UserError('Paste a single TikTok video link.', 'Profile, hashtag, and search links do not point to one video. Use Share → Copy link on the video.', 400, 'not_single');
  }

  throw new UserError('That link is not from YouTube, TikTok, Instagram, or Spotify.', 'Paste a youtube.com, youtu.be, tiktok.com, instagram.com, or open.spotify.com link.', 400, 'unsupported');
}

function youtubeTarget(id) {
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    throw new UserError('Paste a single YouTube video link.', 'Playlist, channel, and search links do not point to one video.', 400, 'not_single');
  }
  return { platform: 'youtube', url: `https://www.youtube.com/watch?v=${id}`, id };
}

/* ------------------------------------------------------------------ */
/* Process helpers                                                     */
/* ------------------------------------------------------------------ */

function lineReader(callback) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, index);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        buffer = buffer.slice(index + 1);
        callback(line);
      }
    },
    flush() {
      if (!buffer.length) return;
      const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      buffer = '';
      callback(line);
    },
  };
}

function toolError(error) {
  if (error && error.code === 'ENOENT') {
    return new UserError(
      'The media tools are not installed.',
      'Run "npm run setup" in the project folder, then restart the server.',
      503,
      'tools_missing',
    );
  }
  return error;
}

function runTool(command, args, { timeoutMs, onLine, watchdog } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(toolError(error));
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let stalled = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (watchTimer) clearInterval(watchTimer);
      fn(value);
    };

    const watchTimer = watchdog
      ? setInterval(() => {
          if (!settled && watchdog()) {
            stalled = true;
            child.kill('SIGKILL');
          }
        }, 3000)
      : null;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    const out = lineReader((line) => {
      stdout += `${line}\n`;
      if (onLine) onLine(line);
    });
    const err = lineReader((line) => {
      stderr += `${line}\n`;
    });

    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => finish(reject, toolError(error)));
    child.on('close', (code, signal) => {
      out.flush();
      err.flush();
      finish(resolve, { code, signal, timedOut, stalled, stdout, stderr });
    });
  });
}

// YouTube client sets to try, in order. `null` lets yt-dlp pick its own
// current defaults (which change between yt-dlp releases and fit cookies).
// If one client set is refused by YouTube, the next one is tried.
// One access method per attempt. YouTube now cuts off video files from the
// "web" methods unless they carry a special proof-of-origin token (the file
// stops after a few percent or answers 403), while the TV-style methods do not
// need it. Mixing both in one attempt let the web links get picked, so each
// attempt now uses a single method, TV-style ones first.
const YT_CLIENT_SETS = [
  'youtube:player_client=tv_samsung',
  'youtube:player_client=tv',
  'youtube:player_client=tv_downgraded',
  'youtube:player_client=visionos',
  'youtube:player_client=android_vr',
  'youtube:player_client=web_embedded',
  null,
];
const RETRYABLE_CODES = new Set(['bot_check', 'no_formats', 'extract_failed', 'forbidden']);
const ytClientByUrl = new Map();
// The client set that last gave full HD for any video. New links start with it
// instead of re-learning (and re-probing) from scratch every time.
let preferredYtClient;
const recentYtDlpErrors = [];

function noteYtDlpError(clientSet, raw) {
  const line =
    String(raw || '')
      .split('\n')
      .map((item) => item.trim())
      .filter((item) => /^error:|^warning:/i.test(item))
      .slice(-2)
      .join(' | ')
      .slice(0, 300) || String(raw || '').trim().slice(-300);
  recentYtDlpErrors.push({ client: clientSet || 'default', line, at: new Date().toISOString() });
  while (recentYtDlpErrors.length > 8) recentYtDlpErrors.shift();
}

function noteYtDlpNote(clientSet, line) {
  recentYtDlpErrors.push({ client: clientSet || 'default', line: String(line).slice(0, 300), at: new Date().toISOString() });
  while (recentYtDlpErrors.length > 8) recentYtDlpErrors.shift();
}

export function recentToolErrors() {
  return [...recentYtDlpErrors];
}

function clientFor(url) {
  return ytClientByUrl.has(url) ? ytClientByUrl.get(url) : preferredYtClient;
}

function ytArgOrder(preferred) {
  const all = [...YT_CLIENT_SETS];
  const index = all.indexOf(preferred ?? null);
  if (index > 0) {
    all.splice(index, 1);
    all.unshift(preferred);
  }
  return all;
}

// When YouTube refuses the free proxy, a saved signed-in session is the next
// thing to try. After it works once, new requests start with it for a while.
let cookiesFirstUntil = 0;
const canUseCookies = () => HAS_COOKIES && COOKIE_STATUS.valid && COOKIE_STATUS.signedIn;

function baseArgs(platform, ytArg = null, proxy = PROXY, withCookies = false) {
  const args = ['--no-playlist', '--no-warnings', '--color', 'no_color'];
  if (platform === 'youtube') {
    args.push('--js-runtimes', `node:${process.execPath}`);
    if (ytArg) args.push('--extractor-args', ytArg);
  }
  // Cookies are normally skipped when YouTube traffic leaves through the free
  // WARP proxy (they can get the account flagged). They are added only after
  // YouTube refused the proxy on its own.
  const usingAutoWarp = platform === 'youtube' && Boolean(proxy) && !PROXY;
  const wantCookies = !usingAutoWarp || ((withCookies || Date.now() < cookiesFirstUntil) && canUseCookies());
  if (HAS_COOKIES && wantCookies) args.push('--cookies', COOKIES);
  if (platform === 'instagram' && HAS_IG_COOKIES) args.push('--cookies', IG_COOKIES);
  if (proxy) args.push('--proxy', proxy);
  return args;
}

async function proxyFor(platform) {
  if (PROXY) return PROXY;
  if (platform !== 'youtube' && platform !== 'instagram') return null;
  const ready = await startWarpProxy();
  return ready ? warpProxyUrl() : null;
}

function botCheckDetail() {
  const warp = warpStatus();
  if (warp.available && !warp.ready) {
    return `The free proxy that hides this server from YouTube's blocker is not running right now${warp.error ? ` (${warp.error})` : ''}. It retries by itself, so wait about a minute and try again.`;
  }
  if (warp.ready) {
    if (COOKIE_STATUS.configured && !COOKIE_STATUS.valid) {
      return 'YouTube is refusing the free proxy, and the saved cookies could not be read (no youtube.com cookies found). Export the cookies again as a Netscape cookies.txt from youtube.com, paste the whole file into YTDLP_COOKIES_CONTENT, then redeploy.';
    }
    if (COOKIE_STATUS.valid && !COOKIE_STATUS.signedIn) {
      return 'YouTube is refusing the free proxy, and the saved cookies are not from a signed-in session (no login cookies in them). Sign in to YouTube in a private window first, then export the cookies and update YTDLP_COOKIES_CONTENT.';
    }
    if (canUseCookies()) {
      return 'YouTube refused the free proxy and the saved YouTube login. The login has probably expired. Export fresh cookies while signed in, update YTDLP_COOKIES_CONTENT in the server settings, then redeploy.';
    }
    return 'YouTube is refusing the free proxy this server uses, and no working YouTube login is saved. Add fresh cookies from a signed-in YouTube session as YTDLP_COOKIES_CONTENT in the server settings, then redeploy.';
  }
  if (!HAS_COOKIES) {
    return 'YouTube asks this server to prove it is not a robot, and no YouTube cookies are set. Add YTDLP_COOKIES_CONTENT in the server settings (see .env.example), then redeploy.';
  }
  if (!COOKIE_STATUS.valid) {
    return 'The YouTube cookies on the server could not be read. Export a fresh cookies.txt file while signed in to YouTube, put it in YTDLP_COOKIES_CONTENT, then redeploy.';
  }
  if (!COOKIE_STATUS.signedIn) {
    return 'The YouTube cookies on the server are not from a signed-in YouTube session. Export fresh cookies while signed in to YouTube, update YTDLP_COOKIES_CONTENT, then redeploy.';
  }
  return 'The YouTube cookies on the server were refused by YouTube. Export fresh cookies while signed in to YouTube, update YTDLP_COOKIES_CONTENT, then redeploy.';
}

/* ------------------------------------------------------------------ */
/* Errors from yt-dlp                                                  */
/* ------------------------------------------------------------------ */

function parseYtDlpError(raw, platform = null) {
  const text = String(raw || '');
  const lower = text.toLowerCase();
  const firstLine =
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => /^error:/i.test(line)) || text.trim().split('\n').pop() || '';
  const detail = firstLine.replace(/^error:\s*/i, '').replace(/\s+/g, ' ').slice(0, 240) || null;

  if (/http error 403|403: forbidden/.test(lower) && platform !== 'tiktok') {
    return new UserError(
      'YouTube refused to send the video file.',
      'It cut the download off. Press Try again, or pick MP3 or 1080p.',
      502,
      'forbidden',
    );
  }

  if (platform === 'instagram' && /login|log in|log-in|cookies|empty media response|rate-limit|registered users|private|restricted|not available|checkpoint|challenge/.test(lower)) {
    return new UserError(
      'Instagram would not let this server see that post.',
      HAS_IG_COOKIES
        ? 'The saved Instagram login may have expired, or the post is private. Export fresh cookies and update INSTAGRAM_COOKIES_CONTENT.'
        : 'Instagram usually hides posts from servers unless a login is sent. Public reels sometimes work, but if this keeps happening, add a signed-in Instagram session as INSTAGRAM_COOKIES_CONTENT in the server settings.',
      502,
      'instagram_login',
    );
  }

  if (/age.restrict|confirm your age|inappropriate for some users|age-gated/.test(lower)) {
    return new UserError(
      'That video is age-restricted.',
      'This downloader only works with public videos that do not need a sign-in.',
      422,
      'age_restricted',
    );
  }
  if (/sign in to confirm|not a bot|bot check|login required|please sign in|registered users|failed to extract any player response/.test(lower)) {
    return new UserError('YouTube is blocking this server right now.', botCheckDetail(), 502, 'bot_check');
  }
  if (/ip address is blocked|blocked from accessing/.test(lower)) {
    return new UserError(
      platform === 'tiktok' ? 'TikTok blocked this download from the server.' : 'This site blocked the download from the server.',
      'Try again later or use a different link.',
      502,
      'ip_blocked',
    );
  }
  if (/private video|video unavailable|this video is unavailable|has been removed|does not exist|not found|404|no longer available/.test(lower)) {
    return new UserError(
      'That video is not available.',
      'It may be private, deleted, or region-locked. Check the link and try again.',
      422,
      'unavailable',
    );
  }
  if (/members.only|join this channel|paid|purchase|rental/.test(lower)) {
    return new UserError(
      'That video is behind a membership or paywall.',
      'Only free, public videos can be saved.',
      422,
      'paid',
    );
  }
  if (/geo.restrict|not available in your (country|region)|blocked it in your country/.test(lower)) {
    return new UserError(
      'That video is not available from this server.',
      'It may be region-locked. Try another link.',
      422,
      'region_locked',
    );
  }
  if (/live event will begin|premieres in|upcoming|live stream/.test(lower)) {
    return new UserError(
      'That stream has not started yet.',
      'Come back after it has ended and try again.',
      422,
      'upcoming',
    );
  }
  if (/unsupported url|is not a valid url/.test(lower)) {
    return new UserError(
      'That link is not supported.',
      'Paste a single YouTube video or TikTok video link.',
      400,
      'unsupported',
    );
  }
  if (/requested format is not available|no video formats found|no audio formats found/.test(lower)) {
    return new UserError(
      'This clip has no downloadable track for that choice.',
      platform === 'tiktok' ? 'TikTok did not offer a clean file for this post. Try another link.' : 'Try another link or a different format.',
      422,
      'no_formats',
    );
  }
  return new UserError(
    'We could not pull anything from that link.',
    detail || 'Check that the link is public and try again.',
    502,
    'extract_failed',
  );
}

/* ------------------------------------------------------------------ */
/* Media info                                                          */
/* ------------------------------------------------------------------ */

async function fetchInfo(target, { needVideo = true } = {}) {
  let proxy = await proxyFor(target.platform);

  for (let proxyTry = 0; proxyTry < 3; proxyTry += 1) {
    const gen = warpGeneration();
    const candidates = target.platform === 'youtube' ? ytArgOrder(clientFor(target.url)) : [null];
    let lastError = null;
    // YouTube often answers "fine" but only lists a 360p file on some clients.
    // We remember the best answer and keep trying the other clients.
    let bestSoFar = null;

    for (const ytArg of candidates) {
      let result;
      try {
        result = await runTool(YTDLP, [...baseArgs(target.platform, ytArg, proxy, proxyTry >= 1), '--dump-single-json', '--skip-download', target.url], {
          timeoutMs: PROBE_TIMEOUT_MS,
        });
      } catch (error) {
        throw toolError(error);
      }

      if (result.timedOut) {
        throw new UserError('That link took too long to answer.', 'Try again in a moment.', 504, 'timeout');
      }
      if (result.code !== 0) {
        const raw = result.stderr || result.stdout;
        const error = parseYtDlpError(raw, target.platform);
        lastError = error;
        if (target.platform === 'youtube') noteYtDlpError(ytArg, raw);
        if (target.platform === 'youtube' && RETRYABLE_CODES.has(error.code)) {
          console.warn(`[sinxy] yt-dlp info failed (${error.code}) with client set "${ytArg || 'default'}"; trying next.`);
          continue;
        }
        throw error;
      }

      let info;
      try {
        info = JSON.parse(result.stdout.trim());
      } catch {
        throw new UserError('We could not read the info for that link.', 'Try again in a moment.', 502, 'bad_metadata');
      }

      if (!info || typeof info !== 'object') {
        throw new UserError('We could not read the info for that link.', 'Try again in a moment.', 502, 'bad_metadata');
      }
      if (info._type === 'playlist' || Array.isArray(info.entries)) {
        if (target.platform === 'tiktok') {
          throw new UserError(
            'That TikTok post does not hold a single video.',
            'Photo slideshows and profiles are not supported. Paste a video post link.',
            400,
            'not_single',
          );
        }
        throw new UserError(
          'That link points to a playlist, not one video.',
          'Paste the link of a single YouTube video.',
          400,
          'not_single',
        );
      }
      if (info.is_live) {
        throw new UserError('Live streams cannot be saved.', 'Try again once the stream has ended.', 422, 'live');
      }

      if (target.platform === 'youtube') {
        const side = bestVideoSide(info);
        // Audio-only work does not care about video quality, so take the first answer.
        if (needVideo && side < GOOD_ENOUGH_SIDE) {
          noteYtDlpNote(ytArg, `Only offered up to ${side || 'no'}p; trying the next client set.`);
          if (!bestSoFar || side > bestSoFar.side) bestSoFar = { info, ytArg, side };
          continue;
        }
        ytClientByUrl.set(target.url, ytArg);
        if (side >= GOOD_ENOUGH_SIDE) preferredYtClient = ytArg;
        if (proxyTry >= 1 && proxy === warpProxyUrl() && canUseCookies()) cookiesFirstUntil = Date.now() + 30 * 60_000;
      }
      return info;
    }

    if (bestSoFar) {
      // No client offered full HD, so this link may truly top out lower.
      ytClientByUrl.set(target.url, bestSoFar.ytArg);
      return bestSoFar.info;
    }

    if (proxyTry < 2 && target.platform === 'youtube' && proxy === warpProxyUrl() && lastError?.code === 'bot_check') {
      console.warn('[sinxy] WARP exit address was refused; switching to a new one.');
      const fresh = await restartWarpProxy(gen);
      proxy = fresh ? warpProxyUrl() : null;
      continue;
    }

    throw lastError || new UserError('We could not pull anything from that link.', 'Check that the link is public and try again.', 502, 'extract_failed');
  }
}

function getDims(format) {
  let width = Number(format.width) || 0;
  let height = Number(format.height) || 0;
  if ((!width || !height) && typeof format.resolution === 'string') {
    const match = format.resolution.match(/^(\d+)x(\d+)$/);
    if (match) {
      width = width || Number(match[1]);
      height = height || Number(match[2]);
    }
  }
  return { width: width || null, height: height || null };
}

function getShortSide(format) {
  const { width, height } = getDims(format);
  if (width && height) return Math.min(width, height);
  return height || width || 0;
}

function bestVideoSide(info) {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  return Math.max(0, ...formats.filter((format) => format && format.vcodec && format.vcodec !== 'none').map(getShortSide));
}

function qualityLabel(side) {
  if (!side) return null;
  if (side >= 2100) return '4K';
  if (side >= 1400) return '1440p';
  if (side >= 1000) return '1080p';
  if (side >= 680) return '720p';
  return `${Math.round(side)}p`;
}

function isWatermarked(format) {
  const id = String(format.format_id || '');
  const haystack = `${id} ${format.format_note || ''} ${format.format || ''}`;
  return id === 'download' || /watermark|download_addr/i.test(haystack);
}

function cleanVideoFormats(info, platform) {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  return formats.filter((format) => {
    if (!format || typeof format.format_id !== 'string' || !VALID_FORMAT_ID.test(format.format_id)) return false;
    if (!format.vcodec || format.vcodec === 'none') return false;
    if (getShortSide(format) <= 0) return false;
    if (platform === 'tiktok' && isWatermarked(format)) return false;
    return true;
  });
}

export function sanitizeInfo(info, target) {
  let thumbnail = null;
  if (typeof info.thumbnail === 'string' && /^https?:\/\//i.test(info.thumbnail)) {
    thumbnail = info.thumbnail;
  } else if (Array.isArray(info.thumbnails)) {
    const found = [...info.thumbnails].reverse().find((item) => typeof item.url === 'string' && /^https?:\/\//i.test(item.url));
    if (found) thumbnail = found.url;
  }

  const rawTitle = typeof info.title === 'string' && info.title.trim() ? info.title.trim() : 'Untitled clip';
  const rawUploader = [info.uploader, info.channel, info.creator, info.uploader_id].find((value) => typeof value === 'string' && value.trim());
  const durationValue = Number(info.duration);
  const clean = cleanVideoFormats(info, target.platform);
  const bestSide = Math.max(0, ...clean.map(getShortSide));

  return {
    platform: target.platform,
    url: target.url,
    title: rawTitle.slice(0, 300),
    uploader: (rawUploader || 'Unknown creator').trim().slice(0, 120),
    duration: Number.isFinite(durationValue) && durationValue > 0 ? durationValue : null,
    thumbnail,
    bestQuality: bestSide ? qualityLabel(bestSide) : null,
  };
}

const infoCache = new Map();

const inflightInfo = new Map();

// needVideo=false is the quick version for audio-only work: one lookup, no
// hunting for a client that offers full HD. Lookups already running are shared,
// so a lookup started when the link was pasted is reused by the download.
async function infoFor(target, { needVideo = true } = {}) {
  const wantFull = needVideo || target.platform !== 'youtube';
  const cached = infoCache.get(target.url);
  if (cached && cached.expires > Date.now() && (cached.complete || !wantFull)) return cached.info;

  const key = `${target.url}|${wantFull ? 'full' : 'quick'}`;
  if (inflightInfo.has(key)) return inflightInfo.get(key);
  if (!wantFull && inflightInfo.has(`${target.url}|full`)) return inflightInfo.get(`${target.url}|full`);

  const promise = (async () => {
    const gen = warpGeneration();
    const info = await fetchInfo(target, { needVideo: wantFull });
    infoCache.set(target.url, { expires: Date.now() + INFO_TTL_MS, info, complete: wantFull, gen });
    if (infoCache.size > 80) {
      for (const [cacheKey, value] of infoCache) {
        if (value.expires <= Date.now()) infoCache.delete(cacheKey);
      }
    }
    return info;
  })().finally(() => inflightInfo.delete(key));

  inflightInfo.set(key, promise);
  return promise;
}

// Starts a lookup in the background while the person is still choosing options.
// Skipped when the server is busy so it never slows a running download.
function prefetchInfo(target, options) {
  if (activeJobs >= MAX_ACTIVE || workerOnline()) return;
  infoFor(target, options).catch(() => {});
}

/* ---- Instant YouTube preview (no yt-dlp) ---- */
const quickMetaCache = new Map();

async function youtubeQuickMeta(target) {
  const cached = quickMetaCache.get(target.url);
  if (cached && cached.expires > Date.now()) return cached.meta;
  try {
    const response = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(target.url)}`,
      { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36' } },
    );
    if (!response.ok) return null;
    const data = await response.json();
    const title = typeof data.title === 'string' ? data.title.trim() : '';
    if (!title) return null;
    const meta = {
      title: title.slice(0, 300),
      uploader: typeof data.author_name === 'string' && data.author_name.trim() ? data.author_name.trim().slice(0, 120) : 'Unknown creator',
      thumbnail: `https://i.ytimg.com/vi/${target.id}/hqdefault.jpg`,
    };
    quickMetaCache.set(target.url, { expires: Date.now() + INFO_TTL_MS, meta });
    if (quickMetaCache.size > 200) {
      for (const [key, value] of quickMetaCache) {
        if (value.expires <= Date.now()) quickMetaCache.delete(key);
      }
    }
    return meta;
  } catch {
    return null;
  }
}

export async function inspectLink(rawUrl) {
  const target = normalizeUrl(rawUrl);
  if (target.platform === 'spotify') {
    const track = await spotifyTrackFor(target);
    prefetchSpotify(track);
    return {
      platform: 'spotify',
      url: `https://open.spotify.com/track/${track.id}`,
      title: track.title,
      uploader: track.artist,
      duration: track.duration,
      thumbnail: track.cover,
      bestQuality: null,
    };
  }
  if (target.platform === 'youtube') {
    // Instant answer from YouTube's public preview. The slow full lookup then
    // runs in the background while the person picks MP3 / MP4.
    const quick = await youtubeQuickMeta(target);
    if (quick) {
      prefetchInfo(target, { needVideo: true });
      return {
        platform: 'youtube',
        url: target.url,
        title: quick.title,
        uploader: quick.uploader,
        duration: null,
        thumbnail: quick.thumbnail,
        bestQuality: null,
      };
    }
  }
  const info = await infoFor(target);
  return sanitizeInfo(info, target);
}

/* ------------------------------------------------------------------ */
/* Spotify                                                             */
/* ------------------------------------------------------------------ */
// Spotify audio is DRM-protected and is never downloaded from Spotify. We read
// the song's public details, find the same song on YouTube, and save that audio.

const spotifyTrackCache = new Map();
const spotifyMatchCache = new Map();

async function spotifyTrackFor(target) {
  try {
    const id = target.id || (await resolveShortLink(target.url));
    const cached = spotifyTrackCache.get(id);
    if (cached && cached.expires > Date.now()) return cached.track;
    const track = await fetchSpotifyTrack(id);
    spotifyTrackCache.set(id, { expires: Date.now() + INFO_TTL_MS, track });
    if (spotifyTrackCache.size > 80) {
      for (const [key, value] of spotifyTrackCache) {
        if (value.expires <= Date.now()) spotifyTrackCache.delete(key);
      }
    }
    return track;
  } catch (error) {
    if (error instanceof SpotifyError) throw new UserError(error.message, error.detail, error.status, error.code);
    throw error;
  }
}

function normText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function coreTitle(title) {
  return normText(
    String(title || '')
      .replace(/\(.*?\)|\[.*?\]/g, ' ')
      .replace(/\s-\s.*$/, ' ')
      .replace(/\b(feat|ft)\.?\s.*$/i, ' '),
  );
}

const UNWANTED_WORDS = /\b(live|cover|remix|reaction|karaoke|instrumental|slowed|sped up|speed up|nightcore|8d|reverb|tutorial|lesson|piano version|acoustic version|mashup)\b/g;

export function scoreCandidate(track, entry) {
  const entryTitle = normText(entry.title);
  const channel = normText(entry.channel || entry.uploader);
  const wantedTitle = coreTitle(track.title);
  const artists = track.artists.map(normText).filter(Boolean);
  let score = 0;

  if (track.duration && Number(entry.duration) > 0) {
    const diff = Math.abs(Number(entry.duration) - track.duration);
    if (diff <= 2) score += 50;
    else if (diff <= 5) score += 35;
    else if (diff <= 10) score += 15;
    else if (diff > 20) score -= 40;
  }

  if (/ topic$/.test(channel)) score += 30;
  if (artists.some((name) => channel.includes(name))) score += 15;
  if (wantedTitle && entryTitle.includes(wantedTitle)) score += 15;
  if (artists.some((name) => entryTitle.includes(name))) score += 5;

  const spotifyWords = new Set((normText(track.title).match(UNWANTED_WORDS) || []));
  const found = entryTitle.match(UNWANTED_WORDS) || [];
  const extra = found.filter((word) => !spotifyWords.has(word));
  score -= Math.min(extra.length, 2) * 25;

  return score;
}

export function pickBestMatch(track, entries) {
  let best = null;
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || !/^[A-Za-z0-9_-]{6,20}$/.test(entry.id)) continue;
    if (entry.live_status === 'is_live' || entry.live_status === 'is_upcoming') continue;
    const score = scoreCandidate(track, entry);
    if (!best || score > best.score) best = { entry, score };
  }
  return best;
}

const spotifyMatchInflight = new Map();

function findOnYouTube(track) {
  const cached = spotifyMatchCache.get(track.id);
  if (cached && cached.expires > Date.now()) return Promise.resolve(cached.match);
  if (spotifyMatchInflight.has(track.id)) return spotifyMatchInflight.get(track.id);
  const promise = findOnYouTubeNow(track).finally(() => spotifyMatchInflight.delete(track.id));
  spotifyMatchInflight.set(track.id, promise);
  return promise;
}

// Finds the song and looks it up while the person is still on the page.
function prefetchSpotify(track) {
  if (activeJobs >= MAX_ACTIVE) return;
  findOnYouTube(track)
    .then((match) => (workerOnline() ? null : infoFor(match.target, { needVideo: false })))
    .catch(() => {});
}

async function findOnYouTubeNow(track) {

  const query = `${track.artists.slice(0, 2).join(' ')} ${track.title} audio`;
  let proxy = null;
  let entries = null;

  if (workerOnline()) {
    try {
      const result = await runWorkerTask('search', { query }, { claimMs: 20_000, idleMs: 60_000, totalMs: 90_000 });
      if (Array.isArray(result.entries)) entries = result.entries;
    } catch (error) {
      console.warn(`[sinxy] Home worker search failed (${error.code || error.message}); trying the server.`);
    }
  }
  if (!entries) proxy = await proxyFor('youtube');

  for (let attempt = 0; attempt < 3 && !entries; attempt += 1) {
    const gen = warpGeneration();
    const args = baseArgs('youtube', null, proxy, attempt >= 1).filter((arg) => arg !== '--no-playlist');
    const result = await runTool(YTDLP, [...args, '--flat-playlist', '--skip-download', '--dump-single-json', `ytsearch8:${query}`], {
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    if (result.timedOut) {
      throw new UserError('Looking for that song took too long.', 'Try again in a moment.', 504, 'timeout');
    }
    if (result.code !== 0) {
      const raw = result.stderr || result.stdout;
      const error = parseYtDlpError(raw, 'youtube');
      noteYtDlpError(null, raw);
      if (attempt < 2 && error.code === 'bot_check' && proxy === warpProxyUrl()) {
        const fresh = await restartWarpProxy(gen);
        proxy = fresh ? warpProxyUrl() : null;
        continue;
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(result.stdout.trim());
      entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    } catch {
      throw new UserError('We could not read the search results.', 'Try again in a moment.', 502, 'bad_metadata');
    }
  }

  const best = pickBestMatch(track, entries || []);
  if (!best || best.score < 15) {
    throw new UserError(
      'We could not find a clean copy of that song.',
      'Spotify has it, but no good audio match turned up. Try another song.',
      404,
      'no_match',
    );
  }

  const match = { target: youtubeTarget(best.entry.id), title: best.entry.title || null, score: best.score };
  spotifyMatchCache.set(track.id, { expires: Date.now() + INFO_TTL_MS, match });
  return match;
}

async function fetchCover(url, dir) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !/(^|\.)scdn\.co$/i.test(parsed.hostname)) return null;
    const response = await fetch(parsed, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 5 * 1024 * 1024) return null;
    const file = path.join(dir, 'cover.jpg');
    await fsp.writeFile(file, bytes);
    return file;
  } catch {
    return null;
  }
}

// Writes the Spotify title, artist, and cover into the MP3. Never fails the job.
async function tagSpotifyMp3(job, mp3Path, dir, track) {
  try {
    job.status = 'processing';
    job.stage = 'Adding the cover and tags';
    job.progress = Math.max(job.progress, 95);
    const cover = await fetchCover(track.cover, dir);
    const tagged = path.join(dir, 'tagged.mp3');
    const args = ['-i', mp3Path];
    if (cover) args.push('-i', cover);
    args.push('-map', '0:a');
    if (cover) {
      args.push('-map', '1:v', '-c:v', 'copy', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)');
    }
    args.push(
      '-c:a',
      'copy',
      '-map_metadata',
      '-1',
      '-id3v2_version',
      '3',
      '-metadata',
      `title=${cleanMeta(track.title)}`,
      '-metadata',
      `artist=${cleanMeta(track.artist)}`,
      ...(track.album ? ['-metadata', `album=${cleanMeta(track.album)}`] : []),
      tagged,
    );
    await runFfmpeg(args, 120_000);
    await fsp.rename(tagged, mp3Path);
  } catch (error) {
    console.warn(`[sinxy] Could not tag the Spotify MP3: ${error.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* Format selection                                                    */
/* ------------------------------------------------------------------ */

function codecRank(format) {
  const codec = String(format.vcodec || '').toLowerCase();
  if (/^(avc|h264)/.test(codec)) return 3;
  if (/^(vp9|vp09|av01)/.test(codec)) return 2;
  if (/^(hev|h265|hvc)/.test(codec)) return 1;
  return 0;
}

function fpsOf(format) {
  return Number(format.fps) || 0;
}

function bitrateOf(format) {
  return Number(format.tbr) || Number(format.vbr) || Number(format.abr) || 0;
}

function extRank(format, preferred) {
  return format.ext === preferred ? 1 : 0;
}

function compareProgressive(a, b) {
  return (
    getShortSide(b) - getShortSide(a) ||
    fpsOf(b) - fpsOf(a) ||
    extRank(b, 'mp4') - extRank(a, 'mp4') ||
    codecRank(b) - codecRank(a) ||
    bitrateOf(b) - bitrateOf(a)
  );
}

function compareVideo(a, b) {
  return (
    getShortSide(b) - getShortSide(a) ||
    fpsOf(b) - fpsOf(a) ||
    codecRank(b) - codecRank(a) ||
    bitrateOf(b) - bitrateOf(a)
  );
}

function audioRank(format) {
  let score = extRank(format, 'm4a') * 3;
  if (/^mp4a/i.test(String(format.acodec || ''))) score += 2;
  return score;
}

function pickAudio(formats) {
  return (
    [...formats].sort(
      (a, b) =>
        audioRank(b) - audioRank(a) ||
        (Number(b.abr) || Number(b.tbr) || 0) - (Number(a.abr) || Number(a.tbr) || 0) ||
        (Number(b.filesize) || 0) - (Number(a.filesize) || 0),
    )[0] || null
  );
}

function bestOf(formats, target, compare) {
  if (!formats.length) return null;
  const under = formats.filter((format) => getShortSide(format) <= target);
  if (under.length) return [...under].sort(compare)[0] || null;
  const lowest = Math.min(...formats.map(getShortSide).filter(Boolean));
  return [...formats.filter((format) => getShortSide(format) === lowest)].sort(compare)[0] || null;
}

export function selectVideoFormat(info, platform, quality) {
  const target = quality === '1440' ? 1440 : 1080;
  const formats = (Array.isArray(info.formats) ? info.formats : []).filter(
    (format) => format && typeof format.format_id === 'string' && VALID_FORMAT_ID.test(format.format_id),
  );

  const video = formats.filter(
    (format) =>
      format.vcodec &&
      format.vcodec !== 'none' &&
      getShortSide(format) > 0 &&
      (platform !== 'tiktok' || !isWatermarked(format)),
  );

  if (!video.length) {
    if (platform === 'tiktok') {
      throw new UserError(
        'This TikTok post has no clean video.',
        'TikTok only offered a watermarked file or a photo slideshow here. Try another video link.',
        422,
        'no_clean_video',
      );
    }
    throw new UserError('No downloadable video was found at this link.', 'Try another link.', 422, 'no_formats');
  }

  const progressive = video.filter((format) => format.acodec && format.acodec !== 'none');
  const videoOnly = video.filter((format) => !format.acodec || format.acodec === 'none');
  const audioOnly = formats.filter(
    (format) =>
      format.acodec &&
      format.acodec !== 'none' &&
      (!format.vcodec || format.vcodec === 'none') &&
      (platform !== 'tiktok' || !isWatermarked(format)),
  );

  const make = (format, kind, selector, expectedFiles) => {
    const dims = getDims(format);
    const side = getShortSide(format);
    return {
      kind,
      selector,
      expectedFiles,
      width: dims.width,
      height: dims.height,
      shortSide: side,
      label: qualityLabel(side),
      fps: fpsOf(format) || null,
      formatId: format.format_id,
    };
  };

  const mergeWith = (format, audio) =>
    make(
      format,
      'merge',
      audio ? `${format.format_id}+${audio.format_id}` : `${format.format_id}+bestaudio/${format.format_id}`,
      audio ? 2 : 1,
    );

  if (platform === 'tiktok') {
    const progressivePick = bestOf(progressive, target, compareProgressive);
    if (progressivePick) return make(progressivePick, 'progressive', progressivePick.format_id, 1);
    const videoPick = bestOf(videoOnly, target, compareVideo);
    if (videoPick) return mergeWith(videoPick, pickAudio(audioOnly));
    throw new UserError('No downloadable video was found at this link.', 'Try another link.', 422, 'no_formats');
  }

  const progressivePick = bestOf(progressive, target, compareProgressive);
  const videoPick = bestOf(videoOnly, target, compareVideo);
  const audioPick = pickAudio(audioOnly);

  const videoUnder = Boolean(videoPick && getShortSide(videoPick) <= target);
  const progressiveUnder = Boolean(progressivePick && getShortSide(progressivePick) <= target);

  if (videoPick && videoUnder && (!progressiveUnder || getShortSide(videoPick) >= getShortSide(progressivePick))) {
    return mergeWith(videoPick, audioPick);
  }
  if (progressivePick && progressiveUnder) return make(progressivePick, 'progressive', progressivePick.format_id, 1);
  if (videoPick) return mergeWith(videoPick, audioPick);
  if (progressivePick) return make(progressivePick, 'progressive', progressivePick.format_id, 1);

  throw new UserError('No downloadable video was found at this link.', 'Try another link.', 422, 'no_formats');
}

/* ------------------------------------------------------------------ */
/* Jobs                                                               */
/* ------------------------------------------------------------------ */

const jobs = new Map();
const queue = [];
let activeJobs = 0;

export function createJob({ url, mode, quality }) {
  const target = normalizeUrl(url);
  // Spotify songs only come as MP3.
  const finalMode = target.platform === 'spotify' ? 'mp3' : mode;
  if (!['mp3', 'mp4'].includes(finalMode)) {
    throw new UserError('Pick MP3 or MP4.', null, 400, 'bad_mode');
  }
  const wantedQuality = quality === '1440' ? '1440' : '1080';
  const openJobs = [...jobs.values()].filter((job) => !['done', 'error'].includes(job.status)).length;
  if (openJobs >= MAX_WAITING) {
    throw new UserError('The download line is full right now.', 'Wait a minute for a few files to finish, then try again.', 429, 'busy');
  }

  const job = {
    id: crypto.randomUUID(),
    url: target.url,
    platform: target.platform,
    mode: finalMode,
    quality: wantedQuality,
    status: 'queued',
    progress: 0,
    stage: 'In line',
    createdAt: Date.now(),
    finishedAt: null,
    title: null,
    uploader: null,
    files: [],
    error: null,
    actualQuality: null,
    qualityNote: null,
    plan: null,
    _dir: null,
  };

  jobs.set(job.id, job);
  queue.push(job);
  pump();
  return publicJob(job);
}

export function publicJob(job) {
  if (!job) return null;
  const files = job.files.map((file) => ({
    kind: file.kind,
    label: file.label,
    filename: file.filename,
    size: file.size,
  }));

  return {
    id: job.id,
    status: job.status,
    progress: Math.round(Math.max(0, Math.min(100, job.progress || 0))),
    stage: job.stage,
    transfer: job.transfer || null,
    platform: job.platform,
    mode: job.mode,
    quality: job.quality,
    actualQuality: job.actualQuality,
    qualityNote: job.qualityNote,
    title: job.title,
    uploader: job.uploader,
    files,
    error: job.error,
    createdAt: job.createdAt,
  };
}

export function getJob(id) {
  const job = jobs.get(String(id));
  if (!job) {
    throw new UserError('That download is no longer here.', 'Files leave the server after 30 minutes. Start a new download.', 404, 'job_gone');
  }
  return publicJob(job);
}

export function getDownload(id, kind) {
  const job = jobs.get(String(id));
  if (!job) {
    throw new UserError('That download is no longer here.', 'Files leave the server after 30 minutes. Start a new download.', 404, 'job_gone');
  }
  if (job.status === 'error') {
    throw new UserError(job.error?.message || 'That download did not finish.', job.error?.detail || null, 409, 'job_failed');
  }
  if (job.status !== 'done') {
    throw new UserError('That file is still being made.', 'Wait for the progress bar to finish, then try again.', 409, 'not_ready');
  }

  const file = job.files.find((item) => item.kind === kind);
  if (!file) {
    throw new UserError('That file is not part of this download.', null, 404, 'no_file');
  }
  return { type: 'file', filename: file.filename, path: file.path };
}

function pump() {
  while (activeJobs < MAX_ACTIVE && queue.length) {
    const job = queue.shift();
    activeJobs += 1;
    runJob(job)
      .catch((error) => {
        job.status = 'error';
        job.stage = 'Stopped';
        job.error = toPublicError(error);
        job.finishedAt = Date.now();
      })
      .finally(() => {
        activeJobs -= 1;
        armCleanup(job);
        pump();
      });
  }
}

function armCleanup(job) {
  const delay = Math.max(10_000, JOB_TTL_MS - (Date.now() - (job.finishedAt || job.createdAt)));
  const timer = setTimeout(async () => {
    const current = jobs.get(job.id);
    if (!current || !['done', 'error'].includes(current.status)) return;
    jobs.delete(job.id);
    if (current._dir) {
      await fsp.rm(current._dir, { recursive: true, force: true }).catch(() => {});
    }
  }, delay);
  timer.unref?.();
}

function mark(job, label) {
  (job._marks ||= [['start', job.startedAt || Date.now()]]).push([label, Date.now()]);
}

function logTimings(job, outcome) {
  const marks = job._marks || [];
  let prev = job.startedAt || job.createdAt;
  const parts = marks.slice(1).map(([label, at]) => {
    const part = `${label} ${((at - prev) / 1000).toFixed(1)}s`;
    prev = at;
    return part;
  });
  const waited = ((job.startedAt || job.createdAt) - job.createdAt) / 1000;
  let size = '';
  const download = marks.find(([label]) => label === 'download');
  const lookup = marks.find(([label]) => label === 'lookup');
  if (job.bytes && download && lookup) {
    const secs = Math.max(0.1, (download[1] - lookup[1]) / 1000);
    size = `, pulled ${(job.bytes / 1048576).toFixed(1)} MB at ${(job.bytes / 1048576 / secs).toFixed(2)} MB/s`;
  }
  console.log(
    `[sinxy] job ${job.id.slice(0, 8)} ${job.platform}/${job.mode} ${outcome}: waited ${waited.toFixed(1)}s, ${parts.join(', ')}${size}, total ${((Date.now() - job.createdAt) / 1000).toFixed(1)}s`,
  );
}

async function runJob(job) {
  job.startedAt = Date.now();
  try {
    await executeJob(job);
    mark(job, 'finish');
    logTimings(job, 'done');
    job.status = 'done';
    job.stage = 'Ready to save';
    job.progress = 100;
    job.finishedAt = Date.now();
  } catch (error) {
    logTimings(job, `failed (${error.code || 'error'})`);
    job.status = 'error';
    job.stage = 'Stopped';
    job.error = toPublicError(error);
    job.files = [];
    job.finishedAt = Date.now();
    if (job._dir) {
      await fsp.rm(job._dir, { recursive: true, force: true }).catch(() => {});
      job._dir = null;
    }
  }
}

function cleanFileBase(value) {
  const cleaned = String(value || 'sinxy-clip')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
    .trim();
  return cleaned || 'sinxy-clip';
}

function cleanMeta(value) {
  return String(value || '').replace(/[\r\n\0]/g, ' ').slice(0, 200);
}

async function addFile(job, kind, filePath, filename) {
  const stat = await fsp.stat(filePath);
  if (!stat.size) {
    throw new UserError('The file came out empty.', 'Try again or choose another format.', 502, 'empty_output');
  }
  job.files.push({
    kind,
    label: kind === 'video' ? 'MP4' : 'MP3',
    path: filePath,
    filename,
    size: stat.size,
  });
}

async function executeJob(job) {
  job.status = 'reading';
  job.stage = 'Reading the link';
  job.progress = 2;

  let target = normalizeUrl(job.url);
  let info = null;
  let spotifyTrack = null;

  if (target.platform === 'spotify') {
    spotifyTrack = await spotifyTrackFor(target);
    job.title = spotifyTrack.title;
    job.uploader = spotifyTrack.artist;
    job.stage = 'Finding the song';
    job.progress = 3;
    // From here on the work is done on the matching YouTube audio.
    target = (await findOnYouTube(spotifyTrack)).target;
    // Usually already looked up in the background; this just waits for it.
    if (!workerOnline()) await infoFor(target, { needVideo: false }).catch(() => {});
  } else if (target.platform === 'youtube' && (job.mode === 'mp3' || workerOnline())) {
    // Audio does not need the slow full-HD lookup. The title from the instant
    // preview is enough, and the download does its own single lookup.
    const quick = await youtubeQuickMeta(target);
    if (quick) {
      job.title = quick.title;
      job.uploader = quick.uploader;
    } else if (workerOnline()) {
      job.title = 'YouTube video';
      job.uploader = null;
    } else {
      info = await infoFor(target, { needVideo: false });
      job.title = typeof info.title === 'string' && info.title.trim() ? info.title.trim() : 'Untitled clip';
      const uploader = [info.uploader, info.channel, info.creator].find((value) => typeof value === 'string' && value.trim());
      job.uploader = uploader ? uploader.trim() : null;
    }
  } else {
    info = await infoFor(target);
    job.title = typeof info.title === 'string' && info.title.trim() ? info.title.trim() : 'Untitled clip';
    const uploader = [info.uploader, info.channel, info.creator].find((value) => typeof value === 'string' && value.trim());
    job.uploader = uploader ? uploader.trim() : null;
  }

  mark(job, 'lookup');
  const dir = path.join(DOWNLOAD_ROOT, job.id);
  await fsp.mkdir(dir, { recursive: true });
  job._dir = dir;
  const base = cleanFileBase(spotifyTrack ? `${spotifyTrack.artist} - ${spotifyTrack.title}` : job.title);

  if (job.mode === 'mp3') {
    job.status = 'downloading';
    job.stage = 'Pulling the audio';
    job.progress = 4;

    await downloadAudioOnly(job, target, dir);
    mark(job, 'download');
    const found = await resolveOutput(dir, 'mp3');
    const mp3Path = path.join(dir, 'audio.mp3');
    if (found !== mp3Path) {
      if (path.extname(found).toLowerCase() === '.mp3') await fsp.rename(found, mp3Path);
      else await convertToMp3(found, mp3Path, job.title, job.uploader || '', job);
    }
    if (spotifyTrack) await tagSpotifyMp3(job, mp3Path, dir, spotifyTrack);
    await addFile(job, 'audio', mp3Path, `${base}.mp3`);
    job.actualQuality = spotifyTrack ? 'MP3 · matched from YouTube' : 'MP3 · 320 kbps';
    job.qualityNote = null;
    return;
  }

  // With no server lookup (home PC doing the work), plan by the requested quality.
  const limitNow = job.quality === '1440' ? 1440 : 1080;
  const plan = info
    ? selectVideoFormat(info, target.platform, job.quality)
    : { kind: 'merge', selector: 'bv*+ba/b', sort: `res:${limitNow},fps,vcodec:h264`, expectedFiles: 2, label: `${limitNow}p`, shortSide: limitNow };
  job.plan = plan;
  job.actualQuality = plan.label;

  job.qualityNote = target.platform === 'instagram' ? null : qualityNoteFor(job.quality, plan.label, plan.shortSide);

  job.status = 'downloading';
  job.stage = 'Pulling the video';
  job.progress = 4;

  try {
    await downloadVideo(job, target, dir, plan);
  } catch (error) {
    if (target.platform !== 'youtube' || error.code !== 'no_formats') throw error;
    // The format list can change between lookup and download. Pick again live.
    console.warn('[sinxy] Planned YouTube format was not offered at download time; picking again.');
    const limit = job.quality === '1440' ? 1440 : 1080;
    // Sort by the short side so vertical Shorts count too. This takes the
    // biggest picture up to the limit and only falls back to a tiny combined
    // file (like 360p) when the link offers nothing else.
    const fallback = {
      ...plan,
      kind: 'merge',
      selector: 'bv*+ba/b',
      sort: `res:${limit},fps,vcodec:h264`,
      expectedFiles: 2,
    };
    job.plan = fallback;
    await downloadVideo(job, target, dir, fallback);
  }
  mark(job, 'download');
  const found = await resolveOutput(dir, 'mp4');
  const mp4Path = path.join(dir, 'video.mp4');
  if (found !== mp4Path) {
    if (path.extname(found).toLowerCase() === '.mp4') await fsp.rename(found, mp4Path);
    else await remuxToMp4(found, mp4Path, job);
  }

  // For YouTube, report what the file really is instead of what was planned.
  let finalLabel = plan.label;
  if (target.platform === 'youtube') {
    const side = await probeShortSide(mp4Path);
    if (side) {
      finalLabel = qualityLabel(side) || plan.label;
      job.actualQuality = finalLabel;
      job.qualityNote = qualityNoteFor(job.quality, finalLabel, side);
    }
  }

  await addFile(job, 'video', mp4Path, `${base} (${finalLabel}).mp4`);
}

function qualityNoteFor(quality, label, shortSide) {
  const requestedLabel = `${quality}p`;
  if (!label || label === requestedLabel) return null;
  return shortSide < Number(quality)
    ? `${requestedLabel} was not offered for this link. You got the best it had: ${label}.`
    : `${requestedLabel} was not offered for this link. This file came at ${label}.`;
}

async function probeShortSide(file) {
  try {
    const result = await runTool(
      FFPROBE,
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file],
      { timeoutMs: 20_000 },
    );
    if (result.code !== 0) return null;
    const [width, height] = result.stdout.trim().split(/\r?\n/)[0].split(',').map(Number);
    const side = Math.min(width, height);
    return Number.isFinite(side) && side > 0 ? side : null;
  } catch {
    return null;
  }
}

function downloadArgs(job, target, dir, extra, infoFile = null) {
  return (ytArg, proxy, withCookies = false) => [
    ...baseArgs(target.platform, ytArg, proxy, withCookies),
    '--newline',
    '--progress',
    '--progress-template',
    `download:${PROGRESS_PREFIX}%(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.fragment_index)s|%(progress.fragment_count)s`,
    // YouTube slows down plain single-stream downloads. Asking for the file in
    // chunks and several fragments at once keeps it fast. TikTok is untouched.
    ...(target.platform === 'youtube' ? ['--concurrent-fragments', '4', '--socket-timeout', '30', '--retries', '3', '--fragment-retries', '3'] : []),
    ...(FFMPEG_LOCATION ? ['--ffmpeg-location', FFMPEG_LOCATION] : []),
    ...extra,
    '-o',
    path.join(dir, 'source.%(ext)s'),
    // With the saved info, yt-dlp skips looking the video up a second time.
    ...(infoFile ? ['--load-info-json', infoFile] : [...(target.platform === 'youtube' ? ['--match-filter', '!is_live'] : []), target.url]),
  ];
}

// Saves the info we already fetched so the download does not repeat the slow
// lookup. Only for YouTube links we have looked at in the last few minutes.
async function saveInfoFile(target, dir) {
  if (target.platform !== 'youtube') return null;
  const cached = infoCache.get(target.url);
  if (!cached || cached.expires <= Date.now()) return null;
  // The stream links are tied to the address they were looked up from. If the
  // proxy address changed since, they would be refused.
  if (cached.gen !== undefined && cached.gen !== warpGeneration()) return null;
  try {
    const file = path.join(dir, 'info.json');
    await fsp.writeFile(file, JSON.stringify(cached.info));
    return file;
  } catch {
    return null;
  }
}

const YT_WATCH_URL = /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/;

// Hands one YouTube download to the home PC. Returns true when the finished
// file is in `dir`, or false when the PC is not available (use the server).
async function viaHomeWorker(job, target, dir, kind) {
  if (target.platform !== 'youtube' || !workerOnline() || !YT_WATCH_URL.test(target.url)) return false;
  const audio = kind === 'audio';
  job.stage = 'Your PC is pulling it';
  job.progress = Math.max(job.progress, 5);
  try {
    await runWorkerTask(
      'download',
      { url: target.url, mode: audio ? 'mp3' : 'mp4', quality: job.quality === '1440' ? '1440' : '1080' },
      {
        dir,
        outName: audio ? 'source.mp3' : 'source.mp4',
        claimMs: 25_000,
        idleMs: 150_000,
        totalMs: DOWNLOAD_TIMEOUT_MS,
        onProgress: (p) => {
          const fraction = Math.min(1, Math.max(0, Number(p.fraction) || 0));
          const mb = (bytes) => (bytes / 1048576).toFixed(bytes >= 10 * 1048576 ? 0 : 1);
          if (p.phase === 'upload') {
            job.status = 'downloading';
            job.stage = 'Sending it to the site';
            job.progress = Math.max(job.progress, 88 + Math.round(fraction * 6));
            job.transfer = p.total ? `${mb(p.sent || 0)} of ${mb(p.total)} MB · sending` : 'sending';
          } else if (p.phase === 'merge') {
            job.status = 'processing';
            job.stage = audio ? 'Packing the MP3' : 'Joining video and sound';
            job.progress = Math.max(job.progress, 86);
          } else {
            job.status = 'downloading';
            job.stage = audio ? 'Pulling the audio' : 'Pulling the video';
            job.progress = Math.max(job.progress, 5 + Math.round(fraction * 80));
            if (p.downloaded) {
              job.bytes = Math.max(job.bytes || 0, p.downloaded);
              job.transfer = `${mb(p.downloaded)}${p.total ? ` of ${mb(p.total)}` : ''} MB · ${((Number(p.speed) || 0) / 1048576).toFixed(2)} MB/s`;
            }
          }
        },
      },
    );
    return true;
  } catch (error) {
    if (error instanceof WorkerError) {
      if (error.code === 'worker_unavailable' || error.code === 'worker_lost') {
        console.warn(`[sinxy] Home worker not available (${error.code}); using the server instead.`);
        return false;
      }
      if (error.code === 'task_failed') throw parseYtDlpError(error.raw || '', 'youtube');
      throw new UserError('Your PC took too long on that download.', 'Try again, or pick MP3 or 1080p.', 504, 'timeout');
    }
    throw error;
  }
}

async function downloadAudioOnly(job, target, dir) {
  if (await viaHomeWorker(job, target, dir, 'audio')) return;
  const audioExtra = [
    '-f',
    'bestaudio/best',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '320K',
    '--add-metadata',
  ];
  const build = downloadArgs(job, target, dir, audioExtra);
  const infoFile = await saveInfoFile(target, dir);
  const buildFast = infoFile ? downloadArgs(job, target, dir, audioExtra, infoFile) : null;
  const proxy = await proxyFor(target.platform);
  await runDownload(job, target, build, 1, proxy, buildFast);
}

async function downloadVideo(job, target, dir, plan) {
  if (await viaHomeWorker(job, target, dir, 'video')) return;
  const videoExtra = [
    '--merge-output-format',
    'mp4',
    '-f',
    plan.selector,
    ...(plan.sort ? ['-S', plan.sort] : []),
  ];
  const build = downloadArgs(job, target, dir, videoExtra);
  const infoFile = await saveInfoFile(target, dir);
  const buildFast = infoFile ? downloadArgs(job, target, dir, videoExtra, infoFile) : null;
  const proxy = await proxyFor(target.platform);
  await runDownload(job, target, build, plan.expectedFiles, proxy, buildFast);
}

function numOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function trackProgress(job, line, state, expectedFiles) {
  const parts = line.slice(PROGRESS_PREFIX.length).split('|');
  const id = parts[0] && parts[0] !== 'NA' ? parts[0] : 'current';
  const downloaded = numOrNull(parts[1]) ?? 0;
  const totalBytes = numOrNull(parts[2]);
  const totalEstimate = numOrNull(parts[3]);
  const total = totalBytes || totalEstimate || null;
  const fragmentIndex = numOrNull(parts[4]);
  const fragmentCount = numOrNull(parts[5]);

  let fraction = null;
  if (total && total > 0) fraction = Math.min(1, Math.max(0, downloaded / total));
  else if (fragmentIndex !== null && fragmentCount) fraction = Math.min(1, Math.max(0, fragmentIndex / fragmentCount));

  const previous = state.get(id);
  const nextFraction = fraction === null ? previous?.fraction ?? null : fraction;
  state.set(id, { fraction: nextFraction, downloaded, total });
  const sentBytes = [...state.values()].reduce((sum, item) => sum + (item.downloaded || 0), 0);
  job.bytes = Math.max(job.bytes || 0, sentBytes);

  const knownTotal = [...state.values()].reduce((sum, item) => sum + (item.total || 0), 0);
  const nowMs = Date.now();
  const speed = (job._speed ||= { t: nowMs, bytes: sentBytes, rate: 0 });
  if (sentBytes < speed.bytes) {
    speed.bytes = sentBytes;
    speed.t = nowMs;
  } else if (nowMs - speed.t >= 2000) {
    const instant = (sentBytes - speed.bytes) / ((nowMs - speed.t) / 1000);
    speed.rate = speed.rate ? speed.rate * 0.5 + instant * 0.5 : instant;
    speed.t = nowMs;
    speed.bytes = sentBytes;
  }
  const mb = (bytes) => (bytes / 1048576).toFixed(bytes >= 10 * 1048576 ? 0 : 1);
  job.transfer = `${mb(sentBytes)}${knownTotal ? ` of ${mb(knownTotal)}` : ''} MB · ${(speed.rate / 1048576).toFixed(2)} MB/s`;

  const values = [...state.values()];
  const done = values.filter((item) => item.fraction !== null && item.fraction >= 0.999).length;
  const active = values.filter((item) => item.fraction === null || item.fraction < 0.999).map((item) => item.fraction ?? 0);
  const activeFraction = active.length ? Math.max(...active) : 0;
  const expected = Math.max(1, expectedFiles || 1);
  const overall = Math.min(1, (done + activeFraction) / expected);

  job.progress = Math.min(90, Math.max(job.progress, Math.round(overall * 90)));

  if (overall >= 0.999) {
    job.status = 'processing';
    job.progress = Math.max(job.progress, 90);
    if (job.mode === 'mp3') job.stage = 'Packing the MP3';
    else if (job.plan?.kind === 'merge') job.stage = 'Joining video and sound';
    else job.stage = 'Finishing the file';
  }
}

function progressReader(job, expectedFiles, state, onActivity = null) {
  return (line) => {
    if (line.startsWith(PROGRESS_PREFIX)) {
      trackProgress(job, line, state, expectedFiles);
      if (onActivity) onActivity();
    } else if (/\[(ExtractAudio|Merger|VideoRemuxer|VideoConvertor|Fixup)/.test(line)) {
      job.status = 'processing';
      job.progress = Math.max(job.progress, 90);
      job.stage = /ExtractAudio/.test(line) ? 'Packing the MP3' : 'Joining video and sound';
    }
  };
}

// Watches one yt-dlp download. It says "stalled" when no data arrives for too
// long, or when it only trickles in. It stays quiet once the files are done and
// ffmpeg is joining them, because that step prints no progress.
function stallWatch(job, state, firstMs) {
  const activity = { at: Date.now(), bytes: 0 };
  let windowStart = { t: Date.now(), bytes: 0 };
  const total = () => [...state.values()].reduce((sum, item) => sum + (item.downloaded || 0), 0);
  return {
    onActivity() {
      const now = total();
      if (now > activity.bytes) {
        activity.bytes = now;
        activity.at = Date.now();
      }
    },
    watchdog() {
      if (job.status === 'processing') return false;
      const now = Date.now();
      if (activity.bytes === 0) return now - activity.at > firstMs;
      if (now - activity.at > STALL_IDLE_MS) return true;
      if (now - windowStart.t >= CRAWL_WINDOW_MS) {
        const grew = activity.bytes - windowStart.bytes;
        windowStart = { t: now, bytes: activity.bytes };
        // Only act on a crawl twice per job, so a genuinely slow link can still finish.
        if (grew < CRAWL_MIN_BYTES && (job._crawlStrikes || 0) < 2) {
          job._crawlStrikes = (job._crawlStrikes || 0) + 1;
          return true;
        }
      }
      return false;
    },
  };
}

async function runDownload(job, target, buildArgs, expectedFiles, initialProxy = null, buildFast = null) {
  let proxy = initialProxy;

  // Fast path: reuse the info we already have. If it fails for any reason we
  // fall back to the normal path below, so the worst case is the old behavior.
  if (buildFast) {
    if (job.status === 'processing') job.status = 'downloading';
    const fastState = new Map();
    const fastWatch = stallWatch(job, fastState, STALL_FIRST_FAST_MS);
    const result = await runTool(YTDLP, buildFast(null, proxy), {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      onLine: progressReader(job, expectedFiles, fastState, fastWatch.onActivity),
      watchdog: fastWatch.watchdog,
    });
    if (result.timedOut) {
      throw new UserError('That download took too long and was stopped.', 'Try a shorter clip or choose 1080p.', 504, 'timeout');
    }
    if (result.code === 0) return;
    noteYtDlpNote('saved-info', result.stalled ? 'Fast download stalled, retrying the normal way.' : `Fast download failed, retrying the normal way: ${String(result.stderr || result.stdout).trim().split('\n').pop()}`);
    console.warn('[sinxy] Download with saved info failed; retrying with a fresh lookup.');
    job.progress = 4;
  }

  for (let proxyTry = 0; proxyTry < 3; proxyTry += 1) {
    const gen = warpGeneration();
    const candidates = target.platform === 'youtube' ? ytArgOrder(clientFor(target.url)) : [null];
    let lastError = null;

    for (let attempt = 0; attempt < candidates.length; attempt += 1) {
      const ytArg = candidates[attempt];
      if (attempt > 0 || proxyTry > 0) job.progress = 4;
      if (job.status === 'processing') job.status = 'downloading';
      const state = new Map();
      const watch = stallWatch(job, state, STALL_FIRST_NORMAL_MS);
      const result = await runTool(YTDLP, buildArgs(ytArg, proxy, proxyTry >= 1), {
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        onLine: progressReader(job, expectedFiles, state, watch.onActivity),
        watchdog: watch.watchdog,
      });

      if (result.stalled) {
        // A stuck or crawling connection: switching client sets will not help, a new connection might.
        console.warn('[sinxy] Download stopped receiving data; restarting on a fresh connection.');
        noteYtDlpNote(ytArg, 'Download stalled (no data or far too slow).');
        lastError = new UserError(
          'The connection to YouTube stalled while downloading.',
          'We tried a fresh connection. Press Try again.',
          502,
          'stalled',
        );
        break;
      }

      if (result.timedOut) {
        throw new UserError('That download took too long and was stopped.', 'Try a shorter clip or choose 1080p.', 504, 'timeout');
      }
      if (result.code === 0) {
        if (target.platform === 'youtube') ytClientByUrl.set(target.url, ytArg);
        if (proxyTry >= 1 && target.platform === 'youtube' && proxy === warpProxyUrl() && canUseCookies()) cookiesFirstUntil = Date.now() + 30 * 60_000;
        return;
      }

      const raw = result.stderr || result.stdout;
      const error = parseYtDlpError(raw, job.platform);
      lastError = error;
      if (target.platform === 'youtube') noteYtDlpError(ytArg, raw);
      if (target.platform === 'youtube' && RETRYABLE_CODES.has(error.code)) {
        console.warn(`[sinxy] yt-dlp download failed (${error.code}) with client set "${ytArg || 'default'}"; trying next.`);
        continue;
      }
      throw error;
    }

    if (proxyTry < 2 && target.platform === 'youtube' && proxy === warpProxyUrl() && (lastError?.code === 'bot_check' || lastError?.code === 'stalled' || lastError?.code === 'forbidden')) {
      console.warn('[sinxy] WARP connection was refused or stalled during download; switching to a new one.');
      const fresh = await restartWarpProxy(gen);
      proxy = fresh ? warpProxyUrl() : null;
      continue;
    }

    throw lastError || new UserError('We could not pull anything from that link.', 'Check that the link is public and try again.', 502, 'extract_failed');
  }
}

async function resolveOutput(dir, preferredExt) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => name.startsWith('source.') && !/\.(part|ytdl|temp|json)$/i.test(name) && !/\.temp\./i.test(name));

  const exact = `source.${preferredExt}`;
  if (names.includes(exact)) return path.join(dir, exact);

  const sameExt = names.find((name) => name.toLowerCase().endsWith(`.${preferredExt}`));
  if (sameExt) return path.join(dir, sameExt);

  const sized = await Promise.all(
    names.map(async (name) => ({ name, size: (await fsp.stat(path.join(dir, name))).size })),
  );
  sized.sort((a, b) => b.size - a.size);
  if (!sized.length) {
    throw new UserError('The download finished, but no media file came out.', 'Try again, or pick a different format.', 502, 'no_output');
  }
  return path.join(dir, sized[0].name);
}

/* ------------------------------------------------------------------ */
/* ffmpeg                                                              */
/* ------------------------------------------------------------------ */

async function runFfmpeg(args, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
  let result;
  try {
    result = await runTool(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { timeoutMs });
  } catch (error) {
    throw toolError(error);
  }
  if (result.timedOut) {
    throw new UserError('Converting the file took too long.', 'Try a shorter clip or choose 1080p.', 504, 'timeout');
  }
  if (result.code !== 0) {
    const raw = (result.stderr || result.stdout || '').trim();
    if (/does not contain any stream|matches no streams|stream map .* matches no streams|no audio/i.test(raw)) {
      throw new UserError('This clip has no audio track to lift.', 'Pick MP4 only for this link, or choose another clip.', 422, 'no_audio');
    }
    console.error('[sinxy] ffmpeg failed:', raw.slice(0, 800));
    throw new UserError('We could not finish that file.', 'The clip may use a format we cannot convert. Try MP4 only or another link.', 502, 'ffmpeg_failed');
  }
  return result;
}

async function convertToMp3(input, output, title, artist, job) {
  if (job) {
    job.status = 'processing';
    job.stage = 'Lifting the MP3';
    job.progress = Math.max(job.progress, 93);
  }
  await runFfmpeg([
    '-i',
    input,
    '-vn',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '320k',
    '-id3v2_version',
    '3',
    '-metadata',
    `title=${cleanMeta(title)}`,
    '-metadata',
    `artist=${cleanMeta(artist)}`,
    output,
  ]);
}

async function remuxToMp4(input, output, job) {
  if (job) {
    job.status = 'processing';
    job.stage = 'Wrapping the MP4';
    job.progress = Math.max(job.progress, 91);
  }
  await runFfmpeg(['-i', input, '-c', 'copy', '-movflags', '+faststart', output]);
}

// Old leftovers from a previous run are not tied to any live job.
try {
  await fsp.rm(DOWNLOAD_ROOT, { recursive: true, force: true });
} catch {
  // Nothing to clean up.
}
