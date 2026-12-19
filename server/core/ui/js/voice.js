// Voice in both directions: Jarvis speaks (its own voice generated on the
// server, or one of the browser's), and listens (one sentence after the
// microphone button, or hands-free: whatever follows "Jarvis").
import { $, request } from './dom.js';
import { store, fire } from './store.js';
import { presence, settle, setIdleWords, visual } from './orb.js';

let report = () => {};     // shows a problem in the conversation
let speaking = localStorage.getItem('ohjarvis.voice') !== '0'; // on unless switched off
let handsFree = false;
let viaVoice = false;      // the last request was spoken: keep the conversation going by voice
let talking = 0;           // utterances being spoken; the microphone waits meanwhile
let listen = () => {};
let pauseListening = () => {};

function renderSpeak() { $('speak').textContent = speaking ? 'Speaking on' : 'Speaking off'; $('speak').classList.toggle('on', speaking); $('speak').setAttribute('aria-pressed', String(speaking)); }
function speakOn() { speaking = true; localStorage.setItem('ohjarvis.voice', '1'); renderSpeak(); }
$('speak').onclick = () => {
  speaking = !speaking;
  localStorage.setItem('ohjarvis.voice', speaking ? '1' : '0');
  if (!speaking) hush();
  renderSpeak();
};
renderSpeak();
$('input').addEventListener('keydown', () => { viaVoice = false; });

// ---- speaking ----------------------------------------------------------------------------
// The voice Jarvis speaks with: the one chosen on the System page, otherwise
// the most butler-like one this browser has (a British male voice).
const BUTLER = /uk english male|daniel|ryan|george|arthur|oliver|thomas|william|james/i;
export function pickVoice() {
  const voices = window.speechSynthesis?.getVoices() || [];
  const chosen = localStorage.getItem('ohjarvis.voiceName');
  return voices.find((v) => v.name === chosen)
    || voices.find((v) => v.lang === 'en-GB' && BUTLER.test(v.name))
    || voices.find((v) => v.lang === 'en-GB' && !/female/i.test(v.name))
    || voices.find((v) => v.lang.startsWith(navigator.language.slice(0, 2)))
    || null;
}
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = () => fire('voices');
export const useServerVoice = () => !!store.system.speech && (localStorage.getItem('ohjarvis.voiceName') || '@server') === '@server';

// Stop talking at once (the user wants to speak, or switched speaking off).
let generation = 0;        // raised to drop what is still queued
let playing = null;        // the audio element now playing
function hush() {
  generation++;
  talking = 0;
  window.speechSynthesis?.cancel();
  playing?.pause();
  playing = null;
}
let warned = false;
const blocked = () => {
  // Browsers refuse to make sound on a page nobody has clicked or typed in yet.
  if (warned) return;
  warned = true;
  report(new Error('The browser blocked the voice: click anywhere on this page once, then it can speak.'));
};

// The server voice: sentences are generated one after the other (the next
// while the previous one plays), and played in order.
let generating = Promise.resolve();
let playingQueue = Promise.resolve();
function sayOnServer(text, rate, mine, started, done) {
  talking++;
  const audio = generating = generating.catch(() => {}).then(async () => {
    if (mine !== generation) return null;
    const r = await request('POST', '/api/speech', { text, rate });
    if (!r.ok) throw new Error('speech failed');
    return r.blob();
  });
  audio.catch(() => {});
  playingQueue = playingQueue.then(async () => {
    let url = null;
    let detach = () => {};
    try {
      const blob = await audio;
      if (!blob || mine !== generation) return;
      url = URL.createObjectURL(blob);
      await new Promise((resolve, reject) => {
        const a = new Audio(url);
        playing = a;
        detach = visual.attach(a);
        a.onplay = started;
        a.onended = a.onpause = resolve;
        a.onerror = () => reject(new Error('audio'));
        a.play().catch(reject);
      });
    } catch (e) {
      if (e.name === 'NotAllowedError') blocked();
    } finally {
      detach();
      if (url) URL.revokeObjectURL(url);
      done();
    }
  });
}

export function say(text) {
  text = (text || '').trim();
  if (!text || !speaking) return;
  const mine = generation;
  const done = () => {
    if (mine !== generation) return;
    talking = Math.max(0, talking - 1);
    if (talking) return;
    settle();
    if (viaVoice || handsFree) listen();
  };
  const started = () => { pauseListening(); presence('speaking'); };
  const rate = Number(localStorage.getItem('ohjarvis.rate') || 1);
  if (useServerVoice()) return sayOnServer(text, rate, mine, started, done);

  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  const voice = pickVoice();
  if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = navigator.language;
  u.rate = rate;
  u.pitch = Number(localStorage.getItem('ohjarvis.pitch') || 0.9);
  u.onstart = () => { visual.simulated(); started(); };
  u.onend = done;
  u.onerror = (e) => { done(); if (e.error === 'not-allowed') blocked(); };
  talking++;
  speechSynthesis.speak(u);
}

