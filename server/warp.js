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
let starting = null;
let currentChild = null;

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

export function startWarpProxy() {
  if (starting) return starting;
  if (status.ready && currentChild) return Promise.resolve(true);
  starting = (async () => {
    if (!ENABLED || process.env.YTDLP_PROXY || !isExecutable(USQUE)) return false;
    status.available = true;

    const reg = spawnSync(USQUE, ['-c', CONFIG, 'register', '--accept-tos', '-n', 'sinxy'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    if (reg.status !== 0 && !fs.existsSync(CONFIG)) {
      const reason = String(reg.stderr || reg.stdout || reg.error?.message || 'unknown error').trim().slice(0, 200);
      status.error = reason;
      console.warn(`[sinxy] WARP setup failed: ${reason}`);
      return false;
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
      console.warn(`[sinxy] WARP proxy stopped (code ${code}).`);
    });
    child.unref();

    const ready = await waitForPort(PORT, Date.now() + 20_000);
    if (!ready) {
      status.error = 'proxy port did not open';
      console.warn('[sinxy] WARP proxy did not open its port.');
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      starting = null;
      return false;
    }
    status.ready = true;
    status.error = null;
    console.log(`[sinxy] WARP proxy ready on ${warpProxyUrl()}`);
    return true;
  })();
  return starting;
}

// Drops the current tunnel and opens a new one (new exit address).
export async function restartWarpProxy() {
  if (!ENABLED || process.env.YTDLP_PROXY || !status.available) return false;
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
  try {
    fs.rmSync(CONFIG, { force: true });
  } catch {
    // Nothing to remove.
  }
  return startWarpProxy();
}
