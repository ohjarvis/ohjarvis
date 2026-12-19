// The Memory page: what Jarvis remembers of what you told it. Everything on it
// can be corrected, pinned, forgotten and brought back.
import { el, api, post, button, card, when, oops, toast, ask, paint, pageIs } from './dom.js';
import { head, hint, field, input, section } from './pages.js';

let data = null;        // what the server last answered
let find = '';          // the search being shown
let stale = true;       // the server has news
let loading = false;

async function load(root) {
  if (loading) return;
  loading = true;
  stale = false;
  try { data = await api('GET', `/api/memory${find ? `?find=${encodeURIComponent(find)}` : ''}`); } catch (e) { oops(e); data ||= null; }
  loading = false;
  if (stale) return load(root);
  memory.render(root);
}
const act = (root, what) => async () => { try { await what(); } catch (e) { oops(e); } stale = true; memory.render(root); };
const date = (ts) => new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function factRow(root, f) {
  const row = card('', 'item fact');
  const text = el('div');
  const said = f.confirmations > 1 ? `said ${f.confirmations} times, last on ${date(f.confirmed || f.created)}` : `noted ${date(f.created)}`;
  const meta = [said, f.expires ? `until ${date(f.expires)}` : '', f.pinned ? 'pinned' : f.kept ? 'always kept' : ''].filter(Boolean).join(' · ');
  text.append(el('h4', '', f.text), el('p', 'result', meta.charAt(0).toUpperCase() + meta.slice(1)));
  if (f.quote && f.quote !== f.text) text.append(el('p', 'result', `You said: “${f.quote}”`));
  const actions = el('div', 'actions');
  actions.append(
    button(f.pinned ? 'Unpin' : 'Pin', act(root, () => post(`/api/memory/${f.id}`, { pinned: !f.pinned })), 'small quiet'),
    button('Correct', act(root, async () => {
      const next = await ask('Correct this fact', { detail: 'The old wording stays in "Recently removed" for 30 days.', yes: 'Save', value: f.text });
      if (next && next.trim() && next.trim() !== f.text) await post(`/api/memory/${f.id}`, { text: next.trim() });
    }), 'small quiet'),
    button('Forget', act(root, () => api('DELETE', `/api/memory/${f.id}`)), 'small quiet danger'));
  row.append(text, actions);
  return row;
}

