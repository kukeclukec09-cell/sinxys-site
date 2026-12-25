// Tiny synthesized sound effects (no audio files). Everything is made with the
// Web Audio API, starts only after the person has clicked or typed on the page,
// and can be muted. The choice is remembered.

let ctx = null;
let muted = false;
try {
  muted = localStorage.getItem('sx_muted') === '1';
} catch {
  muted = false;
}
const listeners = new Set();

export function isMuted() {
  return muted;
}

export function onMuteChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setMuted(value) {
  muted = Boolean(value);
  try {
    localStorage.setItem('sx_muted', muted ? '1' : '0');
  } catch {
    // Storage can be blocked; the choice just won't be remembered.
  }
  listeners.forEach((fn) => fn(muted));
  if (!muted) sfx('toggle');
}

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch {
      return null;
    }
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx.state === 'running' ? ctx : null;
}

function tone(c, { from, to = null, dur = 0.1, type = 'sine', gain = 0.05, delay = 0, lowpass = null }) {
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const amp = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node = osc;
  if (lowpass) {
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = lowpass;
    osc.connect(filter);
    node = filter;
  }
  node.connect(amp).connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function whoosh(c, { dur = 0.22, gain = 0.05, from = 300, to = 3200 }) {
  const length = Math.floor(c.sampleRate * dur);
  const buffer = c.createBuffer(1, length, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buffer;
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = 1.2;
  const t0 = c.currentTime;
  filter.frequency.setValueAtTime(from, t0);
  filter.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  const amp = c.createGain();
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + dur * 0.4);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(amp).connect(c.destination);
  src.start(t0);
}

const SOUNDS = {
  hover: (c) => tone(c, { from: 1500, to: 1900, dur: 0.035, gain: 0.012 }),
  click: (c) => {
    tone(c, { from: 520, to: 760, dur: 0.07, type: 'triangle', gain: 0.05 });
    tone(c, { from: 1040, dur: 0.05, type: 'sine', gain: 0.02, delay: 0.02 });
  },
  select: (c) => {
    tone(c, { from: 660, dur: 0.07, gain: 0.05 });
    tone(c, { from: 990, dur: 0.1, gain: 0.05, delay: 0.06 });
  },
  tab: (c) => {
    whoosh(c, { dur: 0.24, gain: 0.045 });
    tone(c, { from: 300, to: 620, dur: 0.18, type: 'triangle', gain: 0.03 });
  },
  start: (c) => tone(c, { from: 220, to: 880, dur: 0.36, type: 'sawtooth', gain: 0.03, lowpass: 1800 }),
  drop: (c) => {
    tone(c, { from: 140, to: 55, dur: 0.14, type: 'sine', gain: 0.09 });
    tone(c, { from: 900, dur: 0.04, type: 'triangle', gain: 0.03 });
  },
  success: (c) => {
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, index) => tone(c, { from: freq, dur: 0.16, gain: 0.06, delay: index * 0.09 }));
  },
  error: (c) => {
    tone(c, { from: 240, to: 170, dur: 0.2, type: 'square', gain: 0.035, lowpass: 1200 });
    tone(c, { from: 190, to: 130, dur: 0.26, type: 'square', gain: 0.035, delay: 0.16, lowpass: 1200 });
  },
  toggle: (c) => tone(c, { from: 880, to: 1320, dur: 0.08, type: 'triangle', gain: 0.04 }),
  login: (c) => {
    [392, 523.25, 659.25].forEach((freq, index) => tone(c, { from: freq, dur: 0.18, type: 'triangle', gain: 0.05, delay: index * 0.1 }));
  },
};

export function sfx(name) {
  if (muted) return;
  const play = SOUNDS[name];
  if (!play) return;
  const c = audio();
  if (c) play(c);
}

// Hover ticks and click blips for every button and link on the page.
export function attachGlobalSfx() {
  let lastTarget = null;
  let lastHover = 0;
  const pick = (event) => event.target?.closest?.('button:not(:disabled), a[href], [data-sfx]');

  const onOver = (event) => {
    const el = pick(event);
    if (!el || el === lastTarget) return;
    lastTarget = el;
    const now = performance.now();
    if (now - lastHover < 60) return;
    lastHover = now;
    if (el.dataset.sfx !== 'none') sfx('hover');
  };
  const onOut = (event) => {
    if (!event.relatedTarget || !lastTarget?.contains?.(event.relatedTarget)) lastTarget = null;
  };
  const onClick = (event) => {
    const el = pick(event);
    if (!el) return;
    const kind = el.dataset.sfx;
    if (kind === 'none') return;
    sfx(kind && SOUNDS[kind] ? kind : 'click');
  };

  document.addEventListener('pointerover', onOver, { passive: true });
  document.addEventListener('pointerout', onOut, { passive: true });
  document.addEventListener('click', onClick, { passive: true });
  return () => {
    document.removeEventListener('pointerover', onOver);
    document.removeEventListener('pointerout', onOut);
    document.removeEventListener('click', onClick);
  };
}
