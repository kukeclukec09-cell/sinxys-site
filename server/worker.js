// Home worker bridge.
//
// YouTube blocks the web server's address, so YouTube work can be handed to a
// small program running on your own PC (see /worker). Your home connection is
// not blocked, and your PC is much faster than the free web server.
//
// How it works: the worker keeps asking this server "any jobs?" (long poll).
// When a YouTube job comes in, the server gives it to the worker. The worker
// runs yt-dlp at home, uploads the finished file here, and the site serves it
// to the visitor like any other download.
//
// Turned on by setting WORKER_TOKEN (20+ characters) on the server. The worker
// proves who it is with the same token. Nothing here is reachable without it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

const POLL_MAX_MS = 25_000;
const ONLINE_MS = 45_000;
const MAX_UPLOAD_BYTES = Number(process.env.WORKER_MAX_BYTES || 2 * 1024 * 1024 * 1024);
const ALLOWED_OUTPUTS = new Set(['source.mp4', 'source.mp3']);

export class WorkerError extends Error {
  constructor(code, message, raw = null) {
    super(message);
    this.name = 'WorkerError';
    this.code = code;
    this.raw = raw;
  }
}

const token = () => String(process.env.WORKER_TOKEN || '');
export const workerEnabled = () => token().length >= 20;

let lastSeen = 0;
export const workerOnline = () => workerEnabled() && Date.now() - lastSeen < ONLINE_MS;
export function workerStatus() {
  return {
    enabled: workerEnabled(),
    online: workerOnline(),
    lastSeenSecondsAgo: lastSeen ? Math.round((Date.now() - lastSeen) / 1000) : null,
  };
}

const tasks = new Map();
const pending = [];
const waiters = [];

function settle(task, error, result) {
  if (task.done) return;
  task.done = true;
  clearInterval(task.timer);
  tasks.delete(task.id);
  const index = pending.indexOf(task);
  if (index >= 0) pending.splice(index, 1);
  if (error) task.reject(error);
  else task.resolve(result || {});
}

function dispatch() {
  while (pending.length && waiters.length) {
    const waiter = waiters.shift();
    clearTimeout(waiter.timer);
    const task = pending.shift();
    if (!task || task.done) {
      waiters.unshift(waiter);
      waiter.timer = setTimeout(waiter.onTimeout, waiter.remaining());
      continue;
    }
    task.status = 'running';
    task.lastActivity = Date.now();
    waiter.res.json({ id: task.id, type: task.type, payload: task.payload });
  }
}

// Asks the worker to do something. Resolves with the worker's result, or
// rejects with a WorkerError ('worker_unavailable' means nobody picked it up).
export function runWorkerTask(type, payload, options = {}) {
  const { dir = null, outName = null, onProgress = () => {}, claimMs = 25_000, idleMs = 120_000, totalMs = 30 * 60_000 } = options;
  return new Promise((resolve, reject) => {
    if (!workerOnline()) {
      reject(new WorkerError('worker_unavailable', 'Your PC is not connected.'));
      return;
    }
    const task = {
      id: crypto.randomUUID(),
      type,
      payload,
      dir,
      outName,
      onProgress,
      status: 'pending',
      createdAt: Date.now(),
      lastActivity: Date.now(),
      done: false,
      resolve,
      reject,
    };
    tasks.set(task.id, task);
    pending.push(task);
    task.timer = setInterval(() => {
      const now = Date.now();
      if (task.status === 'pending' && now - task.createdAt > claimMs) {
        settle(task, new WorkerError('worker_unavailable', 'Your PC did not pick the job up.'));
      } else if (task.status === 'running' && now - task.lastActivity > idleMs) {
        settle(task, new WorkerError('worker_lost', 'Your PC stopped responding.'));
      } else if (now - task.createdAt > totalMs) {
        settle(task, new WorkerError('worker_timeout', 'The job took too long.'));
      }
    }, 2000);
    dispatch();
  });
}

function authorized(req) {
  const given = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const expected = token();
  if (!expected || !given) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function workerRouter() {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!workerEnabled()) {
      res.status(404).json({ error: 'off' });
      return;
    }
    if (!authorized(req)) {
      res.status(401).json({ error: 'bad token' });
      return;
    }
    lastSeen = Date.now();
    next();
  });

  router.get('/next', (req, res) => {
    const wait = Math.min(POLL_MAX_MS, Math.max(0, Number(req.query.wait || 0) * 1000));
    const waiter = { res, deadline: Date.now() + wait };
    waiter.remaining = () => Math.max(0, waiter.deadline - Date.now());
    waiter.onTimeout = () => {
      const index = waiters.indexOf(waiter);
      if (index >= 0) waiters.splice(index, 1);
      lastSeen = Date.now();
      res.status(204).end();
    };
    waiter.timer = setTimeout(waiter.onTimeout, wait);
    waiters.push(waiter);
    req.on('close', () => {
      const index = waiters.indexOf(waiter);
      if (index >= 0) {
        waiters.splice(index, 1);
        clearTimeout(waiter.timer);
      }
    });
    dispatch();
  });

  router.post('/tasks/:id/progress', express.json({ limit: '20kb' }), (req, res) => {
    const task = tasks.get(req.params.id);
    if (!task) {
      res.status(404).json({ error: 'gone' });
      return;
    }
    task.lastActivity = Date.now();
    try {
      task.onProgress(req.body || {});
    } catch {
      // Progress is best effort.
    }
    res.json({ ok: true });
  });

  router.put('/tasks/:id/file', (req, res) => {
    const task = tasks.get(req.params.id);
    if (!task || !task.dir || !ALLOWED_OUTPUTS.has(task.outName)) {
      res.status(404).json({ error: 'gone' });
      return;
    }
    const target = path.join(task.dir, task.outName);
    const out = fs.createWriteStream(target);
    let bytes = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      task.lastActivity = Date.now();
      if (bytes > MAX_UPLOAD_BYTES && !aborted) {
        aborted = true;
        out.destroy();
        fs.rm(target, { force: true }, () => {});
        res.status(413).json({ error: 'too big' });
        req.destroy();
      }
    });
    req.on('aborted', () => {
      aborted = true;
      out.destroy();
      fs.rm(target, { force: true }, () => {});
    });
    out.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'write failed' });
    });
    out.on('finish', () => {
      if (!aborted && !res.headersSent) res.json({ ok: true, bytes });
    });
    req.pipe(out);
  });

  router.post('/tasks/:id/complete', express.json({ limit: '2mb' }), (req, res) => {
    const task = tasks.get(req.params.id);
    if (!task) {
      res.status(404).json({ error: 'gone' });
      return;
    }
    const body = req.body || {};
    if (body.ok) settle(task, null, body.result || {});
    else settle(task, new WorkerError('task_failed', 'The worker could not finish the job.', String(body.error || '').slice(-4000)));
    res.json({ ok: true });
  });

  return router;
}