export const memory = {
  // The server says the memory changed: read it again if the page is showing.
  changed() { stale = true; },
  render(root) {
    if (!pageIs('memory')) return;
    const top = head('Memory', 'What Jarvis remembers of what you told it: about you, the people around you and your home. It learns from your conversations, and only from your own words.');
    if (stale || !data) { load(root); if (!data) return paint(root, top, hint('Loading…')); }
    const s = data.stats;
    const body = el('div', 'items');

    // How full it is, and the switch.
    const state = card('', 'fields');
    const line = el('div', 'row-actions');
    const on = el('button', 'switch');
    on.type = 'button';
    on.setAttribute('aria-pressed', String(s.on));
    on.setAttribute('aria-label', 'Remember what I say');
    on.onclick = act(root, () => post('/api/memory/on', { on: !s.on }));
    line.append(el('span', '', s.on
      ? `${count(s.facts, 'fact')} of ${s.limit.toLocaleString()} · ${s.inProfile} given to Jarvis with every conversation, the rest looked up when related · ${count(s.episodes, 'summary', 'summaries')} of past conversations`
      : 'Switched off: Jarvis learns nothing new and uses nothing it remembers.'), on);
    state.append(line);
    const month = s.month || {};
    const did = [['added', 'added'], ['confirmed', 'said again'], ['replaced', 'replaced'], ['merged', 'merged'], ['expired', 'expired'], ['dropped', 'dropped for room'], ['refused', 'refused']]
      .filter(([k]) => month[k]).map(([k, label]) => `${month[k]} ${label}`);
    state.append(hint(`${did.length ? `In the last 30 days: ${did.join(', ')}. ` : ''}${s.tidied ? `Last tidied ${when(s.tidied)}.` : 'Not tidied yet: that happens at night.'}`));
    body.append(state);

    // Search, and adding a fact by hand.
    const search = input('Search what Jarvis remembers');
    search.value = find;
    search.setAttribute('aria-label', 'Search the memory');
    let typing = null;
    search.oninput = () => { clearTimeout(typing); typing = setTimeout(() => { find = search.value.trim(); stale = true; load(root); }, 350); };
    const add = card('', 'fields');
    const text = input('Marie is allergic to nuts');
    const topic = el('select', 'in');
    data.topics.forEach((t) => topic.append(new Option(t.title, t.id)));
    topic.value = 'other';
    const save = async () => {
      if (!text.value.trim()) return;
      try { await post('/api/memory', { text: text.value.trim(), topic: topic.value }); text.value = ''; document.activeElement?.blur(); toast('Remembered'); } catch (e) { return oops(e); }
      stale = true;
      memory.render(root);
    };
    text.onkeydown = (e) => { if (e.key === 'Enter') save(); };
    const addLine = el('div', 'row-actions');
    addLine.append(button('Remember', save, 'primary small'));
    add.append(field('Search', search), field('Add a fact', text), field('Kind', topic), addLine);
    body.append(add);

    // The facts, by kind.
    if (!data.facts.length) body.append(hint(find ? 'Nothing in memory matches.' : 'Nothing yet. Tell Jarvis about yourself and your home ("my daughter Zoé was born on 12 March", "I never want the heating above 21"), or add a fact above.'));
    for (const t of data.topics) {
      const facts = data.facts.filter((f) => f.topic === t.id);
      if (!facts.length) continue;
      body.append(section(`${t.title} · ${facts.length}`));
      facts.forEach((f) => body.append(factRow(root, f)));
    }

    if (!find && data.gone.length) {
      body.append(section('Recently removed'), hint('Replaced, forgotten or dropped in the last 30 days. After that they are gone for good.'));
      data.gone.forEach((f) => {
        const row = card('', 'item fact off');
        const t = el('div');
        t.append(el('h4', '', f.text), el('p', 'result', `${when(f.gone)} · ${f.why || 'removed'}`));
        const actions = el('div', 'actions');
        actions.append(button('Bring back', act(root, () => post(`/api/memory/${f.id}/restore`)), 'small'));
        row.append(t, actions);
        body.append(row);
      });
    }

    if (!find && data.episodes.length) {
      body.append(section('Past conversations'), hint('One line per conversation; after two weeks they are folded into one per week, and later one per month.'));
      const list = el('div', 'card feed notes');
      data.episodes.forEach((e) => { const row = el('div'); row.append(el('time', '', date(e.start) === date(e.end) ? date(e.end) : `${date(e.start)} to ${date(e.end)}`), el('span', '', e.text)); list.append(row); });
      body.append(list);
    }

    if (!find && data.log.length) {
      body.append(section('What changed'));
      const list = el('div', 'card feed notes');
      data.log.forEach((l) => { const row = el('div', l.what === 'refused' || l.what === 'skipped' || l.what === 'ignored' ? 'bad' : ''); row.append(el('time', '', when(l.ts)), el('span', '', `${l.what}: ${l.text}`)); list.append(row); });
      body.append(list);
    }

    const end = el('div', 'actions');
    end.append(button('Tidy now', act(root, async () => {
      const { done } = await post('/api/memory/tidy');
      const what = Object.entries(done).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
      toast(what.length ? `Tidied: ${what.join(', ')}` : 'Nothing to tidy');
    }), 'small'), button('Forget everything', act(root, async () => {
      if (await ask('Forget everything Jarvis remembers?', { detail: 'This cannot be undone.', yes: 'Forget everything', danger: true })) await api('DELETE', '/api/memory');
    }), 'small quiet danger'));
    body.append(end, hint('Jarvis reads a conversation a little after it ends and keeps what you said that is worth knowing later; passwords and codes are never kept. A fact is replaced when you say otherwise, expires when it was only true for a time, and the least important ones are dropped once the memory is full. What you pin is always kept, and so is what matters most about people, health, safety and how Jarvis should behave.'));
    paint(root, top, body);
  },
};
