'use strict';
const CFG = window.PUSHUPS || {};
const NAME = CFG.ownerName || 'Stefan';
const TZ = CFG.timeZone || 'Europe/London';
const API = CFG.supabaseUrl && CFG.supabaseKey ? CFG.supabaseUrl.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '') + '/rest/v1/rpc/' : null;
const START = '2027-01-01', END = '2027-12-31', DAILY = 100, TARGET = 36500, DAYS = 365;
const EMOJI = { '💪': 'Strong', '🔥': 'On fire', '🐔': 'Chicken' };
const ROASTS = [
  'The floor has asked if you’re OK. It hasn’t seen you all day.',
  'Your phone has been picked up more times today than you have.',
  'Rest day? Resting from what?',
  'Actuarially speaking, this streak had a short life expectancy.',
  'My nan says she’ll do yours if you hold her tea.',
  'New year, same you.',
  'A plank of wood has better form, and it’s been lying down all day too.',
  '100 push-ups a day, or 100 excuses a year?',
  'The only thing you’ve pushed today is your luck.',
  'I’d say pick yourself up off the floor, but you never got down there.',
  'Somewhere a gym mat is filing a missing person report.',
  'Zero is a bold opening bid.'
];

// ---------- storage ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('pu27.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pu27.' + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem('pu27.' + k); } catch {} }
};
const validDay = d => /^2027-(0[1-9]|1[0-2])-\d\d$/.test(d) && d >= START && d <= END && !isNaN(Date.parse(d)) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
// Accepts this app's backups and the older { "2027-01-01": 100 } kind.
function cleanDays(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  for (const [d, v] of Object.entries(raw)) {
    const reps = typeof v === 'number' ? v : v && v.reps, note = (v && typeof v.note === 'string' ? v.note : '').slice(0, 280);
    if (!validDay(d) || !Number.isInteger(reps) || reps < 0 || reps > 5000) return null;
    out[d] = { reps, note };
  }
  return out;
}
function oldDays() { try { return cleanDays(JSON.parse(localStorage.getItem('pushup-tracker-2027-v1') || '{}')) || {}; } catch { return {}; } }

let loaded = store.get('days', null) !== null;    // false until a friend's first update arrives
let days = store.get('days', null) || oldDays();
let pending = store.get('pending', {});          // days saved here but not sent yet
let social = store.get('social', { comments: [], reactions: [], invite: '' });
let key = API ? store.get('key', null) : null;   // owner key or invite code
let owner = API ? store.get('owner', false) : true;
let friend = store.get('friend', null);
if (!friend) { friend = [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join(''); store.set('friend', friend); }
const seen = store.get('seen', 0);               // newest comment id from the last visit
let month = null, shown = 10, offline = false, lastTally = null, lastJson = '', feedStale = false, gateMsg = '';
const drafts = {};

// ---------- dates ----------
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dayNo = d => Math.round((Date.parse(d) - Date.parse(START)) / 864e5) + 1;
const dayAt = n => new Date(Date.parse(START) + (n - 1) * 864e5).toISOString().slice(0, 10);
const longDate = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
function timeLeft() {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).split(':').map(Number);
  const left = 1440 - h * 60 - m, hrs = Math.floor(left / 60);
  return hrs >= 1 ? hrs + (hrs === 1 ? ' hour' : ' hours') : left + (left === 1 ? ' minute' : ' minutes');
}
function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4));
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  if (m < 1440) return Math.floor(m / 60) + 'h ago';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: TZ });
}
const fmt = n => Math.round(n).toLocaleString('en-GB');
const plural = (n, one, many = one + 's') => fmt(n) + ' ' + (n === 1 ? one : many);

// ---------- tiny DOM helper (text only, so comments can never inject HTML) ----------
const $ = id => document.getElementById(id);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}
const btn = (label, onclick, cls = 'btn', props = {}) => h('button', { type: 'button', class: cls, onclick, ...props }, label);

let statusTimer;
function say(text, sticky) {
  clearTimeout(statusTimer);
  $('status').textContent = text; $('status').hidden = !text;
  if (text && !sticky) statusTimer = setTimeout(showOffline, 3500);
}
function showOffline() {
  const n = Object.keys(pending).length;
  if (offline && API && key) say(owner && n ? 'Can’t reach the server. Your push-ups are saved here and will be sent when it’s back.' : 'Can’t reach the server. Showing the last update.', true);
  else { $('status').hidden = true; $('status').textContent = ''; }
}

