#!/usr/bin/env node
// sinxy worker: runs YouTube downloads on THIS computer for sinxy's site.
//
// YouTube blocks the website's server, but not your home internet. Leave this
// window open and the site hands YouTube jobs to your PC (it is also much
// faster than the free server). Close it and the site goes back to trying on
// its own.
//
// Needs: Node 18+, yt-dlp, and ffmpeg. Settings are in settings.env next to
// this script (SINXY_SERVER and SINXY_TOKEN).

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

for (const name of ['settings.env', '.env']) {
  try {
    for (const line of fs.readFileSync(path.join(HERE, name), 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    // No such file: fine, try the next one or the environment.
  }
}

const SERVER = String(process.env.SINXY_SERVER || '').replace(/\/+$/, '');
const TOKEN = String(process.env.SINXY_TOKEN || '');
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
const FFMPEG = process.env.FFMPEG_PATH || '';
// FFMPEG_PATH may be the program itself or the folder that holds it.
const FFMPEG_BIN = (() => {
  if (!FFMPEG) return 'ffmpeg';
  try {
    return fs.statSync(FFMPEG).isDirectory() ? path.join(FFMPEG, 'ffmpeg') : FFMPEG;
  } catch {
    return FFMPEG;
  }
})();
const LANES = Math.max(1, Math.min(4, Number(process.env.SINXY_CONCURRENCY || 2)));
const COOKIES_BROWSER = process.env.SINXY_COOKIES_BROWSER || '';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = () => new Date().toLocaleTimeString();
const log = (message) => console.log(`[${stamp()}] ${message}`);
const auth = { Authorization: `Bearer ${TOKEN}` };

function check(command, args) {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20_000 });
    if (result.error || result.status !== 0) return null;
    return String(result.stdout).split(/\r?\n/)[0].trim();
  } catch {
    return null;
  }
}

function preflight() {
  let ok = true;
  if (!SERVER || !TOKEN) {
    console.error('Missing SINXY_SERVER or SINXY_TOKEN. Check settings.env next to this script.');
    ok = false;
  }
  const ytVersion = check(YTDLP, ['--version']);
  if (ytVersion) log(`yt-dlp ${ytVersion} found`);
  else {
    console.error('yt-dlp was not found. Install it with:  winget install yt-dlp.yt-dlp   (then reopen this window)');
    ok = false;
  }
  const ffVersion = check(FFMPEG_BIN, ['-version']);
  if (ffVersion) log(`${ffVersion.slice(0, 40)} found`);
  else {
    console.error('ffmpeg was not found. Install it with:  winget install Gyan.FFmpeg   (then reopen this window)');
    ok = false;
  }
  return ok;
}

/* --------------------------------- running yt-dlp --------------------------------- */

