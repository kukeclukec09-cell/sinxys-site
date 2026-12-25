import './env.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { mountAuth, requireLogin, getSession, authEnabled } from './auth.js';
import { workerRouter, workerStatus } from './worker.js';
import {
  UserError,
  toPublicError,
  inspectLink,
  createJob,
  getJob,
  getDownload,
  cookieStatus,
  recentToolErrors,
} from './downloader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '16kb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

mountAuth(app);

// The home worker proves itself with WORKER_TOKEN, not with a sign-in.
app.use('/worker', workerRouter());

// Public: just "is it up". The details are only for signed-in people.
app.get('/api/health', (req, res) => {
  if (authEnabled() && !getSession(req)) {
    res.json({ ok: true });
    return;
  }
  res.json({ ok: true, name: "sinxy's site", youtubeCookies: cookieStatus(), homeWorker: workerStatus(), lastYtDlpErrors: recentToolErrors() });
});

// Everything else under /api needs a signed-in user once sign-in is set up.
app.use('/api', requireLogin);

app.post('/api/inspect', async (req, res, next) => {
  try {
    const data = await inspectLink(req.body?.url);
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  } catch (error) {
    next(error);
  }
});

app.post('/api/jobs', (req, res, next) => {
  try {
    const data = createJob({
      url: req.body?.url,
      mode: req.body?.mode,
      quality: req.body?.quality,
    });
    res.status(201).setHeader('Cache-Control', 'no-store');
    res.json(data);
  } catch (error) {
    next(error);
  }
});

app.get('/api/jobs/:id', (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getJob(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.get('/api/jobs/:id/file/:kind', (req, res, next) => {
  try {
    const download = getDownload(req.params.id, req.params.kind);
    res.setHeader('Cache-Control', 'private, no-store');

    res.download(download.path, download.filename, (error) => {
      if (error && !res.headersSent) next(error);
    });
  } catch (error) {
    next(error);
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: { message: 'That API route does not exist.', detail: null, code: 'not_found' } });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = error instanceof UserError ? error.status : error.status || 500;
  if (!(error instanceof UserError) && status >= 500) console.error('[sinxy] Request error:', error);
  res.status(status).json({ error: toPublicError(error instanceof UserError ? error : new UserError('Something went wrong on our side.', 'Try again in a moment.', 500, 'internal')) });
});

if (process.env.NODE_ENV === 'production') {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('[sinxy] dist/index.html is missing. Run "npm run build" first.');
    process.exit(1);
  }
  app.use(express.static(DIST, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(DIST, 'index.html'));
  });
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

app.listen(PORT, HOST, () => {
  console.log(`[sinxy] running on http://${HOST}:${PORT} (${process.env.NODE_ENV === 'production' ? 'production' : 'development'})`);
});
