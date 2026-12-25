import { useCallback, useEffect, useRef, useState } from 'react';
import Converter from './Converter.jsx';
import Shop from './Shop.jsx';
import Particles from './Particles.jsx';
import { isMuted, onMuteChange, setMuted, sfx } from './sfx.js';

const SAMPLES = {
  tiktok: {
    label: 'a TikTok clip',
    url: 'https://www.tiktok.com/@tiktok/video/7106594312292453675',
  },
  youtube: {
    label: 'a YouTube clip',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  },
  spotify: {
    label: 'a Spotify song',
    url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
  },
};

const MODES = [
  {
    id: 'mp3',
    title: 'MP3',
    subtitle: 'Audio only',
    detail: 'Just the sound, at 320 kbps.',
    Icon: AudioIcon,
  },
  {
    id: 'mp4',
    title: 'MP4',
    subtitle: 'Video with sound',
    detail: 'The clip as an MP4.',
    Icon: VideoIcon,
  },
];

const MODE_SHORT = { mp3: 'MP3 · 320 kbps', mp4: 'MP4' };
const TICKER_ITEMS = [
  'MP3 · 320 kbps',
  'MP4 · 1080p',
  'MP4 · 1440p',
  'TikTok · no watermark',
  'YouTube · Shorts too',
  'Spotify · songs as MP3',
  'Instagram · reels and posts',
  'Convert · .aep and .ffx versions',
];

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */

function StarMark({ className = '' }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path
        d="M16 1c1.4 8.2 6.8 13.6 15 15-8.2 1.4-13.6 6.8-15 15-1.4-8.2-6.8-13.6-15-15C9.2 14.6 14.6 9.2 16 1Z"
        fill="currentColor"
      />
    </svg>
  );
}

