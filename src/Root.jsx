import React, { useEffect, useState } from 'react';
import App from './App.jsx';
import Login from './Login.jsx';
import Particles from './Particles.jsx';

function Backdrop() {
  return (
    <>
      <div className="atmosphere" aria-hidden="true">
        <div className="atmosphere__grid" />
        <div className="atmosphere__blob atmosphere__blob--one" />
        <div className="atmosphere__blob atmosphere__blob--two" />
        <div className="atmosphere__blob atmosphere__blob--three" />
        <div className="atmosphere__vignette" />
      </div>
      <Particles />
    </>
  );
}
import { attachGlobalSfx, sfx } from './sfx.js';

function Splash({ failed, retry }) {
  return (
    <div className="splash" role="status">
      <div className="splash__ring" aria-hidden="true" />
      <p>{failed ? 'Could not reach the server.' : 'Waking the server…'}</p>
      {failed ? (
        <button type="button" className="splash__btn" onClick={retry}>
          Try again
        </button>
      ) : (
        <span className="splash__hint">The first visit after a break can take up to a minute.</span>
      )}
    </div>
  );
}

export default function Root() {
  const [state, setState] = useState({ status: 'loading', me: null });

  const load = () => {
    setState({ status: 'loading', me: null });
    fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' })
      .then((response) => response.json())
      .then((me) => setState({ status: 'ready', me }))
      .catch(() => setState({ status: 'failed', me: null }));
  };

  useEffect(() => {
    load();
    const detach = attachGlobalSfx();

    // If the sign-in runs out mid-session, go back to the sign-in screen.
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await original(...args);
      const target = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      if (response.status === 401 && target.startsWith('/api/') && !target.startsWith('/api/me')) {
        window.location.reload();
      }
      return response;
    };
    return () => {
      detach();
      window.fetch = original;
    };
  }, []);

  useEffect(() => {
    if (state.status === 'ready' && state.me?.user) sfx('toggle');
  }, [state.status]);

  const logout = async () => {
    try {
      await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } finally {
      window.location.reload();
    }
  };

  let body;
  if (state.status === 'loading') body = <Splash />;
  else if (state.status === 'failed') body = <Splash failed retry={load} />;
  else if (state.me.authRequired && !state.me.user) body = <Login me={state.me} />;
  else body = <App user={state.me.user} signInEnabled={state.me.authRequired} signInConfigured={state.me.configured} onLogout={logout} />;

  const inApp = state.status === 'ready' && !(state.me.authRequired && !state.me.user);
  return (
    <>
      {inApp ? null : <Backdrop />}
      {body}
    </>
  );
}
