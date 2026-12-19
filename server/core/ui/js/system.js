// The System page: the Claude account Jarvis works with, the models it uses,
// its voice, where notifications go, the installation, and how this screen behaves.
import { el, post, api, button, card, toast, ask, oops, fillRange, paint, pageIs } from './dom.js';
import { store, words } from './store.js';
import { pickVoice, useServerVoice, tryVoice } from './voice.js';
import { head, hint, field, input, section } from './pages.js';

// What concerns the whole installation. Everything here applies at once.
function installation(now) {
  const save = async (change, done) => {
    try { await post('/api/settings', change); document.activeElement?.blur(); toast(done); } catch (e) { oops(e); system.render(document.getElementById('view')); }
  };
  const time = card('', 'fields');
  const zones = el('select', 'in');
  for (const z of new Set([now.timeZone, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])])) zones.append(new Option(z.replaceAll('_', ' '), z));
  zones.value = now.timeZone;
  zones.onchange = () => save({ timeZone: zones.value }, 'Time zone updated');
  time.append(field('Time zone', zones), hint('Automations run at the times of this zone, and your apps show them.'));

  const web = card('', 'fields');
  const names = Object.assign(input('jarvis.example.net'), { value: now.hosts.join(', ') });
  const who = el('select', 'in');
  who.append(new Option('Anyone on the network', ''), new Option('Only through the web server on this machine', '1'));
  who.value = now.localOnly ? '1' : '';
  who.onchange = () => save({ localOnly: !!who.value }, 'Access updated');
  const actions = el('div', 'row-actions');
  actions.append(el('span', '', "For a name of your own, or a web server in front of Oh'Jarvis"), button('Save', () => save({ hosts: names.value }, 'Saved'), 'small'));
  web.append(field('Name', names), actions, field('Who can open it', who), hint("Oh'Jarvis has no login. If your web server asks for one, let it be the only way in."));

  const shared = card('', 'fields');
  const address = Object.assign(input('https://…/index.json'), { value: now.galleryUrl });
  const row = el('div', 'row-actions');
  row.append(el('span', '', 'Lists the apps of another gallery beside yours'), button('Save', () => save({ galleryUrl: address.value }, 'Saved'), 'small'));
  shared.append(field('Address', address), row);
  return [section('Time'), time, section('Web address'), web, section('Another gallery'), shared];
}

