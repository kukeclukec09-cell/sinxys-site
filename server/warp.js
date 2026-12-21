import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// YouTube blocks download servers (like Render) because their IP address is a
// datacenter address. Cloudflare WARP gives the server a normal-looking exit
// address. `usque` runs WARP as a local SOCKS5 proxy and needs no root or
// system service. It runs only for YouTube; TikTok keeps the direct connection.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USQUE =
  process.env.USQUE_PATH ||
  (fs.existsSync('/usr/local/bin/usque') ? '/usr/local/bin/usque' : path.join(ROOT, '.tools', 'usque'));
const CONFIG = path.join(os.tmpdir(), 'sinxy-warp-config.json');
const PORT = Number(process.env.WARP_PROXY_PORT || 1080);
const ENABLED = String(process.env.WARP_PROXY ?? '1') !== '0';

const status = { available: false, ready: false, error: null };
const RETRY_MS = Number(process.env.WARP_RETRY_MS || 30_000);
let starting = null;
let currentChild = null;
let lastFailAt = 0;
let retryTimer = null;

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function warpProxyUrl() {
  return `socks5h://127.0.0.1:${PORT}`;
}

export function warpStatus() {
  return { ...status };
}

function waitForPort(port, deadline) {
  return new Promise((resolve) => {
    const tryOnce = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) resolve(false);
        else setTimeout(tryOnce, 300);
      });
    };
    tryOnce();
  });
}

function hasValidConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    return parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0;
  } catch {
    return false;
  }
}

// Registers a free WARP identity. Runs in the background (never blocks the
// server) and is given plenty of time because the server's CPU is small.
function registerIdentity() {
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(USQUE, ['-c', CONFIG, 'register', '--accept-tos', '-n', 'sinxy'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (chunk) => {
      output = (output + String(chunk)).slice(-400);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      output = `${output}\n(timed out after 90s)`;
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }, 90_000);
    child.on('error', (error) => {
      output = error.message;
    });
    child.on('close', () => {
      clearTimeout(timer);
      if (hasValidConfig()) {
        resolve({ ok: true });
      } else {
        resolve({ ok: false, reason: output.trim().slice(0, 200) || 'registration produced no config' });
      }
    });
  });
}

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setInterval(() => {
    if (status.ready && currentChild) {
      clearInterval(retryTimer);
      retryTimer = null;
      return;
    }
    void startWarpProxy();
  }, Math.max(1_000, RETRY_MS));
  retryTimer.unref?.();
}

async function bringUp() {
  if (!ENABLED || process.env.YTDLP_PROXY || !isExecutable(USQUE)) return false;
  status.available = true;

  if (!hasValidConfig()) {
    const registered = await registerIdentity();
    if (!registered.ok) {
      status.error = `setup failed: ${registered.reason}`;
      console.warn(`[sinxy] WARP setup failed: ${registered.reason}`);
      return false;
    }
  }

  const child = spawn(USQUE, ['-c', CONFIG, 'socks', '-b', '127.0.0.1', '-p', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => {
    const line = String(chunk).trim().slice(0, 200);
    if (line) console.warn(`[sinxy] WARP: ${line}`);
  });
  currentChild = child;
  child.on('error', (error) => console.warn(`[sinxy] WARP process error: ${error.message}`));
  child.on('exit', (code) => {
    if (currentChild !== child) return;
    currentChild = null;
    status.ready = false;
    starting = null;
    console.warn(`[sinxy] WARP proxy stopped (code ${code}). Restarting.`);
    scheduleRetry();
    void startWarpProxy();
  });
  child.unref();

  const ready = await waitForPort(PORT, Date.now() + 45_000);
  if (!ready) {
    status.error = 'proxy port did not open';
    console.warn('[sinxy] WARP proxy did not open its port.');
    if (currentChild === child) currentChild = null;
    try {
      child.kill();
    } catch {
      // Already gone.
    }
    // A broken identity can cause this, so make the next try register a new one.
    try {
      fs.rmSync(CONFIG, { force: true });
    } catch {
      // Nothing to remove.
    }
    return false;
  }
  status.ready = true;
  status.error = null;
  console.log(`[sinxy] WARP proxy ready on ${warpProxyUrl()}`);
  return true;
}

export function startWarpProxy() {
  if (starting) return starting;
  if (status.ready && currentChild) return Promise.resolve(true);
  // After a failure, wait before trying again so requests do not pile up.
  if (lastFailAt && Date.now() - lastFailAt < RETRY_MS) return Promise.resolve(false);

  const attempt = (async () => {
    let ok = false;
    try {
      ok = await bringUp();
    } catch (error) {
      status.error = `unexpected error: ${error.message}`;
      console.warn(`[sinxy] WARP start crashed: ${error.message}`);
    }
    if (!ok) {
      lastFailAt = Date.now();
      status.ready = false;
      // Do not remember the failure forever: allow another try later.
      if (starting === attempt) starting = null;
      if (status.available) scheduleRetry();
    } else {
      lastFailAt = 0;
    }
    return ok;
  })();
  starting = attempt;
  return attempt;
}

// Drops the current tunnel and opens a new one (new exit address). If a new
// identity cannot be set up, the old one is put back so WARP is never left dead.
let generation = 0;
let restarting = null;

// Goes up each time a new tunnel is opened. A request notes it before it tries,
// so it can tell whether someone else already switched to a fresh address.
export function warpGeneration() {
  return generation;
}

export function restartWarpProxy(seenGeneration) {
  if (!ENABLED || process.env.YTDLP_PROXY || !status.available) return Promise.resolve(false);
  if (restarting) return restarting;
  if (typeof seenGeneration === 'number' && seenGeneration < generation && status.ready && currentChild) {
    return Promise.resolve(true);
  }
  restarting = doRestart().finally(() => {
    restarting = null;
  });
  return restarting;
}

async function doRestart() {
  const old = currentChild;
  currentChild = null;
  status.ready = false;
  starting = null;
  if (old) {
    try {
      old.kill();
    } catch {
      // Already gone.
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  let backup = null;
  try {
    backup = fs.readFileSync(CONFIG);
  } catch {
    // No saved identity yet.
  }
  try {
    fs.rmSync(CONFIG, { force: true });
  } catch {
    // Nothing to remove.
  }
  lastFailAt = 0;
  let ok = await startWarpProxy();
  if (!ok && backup) {
    fs.writeFileSync(CONFIG, backup);
    lastFailAt = 0;
    ok = await startWarpProxy();
  }
  if (ok) generation += 1;
  return ok;
}
