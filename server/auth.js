// Sign in with Google or Discord. No database: the session lives in a signed
// cookie. Sign-in is enforced as soon as at least one provider is configured
// (GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET, and/or DISCORD_CLIENT_ID +
// DISCORD_CLIENT_SECRET). Set REQUIRE_LOGIN=1 to enforce it even before then.

import crypto from 'node:crypto';

const SESSION_COOKIE = 'sx_session';
const OAUTH_COOKIE = 'sx_oauth';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const OAUTH_MS = 10 * 60 * 1000;

let warnedSecret = false;
function secret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) return process.env.SESSION_SECRET;
  if (!secret.generated) {
    secret.generated = crypto.randomBytes(32).toString('hex');
    if (!warnedSecret) {
      warnedSecret = true;
      console.warn('[sinxy] SESSION_SECRET is not set. Using a random one, so everyone is signed out whenever the server restarts.');
    }
  }
  return secret.generated;
}

const PROVIDERS = {
  google: {
    label: 'Google',
    idEnv: 'GOOGLE_CLIENT_ID',
    secretEnv: 'GOOGLE_CLIENT_SECRET',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile',
    extra: { prompt: 'select_account' },
    toUser: (data) => ({
      id: String(data.sub || ''),
      name: data.name || data.email || 'Google user',
      avatar: typeof data.picture === 'string' && data.picture.startsWith('https://') ? data.picture : null,
    }),
  },
  discord: {
    label: 'Discord',
    idEnv: 'DISCORD_CLIENT_ID',
    secretEnv: 'DISCORD_CLIENT_SECRET',
    authUrl: 'https://discord.com/oauth2/authorize',
    tokenUrl: 'https://discord.com/api/oauth2/token',
    userUrl: 'https://discord.com/api/users/@me',
    scope: 'identify',
    extra: {},
    toUser: (data) => ({
      id: String(data.id || ''),
      name: data.global_name || data.username || 'Discord user',
      avatar: data.avatar && data.id ? `https://cdn.discordapp.com/avatars/${data.id}/${data.avatar}.png?size=64` : null,
    }),
  },
};

export function configuredProviders() {
  return Object.entries(PROVIDERS)
    .filter(([, provider]) => process.env[provider.idEnv] && process.env[provider.secretEnv])
    .map(([key]) => key);
}

export function authEnabled() {
  return configuredProviders().length > 0 || process.env.REQUIRE_LOGIN === '1';
}

/* ------------------------------ signed cookies ------------------------------ */

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verify(token) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function setCookie(res, name, value, { maxAgeMs, secure }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (maxAgeMs !== undefined) parts.push(`Max-Age=${Math.floor(maxAgeMs / 1000)}`);
  if (secure) parts.push('Secure');
  const existing = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(existing) ? existing : existing ? [existing] : []), parts.join('; ')]);
}

export function getSession(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const payload = verify(token);
  return payload && payload.kind === 'session' ? payload : null;
}

/* --------------------------------- helpers --------------------------------- */

function baseUrl(req) {
  const fromEnv = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(fromEnv)) return fromEnv;
  return `${req.protocol}://${req.get('host')}`;
}

function redirectUri(req, provider) {
  return `${baseUrl(req)}/auth/${provider}/callback`;
}

function publicUser(session) {
  return session ? { name: session.name, avatar: session.avatar || null, provider: session.provider } : null;
}

/* ------------------------------- middleware -------------------------------- */

export function requireLogin(req, res, next) {
  if (!authEnabled() || getSession(req)) {
    next();
    return;
  }
  res.status(401).json({ error: { message: 'Sign in to use this.', detail: 'Use Google or Discord on the sign-in screen.', code: 'auth_required' } });
}

export function mountAuth(app) {
  app.get('/api/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const providers = configuredProviders();
    res.json({
      authRequired: authEnabled(),
      configured: providers.length > 0,
      providers: providers.map((key) => ({ key, label: PROVIDERS[key].label })),
      user: publicUser(getSession(req)),
    });
  });

  app.get('/auth/:provider', (req, res) => {
    const key = req.params.provider;
    const provider = PROVIDERS[key];
    if (!provider || !configuredProviders().includes(key)) {
      res.redirect('/?login_error=not_configured');
      return;
    }
    const state = crypto.randomBytes(24).toString('hex');
    const secure = baseUrl(req).startsWith('https://');
    setCookie(res, OAUTH_COOKIE, sign({ kind: 'oauth', state, provider: key, exp: Date.now() + OAUTH_MS }), {
      maxAgeMs: OAUTH_MS,
      secure,
    });
    const params = new URLSearchParams({
      client_id: process.env[provider.idEnv],
      redirect_uri: redirectUri(req, key),
      response_type: 'code',
      scope: provider.scope,
      state,
      ...provider.extra,
    });
    res.redirect(`${provider.authUrl}?${params.toString()}`);
  });

  app.get('/auth/:provider/callback', async (req, res) => {
    const key = req.params.provider;
    const provider = PROVIDERS[key];
    const fail = (reason) => res.redirect(`/?login_error=${encodeURIComponent(reason)}`);
    try {
      if (!provider || !configuredProviders().includes(key)) return fail('not_configured');
      if (req.query.error) return fail('cancelled');

      const saved = verify(parseCookies(req.headers.cookie)[OAUTH_COOKIE]);
      const state = String(req.query.state || '');
      if (!saved || saved.kind !== 'oauth' || saved.provider !== key || !state || saved.state !== state) return fail('state');
      const code = String(req.query.code || '');
      if (!code) return fail('no_code');

      const tokenResponse = await fetch(provider.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          client_id: process.env[provider.idEnv],
          client_secret: process.env[provider.secretEnv],
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri(req, key),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const tokens = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok || !tokens.access_token) return fail('token');

      const userResponse = await fetch(provider.userUrl, {
        headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      const raw = await userResponse.json().catch(() => ({}));
      if (!userResponse.ok) return fail('profile');
      const user = provider.toUser(raw);
      if (!user.id) return fail('profile');

      const secure = baseUrl(req).startsWith('https://');
      setCookie(
        res,
        SESSION_COOKIE,
        sign({
          kind: 'session',
          sub: `${key}:${user.id}`,
          provider: key,
          name: String(user.name).slice(0, 80),
          avatar: user.avatar,
          exp: Date.now() + SESSION_MS,
        }),
        { maxAgeMs: SESSION_MS, secure },
      );
      setCookie(res, OAUTH_COOKIE, '', { maxAgeMs: 0, secure });
      res.redirect('/');
    } catch (error) {
      console.warn(`[sinxy] Sign-in failed (${key}): ${error.message}`);
      fail('error');
    }
  });

  app.post('/auth/logout', (req, res) => {
    const secure = baseUrl(req).startsWith('https://');
    setCookie(res, SESSION_COOKIE, '', { maxAgeMs: 0, secure });
    res.json({ ok: true });
  });
}