// ---------- server ----------
async function rpc(fn, args) {
  let res;
  try {
    res = await fetch(API + 'pushups_' + fn, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey.trim() },
      body: JSON.stringify(args), signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
    });
  } catch { throw Object.assign(new Error('Can’t reach the server. Check your connection and try again.'), { net: true }); }
  const text = await res.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const own = body && body.code === 'P0001';
    throw Object.assign(new Error(own ? body.message : 'The server couldn’t do that (error ' + res.status + ').'),
      { badKey: own && body.message === 'bad_key', rejected: own || res.status === 400, net: res.status >= 500 });
  }
  return body;
}
const me = () => ({ p_key: key, p_friend: friend });

let refreshing = null;
function refresh() { return refreshing || (refreshing = doRefresh().finally(() => { refreshing = null; })); }
async function doRefresh() {
  if (!API || !key) return;
  const usedKey = key;
  try {
    if (owner) await flush();
    const f = await rpc('feed', me());
    if (key !== usedKey) return;
    offline = false; loaded = true;
    owner = f.owner; store.set('owner', owner);
    const fromServer = Object.fromEntries(f.days.map(d => [d.day, { reps: d.reps, note: d.note }]));
    if (owner) for (const d in pending) { if (days[d]) fromServer[d] = days[d]; else delete fromServer[d]; }
    days = fromServer;
    social = { comments: f.comments, reactions: f.reactions, invite: f.invite };
    store.set('days', days); store.set('social', social);
    if (f.comments.length) store.set('seen', Math.max(store.get('seen', 0), f.comments[f.comments.length - 1].id));
    const j = JSON.stringify([days, social, owner, today()]);
    if (j !== lastJson) { lastJson = j; render(); } else renderHero();
  } catch (e) {
    if (key !== usedKey) return;
    if (e.badKey) { signOut(owner ? 'That owner key no longer works.' : 'That invite link no longer works. Ask ' + NAME + ' for the new one.'); return; }
    offline = true; renderHero();
  }
  showOffline();
}
let flushing = null;
function flush() { return flushing || (flushing = doFlush().finally(() => { flushing = null; })); }
async function doFlush() {
  for (let d; (d = Object.keys(pending)[0]);) {
    const v = days[d] || { reps: 0, note: '' }, sent = JSON.stringify(v);
    try { await rpc('log', { p_key: key, p_day: d, p_reps: v.reps, p_note: v.note }); }
    catch (e) { if (!e.rejected || e.badKey) throw e; say(e.message); }
    if (JSON.stringify(days[d] || { reps: 0, note: '' }) === sent) { delete pending[d]; store.set('pending', pending); }
  }
}
function setDay(d, reps, note) {
  if (reps === 0 && !note) delete days[d]; else days[d] = { reps, note };
  store.set('days', days);
  if (API) { pending[d] = 1; store.set('pending', pending); }
  render(true);
  if (API && key) refresh();
}
async function act(fn, args) {
  await rpc(fn, args);
  if (refreshing) await refreshing;
  await refresh();
  renderFeed(true);
}