function runYtDlp(args, { onLine } = {}) {
  return new Promise((resolve) => {
    const child = spawn(YTDLP, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      const text = String(chunk);
      if (onLine) {
        buffer += text;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        lines.forEach(onLine);
      } else if (stdout.length < 5_000_000) {
        stdout += text;
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-6000);
    });
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: `${stderr}\n${error.message}` }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

const baseArgs = () => [
  '--no-playlist',
  '--no-warnings',
  '--color',
  'no_color',
  '--js-runtimes',
  `node:${process.execPath}`,
  ...(FFMPEG ? ['--ffmpeg-location', FFMPEG] : []),
  ...(COOKIES_BROWSER ? ['--cookies-from-browser', COOKIES_BROWSER] : []),
];

/* ------------------------------------ talking to the site ------------------------------------ */

async function postJson(route, body) {
  try {
    await fetch(`${SERVER}${route}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    // The site will time the job out by itself if it cannot hear from us.
  }
}

function upload(taskId, file, onSent) {
  return new Promise((resolve, reject) => {
    const size = fs.statSync(file).size;
    const url = new URL(`${SERVER}/worker/tasks/${taskId}/file`);
    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(
      url,
      { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/octet-stream', 'Content-Length': size } },
      (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => (response.statusCode === 200 ? resolve(size) : reject(new Error(`The site refused the upload (${response.statusCode}).`))));
      },
    );
    request.on('error', reject);
    let sent = 0;
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => {
      sent += chunk.length;
      onSent(sent, size);
    });
    stream.on('error', reject);
    stream.pipe(request);
  });
}

/* ------------------------------------------ jobs ------------------------------------------ */

const WATCH_URL = /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/;

async function doSearch(task) {
  const query = String(task.payload?.query || '').replace(/[\r\n]/g, ' ').slice(0, 200).trim();
  if (!query) throw new Error('Empty search.');
  const result = await runYtDlp([...baseArgs(), '--flat-playlist', '--skip-download', '--dump-single-json', `ytsearch8:${query}`]);
  if (result.code !== 0) throw new Error(result.stderr || 'Search failed.');
  const parsed = JSON.parse(result.stdout);
  const entries = (parsed.entries || []).map((entry) => ({
    id: entry.id,
    title: entry.title,
    duration: entry.duration,
    channel: entry.channel,
    uploader: entry.uploader,
    live_status: entry.live_status,
  }));
  await postJson(`/worker/tasks/${task.id}/complete`, { ok: true, result: { entries } });
  log(`Search "${query.slice(0, 40)}" → ${entries.length} results`);
}

async function doDownload(task) {
  const { url, mode, quality } = task.payload || {};
  if (!WATCH_URL.test(String(url))) throw new Error('That link was not a plain YouTube video link.');
  if (mode !== 'mp3' && mode !== 'mp4') throw new Error('Unknown format.');
  const limit = quality === '1440' ? 1440 : 1080;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sinxy-'));
  try {
    const template = 'download:SINXY_PROGRESS %(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s';
    const common = [...baseArgs(), '--newline', '--progress', '--progress-template', template, '--concurrent-fragments', '4', '-o', path.join(dir, 'source.%(ext)s')];
    const args =
      mode === 'mp3'
        ? [...common, '-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '320K', '--add-metadata', url]
        : [...common, '--merge-output-format', 'mp4', '-f', 'bv*+ba/b', '-S', `res:${limit},fps,vcodec:h264,acodec:aac`, url];

    const streams = new Map();
    let lastPost = 0;
    let merging = false;
    const onLine = (line) => {
      if (line.startsWith('SINXY_PROGRESS ')) {
        const [id, downloaded, total, estimate, speed] = line.slice('SINXY_PROGRESS '.length).split('|');
        const done = Number(downloaded) || 0;
        const size = Number(total) || Number(estimate) || 0;
        streams.set(id, { done, size, speed: Number(speed) || 0 });
        const all = [...streams.values()];
        const sumDone = all.reduce((n, s) => n + s.done, 0);
        const sumSize = all.reduce((n, s) => n + s.size, 0);
        const now = Date.now();
        if (now - lastPost > 1000) {
          lastPost = now;
          void postJson(`/worker/tasks/${task.id}/progress`, {
            phase: 'download',
            fraction: sumSize ? Math.min(0.99, sumDone / sumSize) : 0,
            downloaded: sumDone,
            total: sumSize,
            speed: all.reduce((n, s) => Math.max(n, s.speed), 0),
          });
        }
      } else if (!merging && /^\[(Merger|ExtractAudio|VideoRemuxer|VideoConvertor|Fixup)/.test(line)) {
        merging = true;
        void postJson(`/worker/tasks/${task.id}/progress`, { phase: 'merge', fraction: 1 });
      }
    };

    const result = await runYtDlp(args, { onLine });
    if (result.code !== 0) throw new Error(result.stderr || 'yt-dlp failed.');

    const wanted = mode === 'mp3' ? 'source.mp3' : 'source.mp4';
    let file = path.join(dir, wanted);
    if (!fs.existsSync(file)) {
      const other = fs.readdirSync(dir).find((name) => name.startsWith('source.') && !name.endsWith('.part'));
      if (!other) throw new Error('yt-dlp finished but no file was made.');
      const converted = spawnSync(FFMPEG_BIN, ['-y', '-i', path.join(dir, other), ...(mode === 'mp3' ? ['-vn', '-b:a', '320k'] : ['-c', 'copy']), file], { timeout: 600_000 });
      if (converted.status !== 0 || !fs.existsSync(file)) throw new Error('Could not convert the download to the right format.');
    }

    let lastUp = 0;
    const size = await upload(task.id, file, (sent, total) => {
      const now = Date.now();
      if (now - lastUp > 1000 || sent === total) {
        lastUp = now;
        void postJson(`/worker/tasks/${task.id}/progress`, { phase: 'upload', fraction: total ? sent / total : 1, sent, total });
      }
    });
    await postJson(`/worker/tasks/${task.id}/complete`, { ok: true, result: { bytes: size } });
    log(`Done: ${mode.toUpperCase()} ${(size / 1048576).toFixed(1)} MB sent to the site`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function handle(task) {
  try {
    log(`Job: ${task.type}${task.payload?.url ? ` ${task.payload.url}` : ''}`);
    if (task.type === 'search') await doSearch(task);
    else if (task.type === 'download') await doDownload(task);
    else throw new Error(`Unknown job type: ${task.type}`);
  } catch (error) {
    log(`Failed: ${String(error.message || error).split(/\r?\n/).filter(Boolean).pop()}`);
    await postJson(`/worker/tasks/${task.id}/complete`, { ok: false, error: String(error.message || error).slice(-3500) });
  }
}

let connected = false;
async function lane() {
  for (;;) {
    try {
      const response = await fetch(`${SERVER}/worker/next?wait=25`, { headers: auth, signal: AbortSignal.timeout(45_000) });
      if (response.status === 204) {
        if (!connected) {
          connected = true;
          log('Connected. Waiting for jobs. Leave this window open.');
        }
        continue;
      }
      if (response.status === 401) {
        console.error('The site rejected the token. Make SINXY_TOKEN match WORKER_TOKEN in the site settings.');
        await sleep(15_000);
        continue;
      }
      if (response.status === 404) {
        console.error('The site has no WORKER_TOKEN set yet (or the address is wrong). Retrying…');
        await sleep(15_000);
        continue;
      }
      if (!response.ok) {
        await sleep(4000);
        continue;
      }
      connected = true;
      await handle(await response.json());
    } catch {
      if (connected) log('Lost contact with the site. Retrying…');
      connected = false;
      await sleep(4000);
    }
  }
}

console.log("sinxy worker — your PC does the YouTube downloads for the site.\n");
if (!preflight()) {
  console.error('\nFix the problems above, then start this again.');
  process.exit(1);
}
log(`Server: ${SERVER}`);
for (let i = 0; i < LANES; i += 1) void lane();
