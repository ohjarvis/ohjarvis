// Jarvis's presence: the orb, the ring and waveform around it while it
// speaks, and the word beneath it.
import { $ } from './dom.js';

const words = { idle: 'Online', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };
let busy = false;
let idleWords = '';        // what it says when idle: 'Say "Jarvis"' while hands-free listens

export function presence(state, text) {
  $('presence').dataset.state = state;
  if (state === 'speaking') visual.start();
  $('presence-label').textContent = text || (state === 'idle' && idleWords) || words[state];
}
export const settle = () => presence(busy ? 'thinking' : 'idle');
export const setIdleWords = (text) => { idleWords = text; };
export function setBusy(value) { busy = value; if ($('presence').dataset.state !== 'speaking') settle(); }

// While Jarvis speaks, the orb pulses with the loudness of the voice, a ring of
// bars around it shows the spectrum, and a waveform runs along the panel. With
// the server voice these follow the real audio; with a browser voice (whose
// sound a page cannot read) they follow a speech-like rhythm instead.
export const visual = (() => {
  const ring = $('ring'), wave = $('wave'), panel = $('presence');
  const BARS = 56;
  const bars = new Float32Array(BARS);
  let ctx = null, analyser = null, freq = null, time = null, real = false, running = false, level = 0;

  // An audio context may only start after a click or a key press.
  const wake = () => {
    try {
      ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      if (!analyser) {
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.75;
        analyser.connect(ctx.destination);
        freq = new Uint8Array(analyser.frequencyBinCount);
        time = new Uint8Array(analyser.fftSize);
      }
    } catch { ctx = null; }
  };
  addEventListener('pointerdown', wake, { passive: true });
  addEventListener('keydown', wake, { passive: true });

  // Route an audio element through the analyser, only when the context really
  // runs (a suspended one would make the voice silent). Returns what undoes it,
  // so finished sentences do not pile up in the audio graph.
  function attach(audio) {
    real = false;
    if (!ctx || ctx.state !== 'running' || !analyser) return () => {};
    try {
      const source = ctx.createMediaElementSource(audio);
      source.connect(analyser);
      real = true;
      return () => source.disconnect();
    } catch { return () => {}; }
  }
  const simulated = () => { real = false; };

  function fit(canvas) {
    const r = canvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(r.width * d)) { canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d); }
    const g = canvas.getContext('2d');
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, r.width, r.height);
    return [g, r.width, r.height];
  }

  function frame(now) {
    const speakingNow = panel.dataset.state === 'speaking';
    const t = now / 1000;
    // Syllables: a slow envelope times a faster one, so it rises and falls like speech.
    const envelope = Math.max(0, Math.sin(t * 9.5) * 0.5 + 0.5) * (0.55 + 0.45 * Math.sin(t * 2.3 + 1)) * (Math.sin(t * 0.9) > -0.85 ? 1 : 0.15);
    let sum = 0;
    if (speakingNow && real) analyser.getByteFrequencyData(freq);
    for (let i = 0; i < BARS; i++) {
      let target = 0;
      if (speakingNow) {
        // The ring is mirrored: low frequencies at the top, on both sides.
        const k = i < BARS / 2 ? i : BARS - 1 - i;
        target = real
          ? Math.pow(freq[2 + Math.floor(k * 1.6)] / 255, 1.4)
          : envelope * (0.35 + 0.65 * Math.abs(Math.sin(k * 0.9 + t * 7) * Math.cos(k * 0.37 - t * 3.1))) * (1 - k / BARS);
      }
      bars[i] += (target - bars[i]) * (target > bars[i] ? 0.55 : 0.16);
      sum += bars[i];
    }
    level += (Math.min(1, (sum / BARS) * 2.6) - level) * 0.4;
    panel.style.setProperty('--level', level.toFixed(3));

    const tone = getComputedStyle(panel).getPropertyValue('--tone').trim() || '#39f5a8';
    let [g, w, h] = fit(ring);
    const scale = w / 214;     // the ring was drawn for a 214 px canvas; a small screen has a smaller one
    g.lineCap = 'round';
    g.strokeStyle = tone;
    g.shadowColor = tone;
    g.shadowBlur = 8;
    for (let i = 0; i < BARS; i++) {
      const a = (i / BARS) * Math.PI * 2 - Math.PI / 2, v = bars[i];
      if (v < 0.02) continue;
      const r0 = 51 * scale, r1 = r0 + (2 + v * 24) * scale;
      g.globalAlpha = 0.35 + v * 0.65;
      g.lineWidth = 2.2 * Math.max(scale, 0.7);
      g.beginPath();
      g.moveTo(w / 2 + Math.cos(a) * r0, h / 2 + Math.sin(a) * r0);
      g.lineTo(w / 2 + Math.cos(a) * r1, h / 2 + Math.sin(a) * r1);
      g.stroke();
    }

    [g, w, h] = fit(wave);
    if (speakingNow && real) analyser.getByteTimeDomainData(time);
    g.strokeStyle = tone;
    g.shadowColor = tone;
    g.shadowBlur = 10;
    g.lineWidth = 1.4;
    g.globalAlpha = 0.25 + level * 0.75;
    g.beginPath();
    const N = 96;
    for (let i = 0; i <= N; i++) {
      const x = (i / N) * w, edge = Math.min(1, Math.sin((i / N) * Math.PI) * 1.7); // strongest beside the orb, calm at both ends
      const v = real && speakingNow
        ? (time[Math.floor((i / N) * (time.length - 1))] - 128) / 128 * 2.2
        : level * (Math.sin(i * 0.55 + t * 11) * 0.6 + Math.sin(i * 0.21 - t * 6) * 0.4);
      const y = h / 2 + v * edge * (h / 2 - 3);
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();

    if (speakingNow || level > 0.01) requestAnimationFrame(frame);
    else { running = false; panel.style.setProperty('--level', 0); fit(ring); fit(wave); }
  }
  const start = () => { if (!running) { running = true; requestAnimationFrame(frame); } };
  return { attach, simulated, start };
})();