export function tryVoice() {
  speakOn();
  hush();
  say('Good evening. All systems are online, and I am at your service.');
}

// ---- listening ---------------------------------------------------------------------------
// send: what to do with a request heard in hands-free mode. problem: shows an error.
export function startVoice({ send, problem }) {
  report = problem;
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $('mic');
  const hands = $('hands');
  if (!window.isSecureContext) {
    // Browsers only give the microphone to HTTPS pages: offer the secure address.
    const go = () => {
      if (store.system.securePort) location.href = `https://${location.hostname}:${store.system.securePort}/${location.search}${location.hash}`;
      else report(new Error('Voice needs HTTPS, which is not available on this server.'));
    };
    mic.classList.add('locked');
    mic.title = hands.title = 'Voice needs the secure address. Click to switch to it';
    mic.onclick = hands.onclick = go;
    return;
  }
  if (!Recognition) {
    mic.disabled = hands.disabled = true;
    mic.title = hands.title = 'This browser has no speech recognition (use Chrome, Edge or Safari)';
    return;
  }
  const rec = new Recognition();
  rec.lang = navigator.language;
  rec.interimResults = true;
  let live = false;
  let awaiting = 0;          // after a bare "Jarvis", the next sentence is the request
  let failures = 0;          // errors in a row: hands-free waits longer after each
  const startRec = () => {
    if (live || talking) return;
    live = true;
    rec.continuous = handsFree;
    mic.classList.add('live');
    if (!handsFree) presence('listening');
    try { rec.start(); } catch { live = false; mic.classList.remove('live'); }
  };
  const heard = (text) => {
    if (awaiting > Date.now()) { awaiting = 0; return send(text.trim()); }
    const at = text.toLowerCase().lastIndexOf('jarvis');
    if (at < 0) return;
    const request = text.slice(at + 6).replace(/^[\s,.:;!?]+/, '').trim();
    if (request) return send(request);
    awaiting = Date.now() + 8000;
    presence('listening', 'Yes?');
  };
  const renderHands = () => {
    hands.classList.toggle('on', handsFree);
    hands.setAttribute('aria-pressed', String(handsFree));
    setIdleWords(handsFree ? 'Say "Jarvis"' : '');
    settle();
  };
  rec.onresult = (e) => {
    failures = 0;
    const r = e.results[e.results.length - 1];
    if (handsFree) { if (r.isFinal) heard(r[0].transcript); return; }
    $('input').value = r[0].transcript;
    if (r.isFinal) { viaVoice = true; $('form').requestSubmit(); }
  };
  rec.onend = () => {
    live = false;
    mic.classList.remove('live');
    if ($('presence').dataset.state === 'listening') settle();
    // Recognition stops by itself now and then: keep listening, more slowly while it keeps failing.
    if (handsFree) setTimeout(startRec, failures ? Math.min(60000, 400 * 2 ** failures) : 400);
  };
  rec.onerror = (e) => {
    viaVoice = false;
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { handsFree = false; localStorage.setItem('ohjarvis.hands', '0'); renderHands(); }
    if (['no-speech', 'aborted'].includes(e.error)) return;
    // Said once, not on every retry.
    if (failures++ === 0) report(new Error(`Microphone: ${e.error}`));
  };
  listen = startRec;
  pauseListening = () => { if (live) rec.abort(); };
  mic.onclick = () => {
    if (live && !handsFree) { viaVoice = false; return rec.stop(); }
    failures = 0;
    hush();
    if (handsFree) { awaiting = Date.now() + 8000; presence('listening', 'Yes?'); }
    startRec();
  };
  hands.onclick = () => {
    handsFree = !handsFree;
    failures = 0;
    localStorage.setItem('ohjarvis.hands', handsFree ? '1' : '0');
    if (handsFree) { speakOn(); if (live) rec.abort(); else startRec(); }
    else if (live) rec.abort();
    renderHands();
  };
  renderHands();
  if (localStorage.getItem('ohjarvis.hands') === '1' || document.body.classList.contains('wall')) { handsFree = true; speakOn(); renderHands(); startRec(); }
}