function Stroke({ children, className = '', size = 18 }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

function ArrowIcon(props) {
  return (
    <Stroke {...props}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Stroke>
  );
}

function DownloadIcon(props) {
  return (
    <Stroke {...props}>
      <path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M5 20h14" />
    </Stroke>
  );
}

function LinkIcon(props) {
  return (
    <Stroke {...props}>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
    </Stroke>
  );
}

function ClipIcon(props) {
  return (
    <Stroke {...props}>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4.5V3h6v1.5M9 10h6M9 14h6M9 18h3" />
    </Stroke>
  );
}

function AudioIcon(props) {
  return (
    <Stroke {...props}>
      <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" />
    </Stroke>
  );
}

function VideoIcon(props) {
  return (
    <Stroke {...props}>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="m10 9 5 3-5 3V9Z" fill="currentColor" stroke="none" />
    </Stroke>
  );
}

function CheckIcon(props) {
  return (
    <Stroke {...props} size={props.size || 14}>
      <path d="m5 12.5 4.2 4.2L19 7" />
    </Stroke>
  );
}

function PlatformIcon({ platform }) {
  if (platform === 'youtube') {
    return (
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
        <rect x="1.5" y="4.5" width="21" height="15" rx="5" fill="currentColor" />
        <path d="M10 8.6v6.8l5.8-3.4L10 8.6Z" fill="#0a0614" />
      </svg>
    );
  }
  if (platform === 'tiktok') {
    return (
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
        <path
          fill="currentColor"
          d="M15.8 2.5c.4 2.7 2 4.4 4.7 4.6v3.2c-1.8 0-3.4-.6-4.8-1.7v6.7c0 4-2.9 6.4-6.2 6.4-3.2 0-5.7-2.3-5.7-5.7 0-3.3 2.6-5.8 6.1-5.8.4 0 .8 0 1.2.1v3.4c-.4-.1-.8-.2-1.2-.2-1.5 0-2.7 1.1-2.7 2.5s1.2 2.4 2.5 2.4c1.6 0 2.8-1.1 2.8-3.1V2.5h3.3Z"
        />
      </svg>
    );
  }
  if (platform === 'instagram') {
    return (
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
        <rect x="3" y="3" width="18" height="18" rx="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle cx="12" cy="12" r="4.1" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle cx="17.2" cy="6.8" r="1.2" fill="currentColor" />
      </svg>
    );
  }
  if (platform === 'spotify') {
    return (
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="10.5" fill="currentColor" />
        <path d="M6.6 9.4c3.7-1.1 7.9-.8 11 .9" fill="none" stroke="#0a0614" strokeWidth="1.9" strokeLinecap="round" />
        <path d="M7.2 12.5c3.1-.9 6.4-.6 9.1.9" fill="none" stroke="#0a0614" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M7.9 15.3c2.5-.7 5-.4 7.2.8" fill="none" stroke="#0a0614" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function formatDuration(seconds) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total <= 0) return '';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, '0');
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${secs}`;
  return `${minutes}:${secs}`;
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  if (value < 1024 * 1024 * 1024) {
    const mb = value / (1024 * 1024);
    return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  }
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function qualityValue(label) {
  if (!label) return null;
  if (label === '4K') return 2160;
  const match = String(label).match(/^(\d+)p$/);
  return match ? Number(match[1]) : null;
}

function detectPlatform(text) {
  if (/youtu\.?be/i.test(text)) return 'youtube';
  if (/tiktok/i.test(text)) return 'tiktok';
  if (/instagram|instagr\.am/i.test(text)) return 'instagram';
  if (/spotify/i.test(text)) return 'spotify';
  return null;
}

function platformName(platform) {
  if (platform === 'youtube') return 'YouTube';
  if (platform === 'tiktok') return 'TikTok';
  if (platform === 'instagram') return 'Instagram';
  if (platform === 'spotify') return 'Spotify';
  return 'Link';
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function normalizeError(error) {
  if (error && typeof error === 'object' && !(error instanceof Error) && typeof error.message === 'string') {
    return { message: error.message, detail: error.detail || null };
  }
  return { message: 'We could not reach the server.', detail: 'Check your connection and try again in a moment.' };
}

function validateLink(value) {
  if (!value) {
    return { message: 'Paste a link first.', detail: 'Copy a YouTube, TikTok, or Instagram link, or a Spotify song link, and drop it in the box above.' };
  }
  if (!/(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|instagr\.am|spotify\.com|spotify\.link)/i.test(value)) {
    return {
      message: 'That link is not from YouTube, TikTok, Instagram, or Spotify.',
      detail: 'Paste a full youtube.com, youtu.be, tiktok.com, instagram.com, or open.spotify.com link.',
    };
  }
  return null;
}

function qualityHelp(meta, quality, mode) {
  if (mode === 'mp3') return 'Quality is set by the MP3 encoder. Nothing to pick here.';
  if (meta?.platform === 'instagram') return 'Instagram decides the quality. You get the best it offers.';
  const label = `${quality}p`;
  const best = meta?.bestQuality;
  if (!best) return 'We take the best clean format up to your pick.';
  const bestValue = qualityValue(best);
  const wanted = Number(quality);
  if (bestValue && bestValue < wanted) {
    return `This link tops out at ${best}. You will get ${best} instead of ${label}.`;
  }
  if (bestValue === wanted) {
    return `${label} is the best this link offers, so that is exactly what you get.`;
  }
  return `This link goes up to ${best}. We take the best clean file up to ${label}.`;
}

function stageHint(job) {
  if (!job) return '';
  if (job.status === 'queued') return 'Finding a free spot in line.';
  if (job.status === 'reading') return 'Looking up the title, thumbnail, and formats.';
  if (job.status === 'downloading') {
    return job.transfer ? `${job.transfer} · keep this tab open.` : 'Keep this tab open while the file comes in.';
  }
  if (job.status === 'processing') return 'A little ffmpeg magic. Almost there.';
  return '';
}

/* ------------------------------------------------------------------ */
/* Page art                                                            */
/* ------------------------------------------------------------------ */

function OrbArt() {
  const ticks = Array.from({ length: 72 }, (_, index) => {
    const angle = (index * 5 * Math.PI) / 180;
    const inner = index % 6 === 0 ? 236 : 242;
    const outer = index % 6 === 0 ? 249 : 246;
    return {
      x1: (280 + Math.cos(angle) * inner).toFixed(1),
      y1: (280 + Math.sin(angle) * inner).toFixed(1),
      x2: (280 + Math.cos(angle) * outer).toFixed(1),
      y2: (280 + Math.sin(angle) * outer).toFixed(1),
      strong: index % 6 === 0,
    };
  });

  return (
    <div className="orb" aria-hidden="true">
      <div className="orb__bloom" />
      <svg className="orb__svg" viewBox="0 0 560 560" role="presentation">
        <defs>
          <radialGradient id="orbCore" cx="38%" cy="32%" r="76%">
            <stop offset="0" stopColor="#fff5ff" />
            <stop offset="0.12" stopColor="#f0c8ff" />
            <stop offset="0.3" stopColor="#b35cff" />
            <stop offset="0.53" stopColor="#5b1fe0" />
            <stop offset="0.76" stopColor="#1d0a47" />
            <stop offset="1" stopColor="#080411" />
          </radialGradient>
          <linearGradient id="orbRim" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff8ce1" />
            <stop offset="0.5" stopColor="#b06bff" />
            <stop offset="1" stopColor="#5d72ff" />
          </linearGradient>
          <linearGradient id="orbSheen" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.55" />
            <stop offset="0.5" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
          <filter id="softGlow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="18" />
          </filter>
          <filter id="tinyGlow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <path id="orbTextPath" d="M 280,280 m -205,0 a 205,205 0 1,1 410,0 a 205,205 0 1,1 -410,0" />
        </defs>

        <circle cx="280" cy="280" r="154" fill="#9a4dff" opacity="0.55" filter="url(#softGlow)" />

        <g className="orb__ring orb__ring--outer">
          {ticks.map((tick, index) => (
            <line
              key={index}
              x1={tick.x1}
              y1={tick.y1}
              x2={tick.x2}
              y2={tick.y2}
              stroke={tick.strong ? 'rgba(244,225,255,.8)' : 'rgba(200,160,255,.38)'}
              strokeWidth={tick.strong ? 1.5 : 1}
              strokeLinecap="round"
            />
          ))}
        </g>

        <circle cx="280" cy="280" r="222" fill="none" stroke="rgba(202,162,255,.24)" strokeWidth="1" />
        <g className="orb__ring orb__ring--dash">
          <circle
            cx="280"
            cy="280"
            r="188"
            fill="none"
            stroke="url(#orbRim)"
            strokeWidth="1.4"
            strokeDasharray="2 11"
            opacity="0.85"
          />
        </g>

        <ellipse
          cx="280"
          cy="280"
          rx="262"
          ry="84"
          fill="none"
          stroke="rgba(185,124,255,.38)"
          strokeWidth="1"
          transform="rotate(-24 280 280)"
        />
        <ellipse
          cx="280"
          cy="280"
          rx="252"
          ry="68"
          fill="none"
          stroke="rgba(255,120,220,.26)"
          strokeWidth="1"
          transform="rotate(38 280 280)"
        />

        <text className="orb__caption" aria-hidden="true">
          <textPath href="#orbTextPath" startOffset="0">
            {"SINXY'S SITE ✦ SAVE WHAT MOVES YOU ✦ "}
          </textPath>
        </text>

        <circle cx="280" cy="280" r="150" fill="url(#orbCore)" stroke="url(#orbRim)" strokeWidth="1.8" />
        <ellipse cx="230" cy="218" rx="78" ry="34" fill="url(#orbSheen)" transform="rotate(-28 230 218)" />

        <path
          className="orb__star"
          d="M280 214c3.4 30.5 22.1 49.2 52.6 52.6-30.5 3.4-49.2 22.1-52.6 52.6-3.4-30.5-22.1-49.2-52.6-52.6 30.5-3.4 49.2-22.1 52.6-52.6Z"
          fill="#fff"
          filter="url(#tinyGlow)"
        />

        <circle cx="408" cy="156" r="5" fill="#ffb0ef" filter="url(#tinyGlow)" />
        <circle cx="128" cy="368" r="3.5" fill="#c8a2ff" filter="url(#tinyGlow)" />
      </svg>

      <span className="orb__pin orb__pin--a">1080p / 1440p</span>
      <span className="orb__pin orb__pin--b">MP3 / MP4</span>
    </div>
  );
}

function Notice({ error }) {
  return (
    <div className="notice" role="alert">
      <span className="notice__mark" aria-hidden="true">
        !
      </span>
      <div>
        <strong>{error.message}</strong>
        {error.detail ? <p>{error.detail}</p> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

export default function App({ user = null, signInEnabled = false, signInConfigured = true, onLogout = null }) {
  const [view, setView] = useState('download');
  const [muted, setMutedState] = useState(isMuted());
  const [url, setUrl] = useState('');
  const [meta, setMeta] = useState(null);
  const [inspectState, setInspectState] = useState('idle');
  const [mode, setMode] = useState('mp4');
  const [quality, setQuality] = useState('1080');
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => onMuteChange(setMutedState), []);
  useEffect(() => {
    if (job?.status === 'done') sfx('success');
    if (job?.status === 'error') sfx('error');
  }, [job?.status]);
  useEffect(() => {
    if (error) sfx('error');
  }, [error]);
  useEffect(() => {
    if (job?.status === 'queued' || job?.status === 'reading') sfx('start');
  }, [job?.id]);

  function openView(next) {
    if (next === view) return;
    setView(next);
    sfx('tab');
  }

  const inputRef = useRef(null);
  const cursorRef = useRef(null);
  const inspectAbort = useRef(null);
  const pollRef = useRef({ timer: null, controller: null });

  const isRunning = Boolean(job && !['done', 'error'].includes(job.status));
  const isLocked = isRunning || inspectState === 'loading';
  const detected = detectPlatform(url);

  const stopPolling = useCallback(() => {
    const poll = pollRef.current;
    if (poll.timer) {
      clearTimeout(poll.timer);
      poll.timer = null;
    }
    if (poll.controller) {
      poll.controller.abort();
      poll.controller = null;
    }
  }, []);

  const startPolling = useCallback(
    (id) => {
      stopPolling();
      const controller = new AbortController();
      pollRef.current.controller = controller;

      const tick = async () => {
        try {
          const response = await fetch(`/api/jobs/${id}`, { signal: controller.signal, cache: 'no-store' });
          const data = await readJson(response);
          if (controller.signal.aborted) return;

          if (!response.ok) {
            if (response.status === 404 || data.error?.code === 'job_gone') {
              setJob({
                status: 'error',
                stage: 'Stopped',
                files: [],
                error: normalizeError(data.error || { message: 'That download got lost.', detail: 'Start it again.' }),
              });
              pollRef.current.controller = null;
              return;
            }
          } else {
            setJob(data);
            if (data.status === 'done' || data.status === 'error') {
              pollRef.current.controller = null;
              return;
            }
          }
        } catch {
          if (controller.signal.aborted) return;
        }
        pollRef.current.timer = setTimeout(tick, 650);
      };

      tick();
    },
    [stopPolling],
  );

  useEffect(
    () => () => {
      stopPolling();
      inspectAbort.current?.abort();
    },
    [stopPolling],
  );

  useEffect(() => {
    const element = cursorRef.current;
    if (!element) return undefined;
    if (!window.matchMedia('(pointer: fine)').matches) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;

    let frame = 0;
    let x = 0;
    let y = 0;

    const move = (event) => {
      x = event.clientX;
      y = event.clientY;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        element.classList.add('is-on');
      });
    };

    window.addEventListener('pointermove', move, { passive: true });
    return () => {
      window.removeEventListener('pointermove', move);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  function replaceUrl(next) {
    setUrl(next);
    setError(null);
    if (inspectAbort.current) {
      inspectAbort.current.abort();
      inspectAbort.current = null;
    }
    if (inspectState === 'loading') setInspectState('idle');
    if (meta || job) {
      stopPolling();
      setMeta(null);
      setJob(null);
    }
  }

  function handleUrlChange(event) {
    replaceUrl(event.target.value);
  }

  async function handlePaste() {
    try {
      const text = await navigator.clipboard.readText();
      if (typeof text === 'string' && text.trim()) {
        replaceUrl(text.trim());
        inputRef.current?.focus();
      }
    } catch {
      setError({
        message: 'Clipboard access is blocked.',
        detail: 'Click the box and paste with Ctrl+V (or Cmd+V).',
      });
      inputRef.current?.focus();
    }
  }

  async function inspectUrl(rawValue) {
    const value = String(rawValue ?? url).trim();
    const clientError = validateLink(value);
    if (clientError) {
      setError(clientError);
      inputRef.current?.focus();
      return;
    }

    stopPolling();
    if (inspectAbort.current) inspectAbort.current.abort();
    const controller = new AbortController();
    inspectAbort.current = controller;

    setJob(null);
    setMeta(null);
    setError(null);
    setInspectState('loading');

    try {
      const response = await fetch('/api/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: value }),
        signal: controller.signal,
      });
      const data = await readJson(response);
      if (!response.ok) {
        throw data.error || { message: 'We could not read that link.', detail: 'Try again in a moment.' };
      }
      if (controller.signal.aborted) return;
      setMeta(data);
      if (data.platform === 'spotify') setMode('mp3');
      setInspectState('success');
    } catch (caught) {
      if (caught?.name === 'AbortError') return;
      setInspectState('idle');
      setError(normalizeError(caught));
    } finally {
      if (inspectAbort.current === controller) inspectAbort.current = null;
    }
  }

  function handleInspect(event) {
    event.preventDefault();
    inspectUrl();
  }

  function useSample(sample) {
    replaceUrl(sample.url);
    inspectUrl(sample.url);
  }

  function chooseMode(next) {
    if (isRunning) return;
    setMode(next);
    if (error) setError(null);
    if (job && ['done', 'error'].includes(job.status)) {
      stopPolling();
      setJob(null);
    }
  }

  function chooseQuality(next) {
    if (isRunning) return;
    setQuality(next);
    if (error) setError(null);
    if (job && ['done', 'error'].includes(job.status)) {
      stopPolling();
      setJob(null);
    }
  }

  async function handleDownload() {
    if (!meta || isRunning) return;
    stopPolling();
    setError(null);
    setJob({ status: 'queued', progress: 2, stage: 'In line', mode, quality, files: [] });

    try {
      const response = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: meta.url, mode, quality }),
      });
      const data = await readJson(response);
      if (!response.ok) {
        throw data.error || { message: 'We could not start that download.', detail: 'Try again in a moment.' };
      }
      setJob(data);
      startPolling(data.id);
    } catch (caught) {
      setJob({ status: 'error', stage: 'Stopped', files: [], error: normalizeError(caught) });
    }
  }

  const qualityCopy = qualityHelp(meta, quality, mode);
  const actionMeta = mode === 'mp3' ? MODE_SHORT.mp3 : `${MODE_SHORT[mode]} · ${quality}p`;

  return (
    <div className="page" id="top">
      <div className="atmosphere" aria-hidden="true">
        <div className="atmosphere__grid" />
        <div className="atmosphere__blob atmosphere__blob--one" />
        <div className="atmosphere__blob atmosphere__blob--two" />
        <div className="atmosphere__blob atmosphere__blob--three" />
        <div className="atmosphere__vignette" />
      </div>
      <Particles />
      <div className="cursor-glow" ref={cursorRef} aria-hidden="true" />
      <div className="grain" aria-hidden="true" />

      <header className="topbar">
        <div className="topbar__inner">
          <a className="brand" href="#top" aria-label="sinxy's site, back to top">
            <StarMark className="brand__mark" />
            <span className="brand__name">sinxy&apos;s site</span>
            <span className="brand__tag">v1</span>
          </a>
          <nav className="nav" aria-label="Main">
            <a href="#downloader" onClick={() => setView('download')} className={view === 'download' ? 'is-current' : ''}>
              Downloader
            </a>
            <a href="#downloader" onClick={() => openView('convert')} className={view === 'convert' ? 'is-current' : ''}>
              Convert <span className="nav__badge">new</span>
            </a>
            <a href="#downloader" onClick={() => openView('shop')} className={view === 'shop' ? 'is-current' : ''}>
              Shop
            </a>
            <a href="#how">How it works</a>
          </nav>
          <div className="topbar__right">
            <button
              type="button"
              className="icon-btn"
              data-sfx="none"
              aria-pressed={muted}
              aria-label={muted ? 'Turn sounds on' : 'Turn sounds off'}
              title={muted ? 'Sounds are off' : 'Sounds are on'}
              onClick={() => setMuted(!muted)}
            >
              {muted ? (
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M11 5 6 9H3v6h3l5 4V5Z" />
                  <path d="m16 9 5 6m0-6-5 6" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M11 5 6 9H3v6h3l5 4V5Z" />
                  <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
                </svg>
              )}
            </button>
            {user ? (
              <div className="user-chip">
                {user.avatar ? <img src={user.avatar} alt="" referrerPolicy="no-referrer" width="26" height="26" /> : <span className="user-chip__dot" aria-hidden="true" />}
                <span className="user-chip__name" title={user.name}>{user.name}</span>
                <button type="button" className="user-chip__out" onClick={onLogout}>
                  Sign out
                </button>
              </div>
            ) : null}
            <a className="topbar__cta" href="#downloader" onClick={() => setView('download')}>
              Grab a link <ArrowIcon size={15} />
            </a>
          </div>
        </div>
      </header>

      <main>
        {!signInEnabled && !signInConfigured ? (
          <div className="setup-banner" role="note">
            Sign-in with Google or Discord is not set up yet, so anyone with the link can use this site. Add the Google/Discord
            keys in the server settings to turn the sign-in screen on.
          </div>
        ) : null}
        <div className="shell">
          <section className="hero" aria-labelledby="hero-title">
            <div className="hero__copy">
              <p className="eyebrow">
                <span className="eyebrow__dot" />
                YouTube + TikTok + Instagram + Spotify · plus an AE converter
              </p>
              <h1 className="hero__title" id="hero-title">
                <span className="hero__line">Save</span>
                <span className="hero__line hero__line--outline">the</span>
                <span className="hero__line hero__line--outline">good</span>
                <span className="hero__line">
                  stuff.
                  <StarMark className="hero__spark" />
                </span>
              </h1>
              <p className="hero__lede">
                Paste a YouTube, TikTok, Instagram, or Spotify link, pick your format, and take it with you. TikTok clips arrive{' '}
                <span className="lede__hl">without the watermark</span>.
              </p>
              <div className="hero__meta">
                <div className="hero__stat">
                  <strong>320</strong>
                  <span>kbps MP3</span>
                </div>
                <div className="hero__stat">
                  <strong>2K</strong>
                  <span>top quality</span>
                </div>
                <div className="hero__stat">
                  <strong>0</strong>
                  <span>TikTok watermarks</span>
                </div>
              </div>
            </div>
            <div className="hero__art">
              <OrbArt />
            </div>
          </section>
        </div>

        <div className="ticker" aria-hidden="true">
          <div className="ticker__track">
            {[0, 1].map((group) => (
              <div className="ticker__group" key={group}>
                {TICKER_ITEMS.map((item) => (
                  <span className="ticker__item" key={`${group}-${item}`}>
                    {item}
                    <StarMark className="ticker__star" />
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>

        <div className="shell">
          <section className="downloader" id="downloader" aria-labelledby="downloader-title">
            <div className="downloader__layout">
              <div className="downloader__intro">
                <div className="section-head">
                  <p className="kicker">The downloader</p>
                  <h2 id="downloader-title">
                    One link in.
                    <span>Your files out.</span>
                  </h2>
                  <p>Works with public YouTube videos, TikTok posts, Instagram reels, and Spotify songs. Sign in once with Google or Discord. No app to install.</p>
                </div>
                <div className="side-note">
                  <StarMark className="side-note__star" />
                  <p>No pop-ups. No fake buttons. No “premium” wall.</p>
                  <span>Just your link, your format, your file.</span>
                </div>
              </div>

              <div className="view-tabs" role="tablist" aria-label="Choose a tool">
                <span className="view-tabs__pill" style={{ '--i': ['download', 'convert', 'shop'].indexOf(view) }} aria-hidden="true" />
                <button type="button" role="tab" aria-selected={view === 'download'} className={view === 'download' ? 'is-active' : ''} data-sfx="none" onClick={() => openView('download')}>
                  <LinkIcon size={16} /> Download
                </button>
                <button type="button" role="tab" aria-selected={view === 'convert'} className={view === 'convert' ? 'is-active' : ''} data-sfx="none" onClick={() => openView('convert')}>
                  <ClipIcon size={16} /> Convert <span className="view-tabs__badge">AE</span>
                </button>
                <button type="button" role="tab" aria-selected={view === 'shop'} className={view === 'shop' ? 'is-active' : ''} data-sfx="none" onClick={() => openView('shop')}>
                  <ArrowIcon size={16} /> Shop
                </button>
              </div>

              {view === 'shop' ? (
                <Shop />
              ) : view === 'convert' ? (
                <Converter />
              ) : (
              <div className="console">
                <div className="console__inner">
                  <div className="console__bar" aria-hidden="true">
                    <div className="console__dots">
                      <span />
                      <span />
                      <span />
                    </div>
                    <p className="console__path">sinxy://grab</p>
                    <p className="console__id">TOOL_01 / READY</p>
                  </div>

                  <div className="console__body">
                    <form className="link-form" onSubmit={handleInspect} noValidate>
                      <div className="field-head">
                        <label htmlFor="link">01 / Paste the link</label>
                        {detected ? (
                          <span className={`platform-hint platform-hint--${detected}`}>
                            <PlatformIcon platform={detected} /> {platformName(detected)} link
                          </span>
                        ) : null}
                      </div>

                      <div className={`link-box ${error && !meta ? 'link-box--error' : ''}`}>
                        <LinkIcon className="link-box__icon" size={21} />
                        <input
                          id="link"
                          ref={inputRef}
                          type="url"
                          inputMode="url"
                          autoComplete="off"
                          autoCapitalize="off"
                          spellCheck="false"
                          placeholder="youtube.com/…, tiktok.com/…, instagram.com/reel/… or spotify.com/track/…"
                          value={url}
                          onChange={handleUrlChange}
                          disabled={isLocked}
                          aria-describedby="link-help"
                        />
                        <button type="button" className="paste-btn" onClick={handlePaste} disabled={isLocked}>
                          <ClipIcon size={15} />
                          Paste
                        </button>
                      </div>

                      <div className="link-row">
                        <p id="link-help" className="micro">
                          YouTube videos, Shorts, TikTok videos, Instagram reels, and Spotify song links.
                        </p>
                        <button className="load-btn" type="submit" disabled={isLocked}>
                          {inspectState === 'loading' ? (
                            <>
                              <span className="spinner" aria-hidden="true" />
                              Reading link
                            </>
                          ) : (
                            <>
                              Load link <ArrowIcon size={16} />
                            </>
                          )}
                        </button>
                      </div>
                    </form>

                    {error && !meta ? <Notice error={error} /> : null}

                    {inspectState === 'loading' && !meta ? (
                      <div className="inspecting" aria-live="polite">
                        <div className="inspecting__thumb shimmer" />
                        <div className="inspecting__lines" aria-hidden="true">
                          <span className="shimmer shimmer--line shimmer--lg" />
                          <span className="shimmer shimmer--line shimmer--md" />
                          <span className="shimmer shimmer--line shimmer--sm" />
                        </div>
                        <span className="sr-only">Reading the link…</span>
                      </div>
                    ) : null}

                    {!meta && inspectState !== 'loading' ? (
                      <>
                        <ul className="quick-specs">
                          <li>
                            <span>01</span> MP3 from YouTube or Spotify
                          </li>
                          <li>
                            <span>02</span> 1080p or 1440p MP4
                          </li>
                          <li>
                            <span>03</span> TikTok, watermark-free
                          </li>
                        </ul>
                        <div className="samples">
                          <span>No link handy? Try</span>
                          <button type="button" onClick={() => useSample(SAMPLES.youtube)}>
                            {SAMPLES.youtube.label}
                          </button>
                          <button type="button" onClick={() => useSample(SAMPLES.tiktok)}>
                            {SAMPLES.tiktok.label}
                          </button>
                          <span>or</span>
                          <button type="button" onClick={() => useSample(SAMPLES.spotify)}>
                            {SAMPLES.spotify.label}
                          </button>
                        </div>
                      </>
                    ) : null}

                    {meta ? (
                      <>
                        <article className="media-card">
                          <div className="media-card__thumb">
                            {meta.thumbnail ? (
                              <img
                                src={meta.thumbnail}
                                alt={`Thumbnail for ${meta.title}`}
                                referrerPolicy="no-referrer"
                                onError={(event) => {
                                  event.currentTarget.style.display = 'none';
                                }}
                              />
                            ) : (
                              <div className="thumb-fallback">
                                <StarMark />
                              </div>
                            )}
                            <span className="media-card__platform">
                              <PlatformIcon platform={meta.platform} />
                              {platformName(meta.platform)}
                            </span>
                            {meta.duration ? <span className="media-card__time">{formatDuration(meta.duration)}</span> : null}
                          </div>
                          <div className="media-card__info">
                            <p className="micro">Link found</p>
                            <h3>{meta.title}</h3>
                            <p className="media-card__channel">{meta.uploader}</p>
                            <div className="media-card__chips">
                              {meta.bestQuality ? <span>Best available: {meta.bestQuality}</span> : null}
                              {meta.platform === 'tiktok' ? <span className="chip--clean">No watermark</span> : null}
                              {meta.platform === 'spotify' ? <span>MP3 only · audio matched from YouTube</span> : null}
                              {meta.platform === 'instagram' ? <span>Best quality Instagram offers</span> : null}
                            </div>
                          </div>
                        </article>

                        <div className="options">
                          <div className="option-group">
                            <div className="field-head">
                              <span className="field-label" id="mode-label">
                                02 / Pick your take
                              </span>
                              <span className="micro">Choose one</span>
                            </div>
                            <div className="mode-grid" role="group" aria-labelledby="mode-label">
                              {MODES.map(({ id, title, subtitle, detail, Icon }) => {
                                const active = mode === id;
                                return (
                                  <button
                                    key={id}
                                    type="button"
                                    className={`mode-card ${active ? 'is-active' : ''}`}
                                    aria-pressed={active}
                                    onClick={() => chooseMode(id)}
                                    disabled={isRunning || (meta.platform === 'spotify' && id === 'mp4')}
                                  >
                                    <span className="option-icon">
                                      <Icon size={21} />
                                    </span>
                                    <span className="option-copy">
                                      <strong>{title}</strong>
                                      <span className="option-sub">{subtitle}</span>
                                      <span className="option-detail">
                                        {meta.platform === 'spotify' && id === 'mp4' ? 'Songs only come as MP3.' : detail}
                                      </span>
                                    </span>
                                    <span className="option-mark" aria-hidden="true">
                                      <CheckIcon size={12} />
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className={`option-group quality-block ${mode === 'mp3' || meta.platform === 'instagram' ? 'is-off' : ''}`}>
                            <div className="field-head">
                              <span className="field-label" id="quality-label">
                                03 / Choose the quality
                              </span>
                              <span className="micro">Video quality</span>
                            </div>
                            <div className="quality-grid" role="group" aria-labelledby="quality-label">
                              {[
                                { id: '1080', name: 'Full HD', detail: 'Light file, sharp playback' },
                                { id: '1440', name: '2K', detail: 'Bigger, more detail' },
                              ].map((item) => {
                                const active = quality === item.id;
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    className={`quality-card ${active ? 'is-active' : ''}`}
                                    aria-pressed={active}
                                    onClick={() => chooseQuality(item.id)}
                                    disabled={isRunning || mode === 'mp3' || meta.platform === 'instagram'}
                                  >
                                    <span className="quality-card__num">
                                      {item.id}
                                      <em>p</em>
                                    </span>
                                    <span className="option-copy">
                                      <strong>{item.name}</strong>
                                      <span className="option-detail">{item.detail}</span>
                                    </span>
                                    <span className="option-mark" aria-hidden="true">
                                      <CheckIcon size={12} />
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                            <p className="micro quality-note">{qualityCopy}</p>
                          </div>
                        </div>

                        <div className="action-row">
                          <button className="grab-btn" type="button" onClick={handleDownload} disabled={isRunning}>
                            {isRunning ? (
                              <>
                                <span className="spinner" aria-hidden="true" />
                                {job.stage}
                              </>
                            ) : job?.status === 'error' ? (
                              <>
                                Try again <ArrowIcon />
                              </>
                            ) : job?.status === 'done' ? (
                              <>
                                Grab it again <ArrowIcon />
                              </>
                            ) : (
                              <>
                                <DownloadIcon size={20} />
                                Grab it
                                <span className="grab-btn__meta">{actionMeta}</span>
                              </>
                            )}
                          </button>
                          <p className="micro action-note">
                            Public links only. Files leave the server {Math.round(30)} minutes after a download finishes.
                          </p>
                        </div>

                        {isRunning ? (
                          <div className="job-panel" role="status" aria-live="polite">
                            <div className="job-panel__top">
                              <span className="job-stage">{job.stage}</span>
                              <span className="job-percent">{Math.round(job.progress || 0)}%</span>
                            </div>
                            <div
                              className="progress"
                              role="progressbar"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={Math.round(job.progress || 0)}
                              aria-label="Download progress"
                            >
                              <div
                                className="progress__bar"
                                style={{ width: `${Math.max(5, Math.min(100, job.progress || 0))}%` }}
                              />
                            </div>
                            <p className="micro job-hint">{stageHint(job)}</p>
                          </div>
                        ) : null}

                        {job?.status === 'error' && job.error ? <Notice error={job.error} /> : null}

                        {job?.status === 'done' ? (
                          <div className="result" role="status" aria-live="polite">
                            <div className="result__head">
                              <span className="result__badge" aria-hidden="true">
                                <CheckIcon size={18} />
                              </span>
                              <div>
                                <p className="result__eyebrow">Finished</p>
                                <h3 className="result__title">Done. Go play it.</h3>
                              </div>
                            </div>
                            <p className="result__sub">
                              {job.mode === 'mp3' ? 'Your MP3 is mixed and ready.' : 'Your MP4 with sound is ready.'}
                            </p>
                            {job.qualityNote ? (
                              <p className="result__note">
                                <StarMark />
                                {job.qualityNote}
                              </p>
                            ) : null}

                            {job.files.map((file) => (
                              <a
                                className="save-primary"
                                key={file.kind}
                                href={`/api/jobs/${job.id}/file/${file.kind}`}
                                download
                              >
                                {file.kind === 'video' ? <VideoIcon size={22} /> : <AudioIcon size={22} />}
                                <span className="save-copy">
                                  <strong>Save {file.label}</strong>
                                  <small>
                                    {file.filename} · {formatBytes(file.size)}
                                  </small>
                                </span>
                                <ArrowIcon className="save-arrow" size={20} />
                              </a>
                            ))}
                          </div>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
              )}
            </div>
          </section>

          <section className="how" id="how" aria-labelledby="how-title">
            <div className="how__grid">
              <div className="section-head how__intro">
                <p className="kicker">No fuss</p>
                <h2 id="how-title">
                  Three steps.
                  <span>Then it&apos;s yours.</span>
                </h2>
              </div>

              <div className="how__body">
                <ol className="steps">
                  <li>
                    <span className="steps__num">01</span>
                    <div>
                      <h3>Drop the link</h3>
                      <p>Copy it from YouTube&apos;s Share button, TikTok&apos;s Share → Copy link, Instagram&apos;s Share → Copy link, or Spotify&apos;s Share → Copy Song Link. Short TikTok links work too.</p>
                    </div>
                  </li>
                  <li>
                    <span className="steps__num">02</span>
                    <div>
                      <h3>Pick your take</h3>
                      <p>Sound only as MP3, or video with sound as MP4. Then choose 1080p or 1440p for video. Spotify songs always come as MP3. We use the best clean format the link offers.</p>
                    </div>
                  </li>
                  <li>
                    <span className="steps__num">03</span>
                    <div>
                      <h3>Hit save</h3>
                      <p>Your file lands in Downloads. TikTok videos come without the watermark. Nothing sticks around on the server.</p>
                    </div>
                  </li>
                </ol>
                <p className="how__fine">
                  Heads up: 1440p needs a 1440p (or higher) source. If a link tops out lower, we save the best below your pick and tell you
                  what you got.
                </p>
              </div>
            </div>
          </section>
        </div>
      </main>

      <footer className="footer">
        <div className="shell">
          <div className="footer__top">
            <a className="brand brand--footer" href="#top" aria-label="sinxy's site, back to top">
              <StarMark className="brand__mark" />
              <span className="brand__name">sinxy&apos;s site</span>
            </a>
            <p>Made for the group chat. Keep it kind.</p>
          </div>
          <div className="footer__word" aria-hidden="true">
            sinxy&apos;s site
          </div>
          <div className="footer__bottom">
            <p>© 2026 sinxy&apos;s site</p>
            <p>Only save things you own or have permission to use. Public links only.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
