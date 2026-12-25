import React, { useEffect, useState } from 'react';
import { sfx } from './sfx.js';

const MESSAGES = {
  not_configured: 'Sign-in is not set up for that provider yet.',
  cancelled: 'Sign-in was cancelled. Try again whenever you are ready.',
  state: 'That sign-in attempt expired. Please try again.',
  no_code: 'The provider did not send a sign-in code. Please try again.',
  token: 'The provider refused the sign-in. Please try again.',
  profile: 'We could not read your profile from the provider. Please try again.',
  error: 'Something went wrong while signing in. Please try again.',
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M23 12.27c0-.8-.07-1.56-.2-2.3H12v4.35h6.17a5.28 5.28 0 0 1-2.29 3.47v2.88h3.7C21.74 18.7 23 15.7 23 12.27Z" />
      <path fill="#34A853" d="M12 23.5c3.1 0 5.7-1.03 7.6-2.8l-3.7-2.88c-1.03.69-2.35 1.1-3.9 1.1-3 0-5.54-2.02-6.45-4.74H1.74v2.97A11.5 11.5 0 0 0 12 23.5Z" />
      <path fill="#FBBC05" d="M5.55 14.18a6.9 6.9 0 0 1 0-4.36V6.85H1.74a11.5 11.5 0 0 0 0 10.3l3.81-2.97Z" />
      <path fill="#EA4335" d="M12 5.08c1.69 0 3.2.58 4.4 1.72l3.28-3.28C17.7 1.67 15.1.5 12 .5A11.5 11.5 0 0 0 1.74 6.85l3.81 2.97C6.46 7.1 9 5.08 12 5.08Z" />
    </svg>
  );
}

function DiscordMark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M20.3 4.4A19.7 19.7 0 0 0 15.4 3l-.24.5a18.3 18.3 0 0 0-6.32 0L8.6 3a19.7 19.7 0 0 0-4.9 1.4C.6 9 0 13.5.3 18a19.9 19.9 0 0 0 6 3l1.3-2.1a12.9 12.9 0 0 1-2-.97l.5-.38a14.2 14.2 0 0 0 12.2 0l.5.38c-.64.38-1.3.7-2 .97l1.3 2.1a19.8 19.8 0 0 0 6-3c.4-5.2-.7-9.7-3.8-13.6ZM8.5 15.3c-1.2 0-2.2-1.1-2.2-2.5s1-2.5 2.2-2.5 2.2 1.1 2.2 2.5-1 2.5-2.2 2.5Zm7 0c-1.2 0-2.2-1.1-2.2-2.5s1-2.5 2.2-2.5 2.2 1.1 2.2 2.5-1 2.5-2.2 2.5Z"
      />
    </svg>
  );
}

export default function Login({ me }) {
  const [message, setMessage] = useState(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('login_error');
    if (code) {
      setMessage(MESSAGES[code] || MESSAGES.error);
      sfx('error');
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const providers = me?.providers || [];

  return (
    <main className="login">
      <div className="login__card">
        <div className="login__glow" aria-hidden="true" />
        <p className="login__kicker">Members only</p>
        <h1 className="login__title">
          sinxy&apos;s <span>site</span>
        </h1>
        <p className="login__lede">Sign in with Google or Discord to use the downloader and the converter.</p>

        {message ? (
          <p className="login__error" role="alert">
            {message}
          </p>
        ) : null}

        {providers.length ? (
          <div className="login__buttons">
            {providers.map((provider) => (
              <a
                key={provider.key}
                className={`login__btn login__btn--${provider.key}`}
                href={`/auth/${provider.key}`}
                data-sfx="login"
              >
                {provider.key === 'google' ? <GoogleMark /> : <DiscordMark />}
                <span>Continue with {provider.label}</span>
              </a>
            ))}
          </div>
        ) : (
          <p className="login__error" role="alert">
            Sign-in is not set up on this server yet. The owner needs to add a Google or Discord app in the server settings.
          </p>
        )}

        <p className="login__fine">We only read your name and picture to say hello. Nothing is posted anywhere.</p>
      </div>
    </main>
  );
}