// ---------- sign-in ----------
function readHash() {
  const m = location.hash.match(/^#join=([0-9a-f]{8,64})$/i);
  if (!API || !m) return;
  const code = m[1].toLowerCase();
  if (owner && key) return;                      // Stefan opening his own invite link stays signed in
  if (key !== code) { key = code; owner = false; store.set('key', key); store.set('owner', false); }
}
function signOut(msg) {
  if (!owner) { days = {}; pending = {}; loaded = false; ['days', 'pending'].forEach(store.del); }
  key = null; owner = false; gateMsg = msg || '';
  ['key', 'owner', 'social'].forEach(store.del);
  social = { comments: [], reactions: [], invite: '' }; lastJson = '';
  if (location.hash) history.replaceState(null, '', location.pathname);
  render();
}
async function trySignIn(value, asOwner, errEl) {
  errEl.textContent = 'Checking…';
  const k = (value.match(/#join=([0-9a-f]+)/i) || [, value.trim()])[1].toLowerCase();
  try {
    const f = await rpc('feed', { p_key: k, p_friend: friend });
    if (asOwner && !f.owner) { errEl.textContent = 'That’s the invite code. The owner key is the longer one.'; return; }
    if (f.owner) {                               // bring along anything logged on this phone first
      const onServer = new Set(f.days.map(d => d.day));
      for (const d in days) if (!onServer.has(d)) pending[d] = 1;
      store.set('pending', pending);
    } else { pending = {}; store.set('pending', pending); }
    key = k; owner = f.owner; gateMsg = ''; store.set('key', key); store.set('owner', owner);
    await refresh(); render();
  } catch (e) { errEl.textContent = e.badKey ? (asOwner ? 'That key isn’t right. Copy it again from Supabase.' : 'That link isn’t right. Ask ' + NAME + ' to send it again.') : e.message; }
}

// ---------- sharing ----------
const inviteUrl = () => location.origin + location.pathname + (API && social.invite ? '#join=' + social.invite : '');
async function share(text, withLink = true) {
  const url = withLink ? inviteUrl() : undefined;
  if (navigator.share) {
    try { await navigator.share(url ? { text, url } : { text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url ? text + ' ' + url : text); say('Copied. Paste it into your group chat.'); }
  catch { prompt('Copy this:', url ? text + ' ' + url : text); }
}

// ---------- numbers ----------
function stats() {
  const t = today(), n = Math.max(0, Math.min(DAYS, dayNo(t))), over = t > END;
  const repsOn = d => days[d] ? days[d].reps : 0;
  const total = Object.values(days).reduce((s, d) => s + d.reps, 0);
  const now = over ? 0 : repsOn(t), finished = over ? DAYS : Math.max(0, n - 1);   // days fully over
  const balance = (total - now) - finished * DAILY + Math.max(0, now - DAILY);
  let missed = 0; for (let i = 1; i <= finished; i++) if (!repsOn(dayAt(i))) missed++;
  let streak = now >= DAILY ? 1 : 0;
  for (let i = finished; i >= 1 && repsOn(dayAt(i)) >= DAILY; i--) streak++;
  const left = DAYS - finished;
  return { t, n, over, before: t < START, total, now, finished, balance, missed, streak, need: left ? Math.max(0, TARGET - (total - now)) / left : 0, repsOn };
}
function kind(d, t) { const r = days[d] ? days[d].reps : 0; return r >= DAILY ? 'done' : d === t ? 'open' : r > 0 ? 'part' : 'miss'; }

// ---------- drawing ----------
function tally(n) {                                // 20 five-bar gates: one stroke per push-up
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  const wide = innerWidth >= 700, per = wide ? 10 : 5, rows = 20 / per, W = 62, H = 54;
  svg.setAttribute('viewBox', `0 0 ${per * W - 16} ${rows * H - 10}`); svg.setAttribute('class', 'tally');
  svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', n + ' of 100 push-ups');
  const from = lastTally !== null && n > lastTally ? lastTally : n;
  for (let i = 0; i < 100; i++) {
    const g = Math.floor(i / 5), s = i % 5, x = (g % per) * W + 3, y = Math.floor(g / per) * H + 3;
    const j = k => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1) * 2;      // steady hand-drawn wobble
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', s < 4 ? `M${x + 5 + s * 10 + j(1)} ${y + j(2)}L${x + 5 + s * 10 + j(3)} ${y + 37 + j(4)}` : `M${x - 1 + j(1)} ${y + 31 + j(2)}L${x + 41 + j(3)} ${y + 6 + j(4)}`);
    if (i < n) p.setAttribute('class', i >= from ? 'on new' : 'on');
    if (i < n && i >= from) p.style.animationDelay = (i - from) * 14 + 'ms';
    svg.append(p);
  }
  lastTally = n;
  return svg;
}

const waiting = () => !!API && !!key && !owner && !loaded;
function renderHero() {
  const box = $('hero');
  if (API && !key) {
    box.replaceChildren(h('h1', {}, '100 push-ups a day, all of 2027'), h('p', { class: 'lead' }, `${NAME} is doing it. Friends are watching.`));
    return;
  }
  if (waiting()) { box.replaceChildren(h('h1', {}, offline ? 'Can’t load this yet' : 'Loading…'), h('p', { class: 'lead' }, offline ? 'Check your connection. It will keep trying.' : '')); return; }
  const s = stats(), left = Math.max(0, DAILY - s.now), note = days[s.t] && days[s.t].note;
  let title, lead, tools = [];
  if (s.before) { title = 'Starts 1 January'; lead = `${plural(dayNo(START) - dayNo(s.t), 'day')} to go.`; }
  else if (s.over) { title = `${fmt(s.total)} push-ups in 2027`; lead = s.total >= TARGET ? 'Target beaten. Every rep counted.' : `${fmt(TARGET - s.total)} short of 36,500.`; }
  else if (owner) {
    title = left ? (s.now ? `${left} to go today` : '100 to go today') : `Done. ${fmt(s.now)} today`;
    lead = left ? `${timeLeft()} left${s.streak ? ` to keep a ${s.streak}-day streak` : ''}.` : s.streak > 1 ? `${s.streak} days in a row.` : 'See you tomorrow.';
    tools = [
      h('div', { class: 'adds' }, [10, 20, 25, 50].map(n => btn('+' + n, () => { const c = days[s.t] || { reps: 0, note: '' }; setDay(s.t, Math.min(5000, c.reps + n), c.note); }, '', { 'aria-label': `Add ${n} push-ups` }))),
      h('div', { class: 'row' },
        !left && btn('Share today', () => shareDay(s.t), 'btn line'),
        btn(s.now || note ? 'Edit total or caption' : 'Type a total or caption', () => edit(s.t), 'link'))
    ];
  } else {
    title = !left ? `${NAME} did ${fmt(s.now)} today` : s.now ? `${NAME} is ${left} short today` : `${NAME} has done nothing today`;
    lead = !left ? (s.streak > 1 ? `${s.streak} days in a row. Annoyingly good.` : 'Fair play.') : `${timeLeft()} left.`;
    tools = [h('div', { class: 'row' },
      left ? btn('Roast ' + NAME, () => startRoast(s.t), 'btn yellow') : btn('Say something', () => openDay(s.t, true), 'btn yellow'),
      left && btn('Nudge the group chat', () => share(s.now ? `${NAME} is still ${left} push-ups short today. ${timeLeft()} left.` : `${NAME} still hasn’t done any push-ups today. ${timeLeft()} left.`), 'btn line'))];
  }
  const hadFocus = box.contains(document.activeElement) && document.activeElement.textContent;
  box.replaceChildren(
    h('div', { class: 'who' }, h('span', {}, '100 push-ups a day'), h('span', {}, s.before || s.over ? '2027' : `Day ${s.n} of 365`)),
    h('h1', {}, title), h('p', { class: 'lead' }, lead), s.before || s.over ? '' : tally(s.now), ...tools);
  if (hadFocus) { const b = [...box.querySelectorAll('button')].find(b => b.textContent === hadFocus); if (b) b.focus({ preventScroll: true }); }
}

function renderYear() {
  const s = stats(), pct = Math.min(100, s.total / TARGET * 100), due = Math.min(100, s.finished / DAYS * 100), b = s.balance;
  const they = owner ? 'You’re' : `${NAME} is`;
  $('year').replaceChildren(
    h('h2', {}, `${fmt(s.total)} done`),
    h('p', { class: 'sum' }, b > 0 ? `${they} ${fmt(b)} ahead of schedule.` : b < 0 ? `${they} ${fmt(-b)} behind schedule.` : `${they} exactly on schedule.`),
    h('div', { class: 'track' }, h('span', { style: `width:${pct}%` }), h('i', { style: `left:min(${due}%,calc(100% - 3px))` })),
    h('p', { class: 'key' }, `${pct.toFixed(1)}% of 36,500. The red line is where 100 a day would be.`),
    h('dl', {},
      h('dt', {}, 'Current streak'), h('dd', {}, plural(s.streak, 'day')),
      h('dt', {}, 'Days missed completely'), h('dd', {}, fmt(s.missed)),
      !s.over && [h('dt', {}, 'Needed per day from now'), h('dd', {}, fmt(Math.ceil(s.need)))]));
}

function renderCal() {
  const t = today(); if (month === null) month = t < START ? 0 : t > END ? 11 : Number(t.slice(5, 7)) - 1;
  const first = new Date(Date.UTC(2027, month, 1)), count = new Date(Date.UTC(2027, month + 1, 0)).getUTCDate();
  const move = (by, id) => { month += by; renderCal(); const b = $(id); if (b && !b.disabled) b.focus({ preventScroll: true }); };
  const cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => h('span', { 'aria-hidden': 'true' }, d));
  for (let i = 0; i < (first.getUTCDay() + 6) % 7; i++) cells.push(h('i'));
  for (let i = 1; i <= count; i++) {
    const d = `2027-${String(month + 1).padStart(2, '0')}-${String(i).padStart(2, '0')}`, future = d > t, k = future ? '' : kind(d, t);
    const text = { done: '100 or more', part: 'under 100', open: 'today', miss: 'missed' }[k] || 'not yet';
    cells.push(btn(String(i), () => openDay(d), `${k === 'open' ? (days[d] && days[d].reps ? 'part' : '') : k} ${d === t ? 'today' : ''}`, { disabled: future, 'aria-label': `${longDate(d)}, ${text}` }));
  }
  $('cal').replaceChildren(
    h('div', { class: 'calhead' },
      btn('‹', () => move(-1, 'prevM'), '', { id: 'prevM', 'aria-label': 'Previous month', disabled: month === 0 }),
      h('h3', {}, first.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' })),
      btn('›', () => move(1, 'nextM'), '', { id: 'nextM', 'aria-label': 'Next month', disabled: month === 11 })),
    h('div', { class: 'grid' }, cells),
    h('p', { class: 'key', style: 'margin-top:8px' }, 'Blue is 100 or more, yellow is under 100, red is missed.'));
}

function post(d, t) {
  const v = days[d] || { reps: 0, note: '' }, k = kind(d, t), social_ = API && key;
  const title = k === 'miss' ? (v.note ? 'No push-ups, one excuse' : 'No push-ups, no excuse') : k === 'open' && !v.reps ? 'Nothing yet' : plural(v.reps, 'push-up');
  const el = h('article', { class: 'post ' + k, id: 'd' + d },
    h('div', { class: 'top' }, h('span', {}, d === t ? 'Today' : longDate(d)), h('span', {}, 'Day ' + dayNo(d))),
    h('h3', {}, title), v.note && h('p', { class: 'note' }, v.note));
  const row = h('div', { class: 'row' });
  if (social_) for (const [e, label] of Object.entries(EMOJI)) {
    const r = social.reactions.find(r => r.day === d && r.emoji === e), on = !!(r && r.mine);
    row.append(btn(e + (r ? ' ' + r.n : ''), ev => { ev.currentTarget.disabled = true; act('react', { ...me(), p_day: d, p_emoji: e, p_on: !on }).catch(x => { say(x.message); renderFeed(true); }); }, 'react', { 'aria-pressed': String(on), 'aria-label': `${label}, ${r ? r.n : 0}` }));
  }
  if (owner) {
    row.append(btn(k === 'miss' && !v.note ? 'Add reps or an excuse' : 'Edit', () => edit(d), 'link'));
    if (v.reps) row.append(btn('Share', () => shareDay(d), 'link'));
  }
  if (row.childNodes.length) el.append(row);
  if (!social_) return el;
  const list = social.comments.filter(c => c.day === d);
  if (list.length) el.append(h('ul', { class: 'comments' }, list.map(c => h('li', { class: isNew(c) ? 'fresh' : null },
    h('div', { class: 'meta' }, h('b', {}, c.name), c.owner && h('span', { class: 'tagd' }, 'The accused'), h('span', {}, ago(c.at)),
      (c.mine || owner) && btn('Delete', () => { if (confirm('Delete this comment?')) act('delete_comment', { ...me(), p_id: c.id }).catch(x => say(x.message)); }, '', { 'aria-label': `Delete comment from ${c.name}` })),
    h('div', {}, c.body)))));
  el.append(writer(d, k));
  return el;
}

function writer(d, k) {
  const dr = drafts[d];
  if (!dr) {
    const roast = !owner && k !== 'done';
    return h('div', { class: 'row' }, btn(owner ? 'Reply' : roast ? 'Roast ' + NAME : 'Comment', () => roast ? startRoast(d) : openDay(d, true), 'btn'));
  }
  const name = store.get('name', ''), err = h('p', { class: 'err', role: 'alert' });
  const area = h('textarea', { maxlength: 280, rows: 2, 'aria-label': 'Your comment', placeholder: k === 'done' || owner ? 'Say something' : 'Write your roast', value: dr.text, oninput: e => { dr.text = e.target.value; } });
  const nameBox = !owner && h('input', { maxlength: 24, autocomplete: 'given-name', value: dr.name ?? name, oninput: e => { dr.name = e.target.value; } });
  const send = h('button', { class: 'btn', type: 'submit' }, 'Post');
  return h('form', { class: 'write', onsubmit: async e => {
    e.preventDefault();
    const body = area.value.trim(), who = owner ? NAME.slice(0, 24) : nameBox.value.trim();
    if (!who) { err.textContent = 'Add your name so ' + NAME + ' knows who said it.'; nameBox.focus(); return; }
    if (!body) { err.textContent = 'Write something first.'; area.focus(); return; }
    send.disabled = true; err.textContent = '';
    try {
      await rpc('comment', { ...me(), p_name: who, p_day: d, p_body: body });
      if (!owner) store.set('name', who);
      delete drafts[d];
      if (refreshing) await refreshing;
      await refresh(); renderFeed(true); say('Posted.');
    } catch (x) { err.textContent = x.message; send.disabled = false; }
  } },
    nameBox && h('label', {}, 'Your name', nameBox), area,
    h('div', { class: 'row' }, send,
      !owner && k !== 'done' && btn('Suggest a roast', () => { dr.text = area.value = nextRoast(); area.focus(); }, 'btn line'),
      btn('Cancel', () => { delete drafts[d]; renderFeed(true); }, 'link')), err);
}
let roastAt = Math.floor(Math.random() * ROASTS.length);
const nextRoast = () => ROASTS[roastAt++ % ROASTS.length];
function startRoast(d) { if (!drafts[d]) drafts[d] = { text: nextRoast() }; openDay(d, true); }
function openDay(d, write) {
  const back = Math.min(DAYS, dayNo(today())) - dayNo(d) + 1;
  if (back > shown) shown = back + 3;
  if (write && !drafts[d]) drafts[d] = { text: '' };
  renderFeed(true);
  const el = $('d' + d); if (!el) return;
  el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  if (write) { const f = el.querySelector('form'), n = f.querySelector('input'); (n && !n.value ? n : f.querySelector('textarea')).focus({ preventScroll: true }); }
}

function renderFeed(force) {
  const box = $('feed'), a = document.activeElement;
  if (!force && box.contains(a) && /INPUT|TEXTAREA/.test(a.tagName)) { feedStale = true; return; }   // don't redraw while someone's typing
  feedStale = false;
  const t = today(), last = Math.min(DAYS, dayNo(t)), list = [];
  for (let n = last; n >= 1 && list.length < shown; n--) list.push(post(dayAt(n), t));
  box.replaceChildren(h('h2', {}, 'Day by day'), ...(list.length ? list : [h('p', {}, 'The first day appears here on 1 January.')]),
    last > shown ? btn('Show earlier days', () => { shown += 20; renderFeed(true); }, 'btn line') : '');
}
$('feed').addEventListener('focusout', () => setTimeout(() => { if (feedStale) renderFeed(); }, 200));

const isNew = c => !c.mine && seen > 0 && c.id > seen;
let newsDone = false;
function renderNews() {
  const fresh = API && key && !newsDone ? social.comments.filter(isNew) : [], el = $('news');
  el.hidden = !fresh.length;
  if (!fresh.length) return;
  const c = fresh[fresh.length - 1];
  el.textContent = fresh.length === 1 ? `New comment from ${c.name}` : `${fresh.length} new comments, latest from ${c.name}`;
  el.onclick = () => { newsDone = true; el.hidden = true; openDay(c.day); };
}

function renderFoot() {
  const f = $('foot'), kids = [];
  if (API && !key) { f.replaceChildren(); return; }
  if (owner) {
    if (API) kids.push(h('h2', {}, 'Friends'), h('p', {}, 'Anyone with your invite link can see your days, react and comment. They don’t need an account.'),
      h('div', { class: 'row' },
        btn('Share invite link', () => share('I’m doing 100 push-ups a day for all of 2027. Roast me when I miss one.')),
        btn('Replace invite link', () => { if (confirm('Make a new link? The old one stops working for everyone, so you’ll need to send the new one round.')) act('new_invite', { p_key: key }).then(() => { renderFoot(); say('New link ready. Share it with your friends.'); }).catch(x => say(x.message)); }, 'btn line')));
    else kids.push(h('h2', {}, 'Friends mode is off'), h('p', {}, 'Your push-ups are saved on this device only. To let friends follow and comment, do the one-off setup in README.md.'));
    kids.push(h('div', { class: 'row' }, btn('Save a backup', backup, 'link'), btn('Load a backup', () => $('importFile').click(), 'link'), API && btn('Sign out', () => { if (confirm(Object.keys(pending).length ? 'Some push-ups haven’t been sent yet. Sign out anyway? They stay on this phone.' : 'Sign out on this device?')) signOut(); }, 'link')));
  } else kids.push(h('p', { class: 'small' }, `Only people with ${NAME}’s invite link can see this. Your name and comments are visible to all of them.`),
    h('div', { class: 'row' }, btn('Leave on this device', () => signOut(), 'link')));
  f.replaceChildren(...kids);
}

function renderGate() {
  const g = $('gate'); if (g.childNodes.length && !gateMsg) return;
  const e1 = h('p', { class: 'err', role: 'alert' }, gateMsg), e2 = h('p', { class: 'err', role: 'alert' });
  const link = h('input', { autocomplete: 'off', autocapitalize: 'off', required: true });
  const own = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  gateMsg = '';
  g.replaceChildren(
    h('form', { onsubmit: e => { e.preventDefault(); trySignIn(link.value, false, e1); } }, h('h2', { style: 'margin:0' }, 'Got an invite?'),
      h('label', {}, 'Paste the invite link', link), h('div', {}, h('button', { class: 'btn' }, 'Open')), e1),
    h('form', { onsubmit: e => { e.preventDefault(); trySignIn(own.value, true, e2); } }, h('h2', { style: 'margin:0' }, `I’m ${NAME}`),
      h('label', {}, 'Owner key', own), h('div', {}, h('button', { class: 'btn line' }, 'Sign in')), e2));
}

function render(force) {
  const gated = !!API && !key;
  $('gate').hidden = !gated; $('main').hidden = gated || waiting();
  renderHero(); renderFoot(); renderNews();
  if (gated) { renderGate(); return; }
  $('gate').replaceChildren();
  if (waiting()) return;
  renderYear(); renderCal(); renderFeed(force);
}

// ---------- owner tools ----------
function shareDay(d) {
  const s = stats(), r = days[d] ? days[d].reps : 0, note = days[d] && days[d].note;
  share(`Day ${dayNo(d)}: ${plural(r, 'push-up')}.${note ? ' “' + note + '”' : ''} ${fmt(s.total)} done, ${fmt(Math.max(0, TARGET - s.total))} to go.`);
}
let editing = null;
function edit(d) {
  editing = d; const v = days[d] || { reps: 0, note: '' };
  $('editTitle').textContent = d === today() ? 'Today' : longDate(d);
  $('editReps').value = v.reps; $('editNote').value = v.note;
  $('editNoteLabel').textContent = kind(d, today()) === 'miss' ? 'Excuse' : 'Caption';
  $('editor').showModal(); $('editReps').select();
}
$('editForm').addEventListener('submit', e => { e.preventDefault(); const n = Number($('editReps').value); if (!Number.isInteger(n) || n < 0 || n > 5000) return; $('editor').close(); setDay(editing, n, $('editNote').value.trim()); say('Saved.'); });
$('editCancel').onclick = () => $('editor').close();
function backup() {
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(days, null, 2)], { type: 'application/json' })), download: 'push-ups-2027-backup.json' });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('importFile').onchange = async e => {
  let data = null; try { data = cleanDays(JSON.parse(await e.target.files[0].text())); } catch {}
  e.target.value = '';
  if (!data) { alert('That isn’t a push-ups backup file.'); return; }
  const n = Object.keys(data).filter(d => d <= today());
  if (!n.length || !confirm(`Load ${plural(n.length, 'day')}? They replace what’s saved for those dates.`)) return;
  for (const d of n) { days[d] = data[d]; if (API) pending[d] = 1; }
  store.set('days', days); store.set('pending', pending); render(true); if (API && key) refresh();
};

// ---------- start ----------
readHash();
render();
refresh();
addEventListener('hashchange', () => { readHash(); render(); refresh(); });
addEventListener('online', refresh);
let drawnDay = today();
function tick() {
  if (document.visibilityState !== 'visible') return;
  if (today() !== drawnDay) { drawnDay = today(); lastTally = null; month = null; render(); }
  if (API && key) refresh(); else renderHero();
}
document.addEventListener('visibilitychange', tick);
setInterval(tick, 60000);
let wide = innerWidth >= 700;
addEventListener('resize', () => { if (wide !== innerWidth >= 700) { wide = !wide; renderHero(); } });
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