let signIn = null;          // { url } while a sign-in is under way
export const system = {
  render(root) {
    if (!pageIs('system')) return;
    const sys = store.system;
    const body = el('div', 'items');

    // The Claude account Jarvis thinks and builds with.
    body.append(section('Claude account'));
    const acc = sys.account || {};
    const claude = card('', 'fields');
    const state = el('span', '', acc.signedIn ? `Signed in${acc.email ? ' as ' + acc.email : ''}${acc.plan ? ' · ' + acc.plan : ''}` : acc.signedIn === false ? 'Not signed in' : 'Could not tell whether Jarvis is signed in');
    const line = el('div', 'row-actions');
    line.append(state);
    if (signIn) {
      const link = el('a', 'btn primary', 'Open the sign-in page');
      Object.assign(link, { href: signIn.url, target: '_blank', rel: 'noreferrer' });
      const code = input('The long code claude.ai shows after you approve');
      const send = async () => {
        if (!code.value.trim()) return;
        if (code.value.trim().length < 20) return toast('That is not the sign-in code. The short code from the email goes into the claude.ai page; once you approve there it shows a long code. Paste that one here.', true);
        state.textContent = 'Checking…';
        try { await post('/api/claude/code', { code: code.value }); signIn = null; document.activeElement?.blur(); toast('Signed in'); system.render(root); }
        catch (e) { signIn = null; document.activeElement?.blur(); toast(`${e.message} Start again.`, true); system.render(root); }
      };
      code.onkeydown = (e) => { if (e.key === 'Enter') send(); };
      line.append(button('Cancel', () => { signIn = null; document.activeElement?.blur(); system.render(root); }, 'quiet small'), button('Finish', send, 'primary small'));
      claude.append(field('Step 1', link), field('Step 2', code), hint('Easiest: be logged in to claude.ai in this browser first. Step 1 then opens a page with an Authorize button, and after you click it claude.ai shows a long code to paste in step 2. If claude.ai asks you to log in instead, the number from its email goes into that claude.ai page, not here.'), line);
    } else {
      line.append(button(acc.signedIn ? 'Use another account' : 'Sign in', async () => {
        try { signIn = await post('/api/claude/signin'); system.render(root); } catch (e) { oops(e); }
      }, acc.signedIn ? 'small' : 'primary small'));
      if (acc.signedIn) line.append(button('Sign out', async () => (await ask('Sign Jarvis out of Claude?', { detail: 'It cannot answer or build until someone signs in again.', yes: 'Sign out', danger: true })) && post('/api/claude/signout').catch(oops), 'small quiet danger'));
      claude.append(line);
    }
    body.append(claude, hint('The sign-in is kept on the server, in its own folder, and is used for everything Jarvis says and builds.'));

    // Which model each of the two AI roles uses, and how hard it thinks.
    if (sys.ai) {
      body.append(section('Intelligence'));
      const roles = [['assistant', 'Jarvis', 'Answers you and decides which app to use. A fast model keeps the conversation quick.'],
        ['builder', 'App builder', 'Designs, writes and repairs your apps. A stronger model and more effort give better apps, more slowly.'],
        ['memory', 'Memory', 'Reads a conversation after it ends and keeps what matters. A small model is enough.']].filter(([role]) => sys.ai[role]);
      for (const [role, title, text] of roles) {
        const now = sys.ai[role];
        const form = card(title, 'fields');
        const model = el('select', 'in');
        sys.ai.models.forEach((m) => model.append(new Option(m || 'Claude Code default', m)));
        if (!sys.ai.models.includes(now.model)) model.append(new Option(now.model, now.model));
        model.value = now.model;
        const effort = el('select', 'in');
        sys.ai.efforts.forEach((e) => effort.append(new Option(e || 'Default', e)));
        effort.value = now.effort;
        const save = async () => {
          try { await post(`/api/ai/${role}`, { model: model.value, effort: effort.value }); document.activeElement?.blur(); toast(`${title} updated`); } catch (e) { oops(e); }
        };
        model.onchange = save;
        effort.onchange = save;
        form.append(field('Model', model), field('Effort', effort), hint(text));
        body.append(form);
      }
      body.append(hint('A change applies from the next message, and to the next build. Stronger models and higher effort use more of your Claude plan.'));
    }

    body.append(section("Jarvis's voice"));
    if (window.speechSynthesis || sys.speech) {
      const form = card('', 'fields');
      const select = el('select', 'in');
      if (sys.speech) select.append(new Option(`Jarvis · generated on the server (${sys.speech})`, '@server'));
      select.append(new Option('Browser · automatic (British male when available)', '@browser'));
      (window.speechSynthesis?.getVoices() || []).forEach((v) => select.append(new Option(`Browser · ${v.name} · ${v.lang}`, v.name)));
      select.value = localStorage.getItem('ohjarvis.voiceName') || (sys.speech ? '@server' : '@browser');
      select.onchange = () => { localStorage.setItem('ohjarvis.voiceName', select.value); document.activeElement?.blur(); system.render(root); };
      const slider = (key, min, max, initial) => { const i = Object.assign(el('input'), { type: 'range', min, max, step: 0.05, value: localStorage.getItem(key) || initial }); i.oninput = () => fillRange(i); fillRange(i); i.onchange = () => localStorage.setItem(key, i.value); return i; };
      const actions = el('div', 'row-actions');
      actions.append(el('span', '', `Now: ${useServerVoice() ? 'Jarvis, generated on the server' : pickVoice()?.name || 'browser default'}`), button('Try it', tryVoice, 'primary'));
      form.append(field('Voice', select), field('Speed', slider('ohjarvis.rate', 0.7, 1.4, 1)), ...(useServerVoice() ? [] : [field('Pitch', slider('ohjarvis.pitch', 0.5, 1.3, 0.9))]), actions);
      body.append(form, hint(sys.speech ? 'The Jarvis voice is generated on the server, so it sounds the same on every device. It speaks English; for another language pick a browser voice of that language.' : 'The voices come from this browser and device.'));
    }

    body.append(section('Notifications to your phone'), hint('Each channel is an outside service you choose: what your apps tell you is sent to it.'));
    const names = { ntfy: 'ntfy', telegram: 'Telegram bot', webhook: 'Webhook' };
    const placeholders = { url: 'https://…', token: 'bot token', chat_id: 'chat id' };
    for (const [type, fields] of Object.entries(sys.channelFields || {})) {
      const form = card(names[type] || type, 'fields');
      const inputs = fields.map((f) => [f, input(placeholders[f], f === 'token' ? 'password' : 'text')]);
      const status = el('span', '', sys.channels[type] ? `Active · ${sys.channels[type]}` : 'Not set up');
      const actions = el('div', 'row-actions');
      actions.append(status, button('Save', async () => {
        try { await post(`/api/channels/${type}`, Object.fromEntries(inputs.map(([f, i]) => [f, i.value]))); document.activeElement?.blur(); toast('Saved'); } catch (e) { status.textContent = e.message; }
      }, 'small'));
      if (sys.channels[type]) actions.append(button('Remove', () => api('DELETE', `/api/channels/${type}`).catch(oops), 'small quiet danger'));
      form.append(...inputs.map(([f, i]) => field(f === 'url' ? 'Address' : words(f), i)), actions);
      body.append(form);
    }
    const row = el('div', 'actions');
    row.append(button('Send a test', async () => {
      try { const r = (await post('/api/channels/test')).result || {}; toast(Object.keys(r).length ? Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(' · ') : 'No channel is set up'); } catch (e) { oops(e); }
    }));
    if ('Notification' in window && window.isSecureContext) {
      row.append(button(Notification.permission === 'granted' ? 'Browser notifications on' : 'Allow browser notifications', async () => { await Notification.requestPermission(); system.render(root); }, Notification.permission === 'granted' ? 'quiet' : ''));
    }
    body.append(row);

    if (sys.settings) body.append(...installation(sys.settings));

    body.append(section('This screen'));
    const wall = el('div', 'actions');
    const isWall = document.body.classList.contains('wall');
    wall.append(button(isWall ? 'Leave wall display' : 'Wall display', () => { location.search = isWall ? '' : '?wall'; }));
    body.append(wall, hint('Wall display is for a tablet on the wall: large tiles, voice only. Add ?wall to the address to open it directly.'), hint(`Claude Code: ${sys.claude || 'not found'}`));
    paint(root, head('System', 'How Jarvis sounds, where it reaches you, and how this screen behaves.'), body);
  },
};
