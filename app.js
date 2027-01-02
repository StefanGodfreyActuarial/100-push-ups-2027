'use strict';
const CFG = window.PUSHUPS || {};
const TZ = CFG.timeZone || 'Europe/London';
const API = CFG.supabaseUrl.trim().replace(/\/+$/, '') + '/rest/v1/rpc/habits_';
const START = '2027-01-01', END = '2027-12-31', DAYS = 365;
const EMOJI = { '💪': 'Strong', '🔥': 'On fire', '🐔': 'Chicken' };
const ROASTS = [
  'The floor has asked if you’re OK. It hasn’t seen you all day.',
  'Your phone has been picked up more times today than you have.',
  'Rest day? Resting from what?',
  'Actuarially speaking, this streak had a short life expectancy.',
  'My nan says she’ll do yours if you hold her tea.',
  'New year, same you.',
  'Your goals called. They’d like to see other people.',
  '365 days, or 365 excuses?',
  'The only thing you’ve pushed today is your luck.',
  'I’ve seen more commitment from a parking ticket.',
  'Somewhere a gym mat is filing a missing person report.',
  'Zero is a bold opening bid.'
];
const PRESETS = [
  ['Push-ups', [['push-ups', 100]]], ['Pull-ups or push-ups', [['pull-ups', 50], ['push-ups', 100]]], ['Read', []],
  ['Steps', [['steps', 10000]]], ['Water', [['glasses', 8]]], ['Stretch', []], ['No alcohol', []], ['Something else', [['', '']]]
];

// ---------- storage ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('habits27.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('habits27.' + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem('habits27.' + k); } catch {} }
};
function oldStore(k) { try { return JSON.parse(localStorage.getItem('pu27.' + k)); } catch { return null; } }   // the push-ups-only app

const EMPTY = { me: null, admin: false, invite: '', people: [], goals: [], logs: [], notes: [], comments: [], reactions: [] };
let S = store.get('feed', null);                 // last copy of everything from the server
let pending = store.get('pending', {});          // 'goal|day' -> amounts, saved here but not sent yet
let key = store.get('key', null) || oldStore('key');
let friend = store.get('friend', null) || oldStore('friend');
if (!friend) friend = [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join('');
store.set('friend', friend); if (key) store.set('key', key);
const seen = store.get('seen', 0);               // newest comment id from the last visit
let sel = null;                                  // person picked in the tabs, null for everyone
let month = null, shownDays = 7, offline = false, lastJson = '', feedStale = false, gateMsg = '';
const lastTally = {}, drafts = {};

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
const names = list => list.length < 3 ? list.join(' and ') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];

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
  if (offline && key) say(Object.keys(pending).length ? 'Can’t reach the server. What you’ve logged is saved here and will be sent when it’s back.' : 'Can’t reach the server. Showing the last update.', true);
  else { $('status').hidden = true; $('status').textContent = ''; }
}

// ---------- server ----------
async function rpc(fn, args) {
  let res;
  try {
    res = await fetch(API + fn, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey.trim() },
      body: JSON.stringify(args), signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
    });
  } catch { throw Object.assign(new Error('Can’t reach the server. Check your connection and try again.'), { net: true }); }
  const text = await res.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const own = body && body.code === 'P0001';
    throw Object.assign(new Error(own ? body.message : 'The server couldn’t do that (error ' + res.status + ').'),
      { badKey: own && body.message === 'bad_key', rejected: own || res.status === 400 });
  }
  return body;
}

function applyPending() {
  for (const k in pending) { const [g, d] = k.split('|'); putLog(Number(g), d, pending[k]); }
}
function putLog(g, d, amounts) {
  S.logs = S.logs.filter(l => !(l.g === g && l.d === d));
  const goal = S.goals.find(x => x.id === g);
  if (goal && Object.values(amounts).some(v => v > 0)) S.logs.push({ g, d, a: amounts, s: shareOf(goal, amounts) });
}
let refreshing = null;
function refresh() { return refreshing || (refreshing = doRefresh().finally(() => { refreshing = null; })); }
async function doRefresh() {
  if (!key) return;
  const used = key;
  try {
    await flush();
    const f = await rpc('feed', { p_key: key, p_friend: friend });
    if (key !== used) return;
    offline = false; S = f; applyPending(); store.set('feed', S);
    await carryOver();
    if (f.comments.length) store.set('seen', Math.max(store.get('seen', 0), ...f.comments.map(c => c.id)));
    if (sel && !S.people.some(p => p.id === sel)) sel = null;
    const j = JSON.stringify([S, today()]);
    if (j !== lastJson) { lastJson = j; render(); } else renderHero();
  } catch (e) {
    if (key !== used) return;
    if (e.badKey) { signOut(S && S.me ? 'That sign-in link no longer works. Ask for a new one.' : 'That invite link no longer works. Ask for the new one.'); return; }
    offline = true; renderHero();
  }
  showOffline();
}
// Push-ups logged in the old app that never got sent
async function carryOver() {
  const old = oldStore('pending'), oldDays = oldStore('days');
  if (!S.admin || !old || !Object.keys(old).length) return;
  const goal = S.goals.find(g => g.p === S.me && g.options.some(o => o.unit === 'push-ups'));
  if (!goal) return;
  for (const d in old) if (oldDays && oldDays[d]) { pending[goal.id + '|' + d] = { 'push-ups': oldDays[d].reps }; }
  try { localStorage.setItem('pu27.pending', '{}'); } catch {}
  store.set('pending', pending); applyPending(); await flush();
}
let flushing = null;
function flush() { return flushing || (flushing = doFlush().finally(() => { flushing = null; })); }
async function doFlush() {
  for (let k; (k = Object.keys(pending)[0]);) {
    const [g, d] = k.split('|'), sent = JSON.stringify(pending[k]);
    try { await rpc('log', { p_key: key, p_goal: Number(g), p_day: d, p_amounts: pending[k] }); }
    catch (e) { if (!e.rejected || e.badKey) throw e; say(e.message); }
    if (JSON.stringify(pending[k]) === sent) { delete pending[k]; store.set('pending', pending); }
  }
}
function logAmounts(goal, d, amounts) {
  pending[goal.id + '|' + d] = amounts; store.set('pending', pending);
  putLog(goal.id, d, amounts); store.set('feed', S);
  render(true); refresh();
}
async function act(fn, args) {
  const out = await rpc(fn, args);
  if (refreshing) await refreshing;
  await refresh();
  render(true);
  return out;
}

// ---------- sign-in ----------
function readHash() {
  const m = location.hash.match(/^#(join|me)=([0-9a-f]{8,64})$/i);
  if (!m) return;
  const k = m[2].toLowerCase();
  if (m[1] === 'me') history.replaceState(null, '', location.pathname + location.search);   // a personal key shouldn't sit in the address bar
  if (k === key || (m[1] === 'join' && S && S.me)) return;           // signed-in people stay signed in
  key = k; S = null; pending = {}; lastJson = ''; sel = null;
  store.set('key', key); store.del('feed'); store.del('pending');
}
function signOut(msg) {
  key = null; S = null; pending = {}; gateMsg = msg || ''; lastJson = ''; sel = null;
  ['key', 'feed', 'pending'].forEach(store.del);
  try { localStorage.removeItem('pu27.key'); } catch {}
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  render();
}
async function trySignIn(value, errEl) {
  errEl.textContent = 'Checking…';
  const k = (value.match(/#(?:join|me)=([0-9a-f]+)/i) || [, value.trim()])[1].toLowerCase();
  try {
    await rpc('feed', { p_key: k, p_friend: friend });
    key = k; gateMsg = ''; store.set('key', key); await refresh(); render();
  } catch (e) { errEl.textContent = e.badKey ? 'That doesn’t match anyone. Copy the whole link and try again.' : e.message; }
}

// ---------- sharing ----------
const base = () => location.origin + location.pathname;
const inviteUrl = () => base() + '#join=' + S.invite;
async function share(text, url = inviteUrl()) {
  if (navigator.share) { try { await navigator.share({ text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text + ' ' + url); say('Copied. Paste it into a message.'); }
  catch { prompt('Copy this:', text + ' ' + url); }
}

// ---------- goals and days ----------
const me = () => S.people.find(p => p.id === S.me);
const nameOf = p => (S.people.find(x => x.id === p) || {}).name || '';
const activeOn = (g, d) => g.start <= d && (!g.end || d < g.end);
const goalsOn = (p, d) => S.goals.filter(g => g.p === p && activeOn(g, d));
const logOf = (g, d) => S.logs.find(l => l.g === g.id && l.d === d);
const shareOf = (g, a) => g.options.length ? g.options.reduce((s, o) => s + (a[o.unit] || 0) / o.target, 0) : a.done || 0;
const done = l => !!l && l.s >= 0.9999;
const noteOf = (p, d) => (S.notes.find(n => n.p === p && n.d === d) || {}).n || '';
const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
const target = g => g.options.map(o => `${fmt(o.target)} ${o.unit}`).join(' or ');
const amountText = l => Object.entries(l.a).map(([u, v]) => `${fmt(v)} ${u}`).join(' + ');
// What's left, in the terms of each choice: "30 push-ups" or "15 pull-ups or 30 push-ups"
const leftText = (g, l) => g.options.map(o => `${fmt(Math.ceil((1 - (l ? l.s : 0)) * o.target - 1e-6))} ${o.unit}`).join(' or ');
function dayState(p, d) {                          // done, part, open (today, nothing yet), miss, or none
  const gs = goalsOn(p, d); if (!gs.length) return 'none';
  const ls = gs.map(g => logOf(g, d));
  if (ls.every(done)) return 'done';
  if (ls.some(Boolean)) return 'part';
  return d === today() ? 'open' : 'miss';
}
function streak(test) {                            // today only helps, it never breaks a streak
  const t = today(), last = Math.min(DAYS, dayNo(t)); let n = 0;
  for (let i = last; i >= 1; i--) {
    const r = test(dayAt(i));
    if (r === true) n++; else if (r === null || (i === last && dayAt(i) === t)) continue; else break;
  }
  return n;
}
function goalStats(g) {
  const t = today(), logs = S.logs.filter(l => l.g === g.id), from = dayNo(g.start), to = dayNo(g.end || (t > END ? '2028-01-01' : t));
  const over = Math.max(0, to - from), now = !g.end && logs.find(l => l.d === t);
  const sum = {}; for (const l of logs) for (const [u, v] of Object.entries(l.a)) sum[u] = (sum[u] || 0) + v;
  return { logs, over, sum, hit: logs.filter(done).length, outOf: over + (done(now) ? 1 : 0), now,
    streak: streak(d => !activeOn(g, d) ? null : done(logOf(g, d))) };
}

// ---------- drawing ----------
function tally(id, n, of, label) {                 // one stroke each, in five-bar gates
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  const gates = Math.ceil(of / 5), per = Math.min(gates, innerWidth >= 700 ? 10 : 5), full = innerWidth >= 700 ? 10 : 5, rows = Math.ceil(gates / per), W = 62, H = 54;
  svg.setAttribute('viewBox', `0 0 ${full * W - 16} ${rows * H - 10}`); svg.setAttribute('class', 'tally');
  svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label);
  const from = id in lastTally && n > lastTally[id] ? lastTally[id] : n;
  for (let i = 0; i < of; i++) {
    const g = Math.floor(i / 5), s = i % 5, x = (g % per) * W + 3, y = Math.floor(g / per) * H + 3;
    const j = k => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1) * 2;      // steady hand-drawn wobble
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', s < 4 ? `M${x + 5 + s * 10 + j(1)} ${y + j(2)}L${x + 5 + s * 10 + j(3)} ${y + 37 + j(4)}` : `M${x - 1 + j(1)} ${y + 31 + j(2)}L${x + 41 + j(3)} ${y + 6 + j(4)}`);
    if (i < n) p.setAttribute('class', i >= from ? 'on new' : 'on');
    if (i < n && i >= from) p.style.animationDelay = (i - from) * 14 + 'ms';
    svg.append(p);
  }
  lastTally[id] = n;
  return svg;
}
function steps(t) {                                // useful amounts for the + buttons
  if (t <= 12) return [1, 2, 5].filter(x => x === 1 || x < t);
  const s = [.1, .2, .25, .5].map(f => t * f).filter(Number.isInteger);
  return s.length ? s : [1, 5, 10];
}
function goalBlock(g, d, alone) {
  const l = logOf(g, d), a = l ? l.a : {}, s = l ? l.s : 0;
  if (!g.options.length) return h('div', { class: 'goal' },
    btn([h('span', { class: 'box', 'aria-hidden': 'true' }, s ? '✓' : ''), h('span', {}, g.title)], () => logAmounts(g, d, s ? {} : { done: 1 }), 'tick', { 'aria-pressed': String(!!s), 'data-k': 't' + g.id }));
  const marks = Math.min(100, Math.max(...g.options.map(o => o.target))), many = g.options.length > 1;
  const text = s >= 0.9999 ? `Done: ${amountText(l)}` : l ? `${amountText(l)} so far, ${leftText(g, l)} to go` : target(g);
  return h('div', { class: 'goal' },
    !alone && h('h2', {}, g.title), (!alone || many || s >= 0.9999) && h('p', { class: 'sub' }, text),
    tally(g.id, Math.min(marks, Math.floor(s * marks + 1e-6)), marks, `${g.title}: ${Math.floor(s * 100 + 1e-6)}%`),
    g.options.map(o => h('div', { class: 'addrow' }, many && h('span', { class: 'unit' }, capital(o.unit)),
      h('div', { class: 'adds', style: `grid-template-columns:repeat(${steps(o.target).length},1fr)` }, steps(o.target).map(n => btn('+' + fmt(n), () => {
        const cur = (logOf(g, d) || { a: {} }).a;
        logAmounts(g, d, { ...cur, [o.unit]: Math.min(1000000, (cur[o.unit] || 0) + n) });
      }, '', { 'aria-label': `Add ${n} ${o.unit}`, 'data-k': g.id + o.unit + n }))))));
}

function renderHero() {
  const box = $('hero'), put = (...kids) => {
    const k = box.contains(document.activeElement) && document.activeElement.dataset.k;
    box.replaceChildren(...kids.flat().filter(x => x));
    if (k) { const b = [...box.querySelectorAll('button')].find(b => b.dataset.k === k); if (b) b.focus({ preventScroll: true }); }
  };
  if (!key) return put(h('h1', {}, 'Daily habits, all of 2027'), h('p', { class: 'lead' }, 'Do them every day. Friends are watching.'));
  if (!S) return put(h('h1', {}, offline ? 'Can’t load this yet' : 'Loading…'), offline && h('p', { class: 'lead' }, 'Check your connection. It will keep trying.'));
  const t = today(), head = who => h('div', { class: 'who' }, h('span', {}, who), h('span', {}, t < START || t > END ? '2027' : `Day ${dayNo(t)} of 365`));
  if (t > END) return put(head('Daily habits'), h('h1', {}, 'That’s 2027 done'), h('p', { class: 'lead' }, 'Nothing more to log. The whole year is below.'));
  if (S.me) {
    const gs = goalsOn(S.me, t), left = gs.filter(g => !done(logOf(g, t)));
    if (!gs.length) return put(head(me().name), h('h1', {}, `Hi ${me().name}, pick your goals`), h('p', { class: 'lead' }, 'Choose what you’ll do every day. You can change it whenever you like.'), btn('Add a goal', () => editGoal(null), 'btn yellow'));
    const alone = gs.length === 1, g = gs[0], l = logOf(g, t), st = streak(d => { const k = dayState(S.me, d); return k === 'none' ? null : k === 'done'; });
    const title = !left.length ? 'Done for today' : alone && g.options.length === 1 ? `${fmt(Math.ceil((1 - (l ? l.s : 0)) * g.options[0].target - 1e-6))} to go today` : alone ? `${g.title}: not done yet` : `${left.length} of ${gs.length} goals to go`;
    return put(head(me().name), h('h1', {}, title),
      h('p', { class: 'lead' }, left.length ? `${timeLeft()} left${st ? ` to keep a ${st}-day streak` : ''}.` : st > 1 ? `${st} days in a row.` : 'See you tomorrow.'),
      h('div', { class: 'goals' }, gs.map(g => goalBlock(g, t, alone))),
      h('div', { class: 'row' }, !left.length && btn('Share today', () => shareDay(t), 'btn line', { 'data-k': 'share' }), btn(noteOf(S.me, t) ? 'Edit totals or caption' : 'Type a total or caption', () => editDay(t), 'link', { 'data-k': 'edit' })));
  }
  const playing = S.people.filter(p => goalsOn(p.id, t).length), lazy = playing.filter(p => dayState(p.id, t) !== 'done'), idle = lazy.filter(p => dayState(p.id, t) === 'open');
  const title = !playing.length ? 'No goals set yet' : !lazy.length ? (playing.length > 1 ? 'Everyone’s done today' : `${playing[0].name} is done today`)
    : idle.length === lazy.length ? `${names(idle.map(p => p.name))} ${idle.length > 1 ? 'have' : 'has'} done nothing today` : `${names(lazy.map(p => p.name))} ${lazy.length > 1 ? 'aren’t' : 'isn’t'} finished today`;
  put(head('Daily habits'), h('h1', {}, title), h('p', { class: 'lead' }, lazy.length ? `${timeLeft()} left.` : playing.length ? 'Annoyingly good.' : ''),
    lazy.length && h('div', { class: 'row', style: 'margin-top:22px' }, lazy.map(p => btn('Roast ' + p.name, () => startRoast(p.id, t), 'btn yellow')),
      btn('Nudge the group chat', () => share(`${names(lazy.map(p => p.name))} still ${lazy.length > 1 ? 'haven’t' : 'hasn’t'} finished today. ${timeLeft()} left.`), 'btn line')));
}

const panelPerson = () => sel || S.me || (S.people[0] || {}).id;
function renderTabs() {
  const box = $('tabs'); box.hidden = S.people.length < 2; if (box.hidden) { box.replaceChildren(); return; }
  const tab = (id, label) => btn(label, () => { sel = id; month = null; render(true); }, '', { 'aria-pressed': String(sel === id) });
  box.replaceChildren(tab(null, 'Everyone'), ...S.people.map(p => tab(p.id, p.id === S.me ? 'Me' : p.name)));
}
function renderYear() {
  const pid = panelPerson(), box = $('year'); if (!pid) { box.replaceChildren(); return; }
  const mine = pid === S.me, t = today(), gs = S.goals.filter(g => g.p === pid), live = gs.filter(g => !g.end), old = gs.filter(g => g.end);
  const st = streak(d => { const k = dayState(pid, d); return k === 'none' ? null : k === 'done'; });
  box.replaceChildren(h('h2', {}, mine ? 'Your year' : `${nameOf(pid)}’s year`),
    live.length < 2 ? '' : h('p', { class: 'sum' }, `${plural(st, 'day')} in a row with everything done.`),
    ...live.map(g => {
      const s = goalStats(g), one = g.options.length === 1 && g.options[0], runs = DAYS - dayNo(g.start) + 1;
      const totals = Object.entries(s.sum).map(([u, v]) => `${fmt(v)} ${u}`).join(', ');
      let line, pct, due = s.over / runs * 100;
      if (one) {
        const total = s.sum[one.unit] || 0, nowN = s.now ? s.now.a[one.unit] || 0 : 0, bal = total - nowN - s.over * one.target + Math.max(0, nowN - one.target);
        pct = total / (runs * one.target) * 100;
        line = bal > 0 ? `${fmt(bal)} ahead of schedule` : bal < 0 ? `${fmt(-bal)} behind schedule` : 'Exactly on schedule';
      } else { pct = s.hit / runs * 100; line = `Done ${s.hit} of ${plural(s.outOf, 'day')}`; }
      return h('div', { class: 'gstat' }, h('h3', {}, g.title), totals && g.options.length ? h('p', {}, h('b', {}, totals)) : null,
        h('p', {}, `${line}. ${s.streak ? plural(s.streak, 'day') + ' in a row.' : 'No streak right now.'}`),
        h('div', { class: 'track' }, h('span', { style: `width:${Math.min(100, pct)}%` }), h('i', { style: `left:min(${due}%,calc(100% - 3px))` })));
    }),
    live.length ? h('p', { class: 'key' }, 'Each bar is the whole year. The red line is where it should be by now.') : h('p', {}, mine ? 'No goals yet.' : 'No goals set yet.'),
    ...old.map(g => h('p', { class: 'key' }, `${g.title}: stopped ${shortDate(g.end)}, done ${plural(goalStats(g).hit, 'day')}.`)));
}
const shortDate = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function renderCal() {
  const pid = panelPerson(); if (!pid) { $('cal').replaceChildren(); return; }
  const t = today(); if (month === null) month = t < START ? 0 : t > END ? 11 : Number(t.slice(5, 7)) - 1;
  const first = new Date(Date.UTC(2027, month, 1)), count = new Date(Date.UTC(2027, month + 1, 0)).getUTCDate();
  const move = (by, id) => { month += by; renderCal(); const b = $(id); if (b && !b.disabled) b.focus({ preventScroll: true }); };
  const cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => h('span', { 'aria-hidden': 'true' }, d));
  for (let i = 0; i < (first.getUTCDay() + 6) % 7; i++) cells.push(h('i'));
  for (let i = 1; i <= count; i++) {
    const d = `2027-${String(month + 1).padStart(2, '0')}-${String(i).padStart(2, '0')}`, k = d > t ? 'none' : dayState(pid, d);
    const text = { done: 'all done', part: 'partly done', open: 'nothing yet', miss: 'missed', none: d > t ? 'not yet' : 'no goals' }[k];
    cells.push(btn(String(i), () => openDay(pid, d), `${k} ${d === t ? 'today' : ''}`, { disabled: k === 'none', 'aria-label': `${longDate(d)}, ${text}` }));
  }
  $('cal').replaceChildren(
    h('div', { class: 'calhead' },
      btn('‹', () => move(-1, 'prevM'), '', { id: 'prevM', 'aria-label': 'Previous month', disabled: month === 0 }),
      h('h3', {}, first.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' })),
      btn('›', () => move(1, 'nextM'), '', { id: 'nextM', 'aria-label': 'Next month', disabled: month === 11 })),
    h('div', { class: 'grid' }, cells),
    h('p', { class: 'key', style: 'margin-top:8px' }, 'Blue is everything done, yellow is some of it, red is missed.'));
}

const postId = (p, d) => `d${d}p${p}`;
function post(p, d) {
  const gs = goalsOn(p, d), k = dayState(p, d), mine = p === S.me, note = noteOf(p, d), isToday = d === today(), many = S.people.length > 1;
  const headline = k === 'miss' ? (note ? 'Nothing done, one excuse' : 'Nothing done, no excuse') : k === 'open' ? 'Nothing yet' : gs.length === 1 && gs[0].options.length ? amountText(logOf(gs[0], d)) : k === 'done' ? 'All done' : `${gs.filter(g => done(logOf(g, d))).length} of ${gs.length} done`;
  const showList = gs.length > 1 || (gs.length === 1 && !gs[0].options.length);
  const el = h('article', { class: 'post ' + k, id: postId(p, d) },
    h('div', { class: 'top' }, h('span', { class: 'pname' }, many ? nameOf(p) : isToday ? 'Today' : longDate(d)), h('span', {}, 'Day ' + dayNo(d))),
    h('h3', {}, headline), note && h('p', { class: 'note' }, note),
    showList && h('ul', { class: 'glist' }, gs.map(g => {
      const l = logOf(g, d), ok = done(l);
      return h('li', { class: ok ? 'ok' : l ? 'some' : 'no' }, h('span', { class: 'mark', 'aria-label': ok ? 'Done' : l ? 'Partly done' : isToday ? 'Not yet' : 'Missed' }, ok ? '✓' : l ? '–' : isToday ? '' : '✕'),
        h('span', {}, g.title, l && g.options.length ? h('span', { class: 'amt' }, ' ' + amountText(l)) : !l && g.options.length ? h('span', { class: 'amt' }, ' ' + target(g)) : ''));
    })));
  const row = h('div', { class: 'row' });
  for (const [e, label] of Object.entries(EMOJI)) {
    if (e === '🐔' && k === 'done') continue;        // finished the day: encouragement only
    const r = S.reactions.find(r => r.p === p && r.d === d && r.e === e), on = !!(r && r.mine);
    row.append(btn(e + (r ? ' ' + r.n : ''), ev => { ev.currentTarget.disabled = true; act('react', { p_key: key, p_friend: friend, p_person: p, p_day: d, p_emoji: e, p_on: !on }).catch(x => { say(x.message); renderFeed(true); }); }, 'react', { 'aria-pressed': String(on), 'aria-label': `${label}, ${r ? r.n : 0}` }));
  }
  if (mine) row.append(btn(k === 'miss' && !note ? 'Add it or an excuse' : 'Edit', () => editDay(d), 'link'), ...(k === 'done' || k === 'part' ? [btn('Share', () => shareDay(d), 'link')] : []));
  el.append(row);
  const list = S.comments.filter(c => c.p === p && c.d === d);
  if (list.length) el.append(h('ul', { class: 'comments' }, list.map(c => h('li', { class: isNew(c) ? 'fresh' : null },
    h('div', { class: 'meta' }, h('b', {}, c.name), c.by === p && h('span', { class: 'tagd' }, 'The accused'), h('span', {}, ago(c.at)),
      (c.mine || mine || S.admin) && btn('Delete', () => { if (confirm('Delete this comment?')) act('delete_comment', { p_key: key, p_friend: friend, p_id: c.id }).catch(x => say(x.message)); }, '', { 'aria-label': `Delete comment from ${c.name}` })),
    h('div', {}, c.body)))));
  el.append(writer(p, d, k));
  return el;
}

function writer(p, d, k) {
  const id = postId(p, d), dr = drafts[id], mine = p === S.me, roast = !mine && k !== 'done';
  if (!dr) return h('div', { class: 'row' }, btn(mine ? 'Reply' : roast ? 'Roast ' + nameOf(p) : 'Comment', () => roast ? startRoast(p, d) : openDay(p, d, true), 'btn'));
  const err = h('p', { class: 'err', role: 'alert' });
  const area = h('textarea', { maxlength: 280, rows: 2, 'aria-label': 'Your comment', placeholder: roast ? 'Write your roast' : 'Say something', value: dr.text, oninput: e => { dr.text = e.target.value; } });
  const nameBox = !S.me && h('input', { maxlength: 24, autocomplete: 'given-name', value: dr.name ?? (store.get('name', '') || oldStore('name') || ''), oninput: e => { dr.name = e.target.value; } });
  const send = h('button', { class: 'btn', type: 'submit' }, 'Post');
  return h('form', { class: 'write', onsubmit: async e => {
    e.preventDefault();
    const body = area.value.trim(), who = S.me ? me().name : nameBox.value.trim();
    if (!who) { err.textContent = 'Add your name so they know who said it.'; nameBox.focus(); return; }
    if (!body) { err.textContent = 'Write something first.'; area.focus(); return; }
    send.disabled = true; err.textContent = '';
    try {
      await rpc('comment', { p_key: key, p_friend: friend, p_name: who, p_person: p, p_day: d, p_body: body });
      if (!S.me) store.set('name', who);
      delete drafts[id];
      if (refreshing) await refreshing;
      await refresh(); renderFeed(true); say('Posted.');
    } catch (x) { err.textContent = x.message; send.disabled = false; }
  } },
    nameBox && h('label', {}, 'Your name', nameBox), area,
    h('div', { class: 'row' }, send, roast && btn('Suggest a roast', () => { dr.text = area.value = nextRoast(); area.focus(); }, 'btn line'),
      btn('Cancel', () => { delete drafts[id]; renderFeed(true); }, 'link')), err);
}
let roastAt = Math.floor(Math.random() * ROASTS.length);
const nextRoast = () => ROASTS[roastAt++ % ROASTS.length];
function startRoast(p, d) { const id = postId(p, d); if (!drafts[id]) drafts[id] = { text: nextRoast() }; openDay(p, d, true); }
function openDay(p, d, write) {
  const back = Math.min(DAYS, dayNo(today())) - dayNo(d) + 1;
  if (back > shownDays) shownDays = back + 2;
  if (sel && sel !== p) { sel = null; render(true); }
  if (write && !drafts[postId(p, d)]) drafts[postId(p, d)] = { text: '' };
  renderFeed(true);
  const el = $(postId(p, d)); if (!el) return;
  el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  if (write) { const f = el.querySelector('form'), n = f.querySelector('input'); (n && !n.value ? n : f.querySelector('textarea')).focus({ preventScroll: true }); }
}
function renderFeed(force) {
  const box = $('feed'), a = document.activeElement;
  if (!force && box.contains(a) && /INPUT|TEXTAREA/.test(a.tagName)) { feedStale = true; return; }   // don't redraw while someone's typing
  feedStale = false;
  const t = today(), last = Math.min(DAYS, dayNo(t)), kids = [], who = S.people.filter(p => !sel || p.id === sel);
  let n = last;
  for (; n >= 1 && n > last - shownDays; n--) {
    const d = dayAt(n), posts = who.filter(p => goalsOn(p.id, d).length).map(p => post(p.id, d));
    if (posts.length) { if (S.people.length > 1) kids.push(h('h2', { class: 'dayhead' }, d === t ? 'Today' : longDate(d))); kids.push(...posts); }
  }
  if (S.people.length < 2) kids.unshift(h('h2', {}, 'Day by day'));
  if (!kids.length) kids.push(h('p', {}, 'Days show up here once a goal is set.'));
  if (n >= 1 && S.goals.some(g => g.start <= dayAt(n) && (!sel || g.p === sel))) kids.push(btn('Show earlier days', () => { shownDays += 14; renderFeed(true); }, 'btn line'));
  box.replaceChildren(...kids);
}
$('feed').addEventListener('focusout', () => setTimeout(() => { if (feedStale) renderFeed(); }, 200));

const isNew = c => !c.mine && seen > 0 && c.id > seen;
let newsDone = false;
function renderNews() {
  const fresh = S && !newsDone ? S.comments.filter(isNew) : [], el = $('news');
  el.hidden = !fresh.length; if (!fresh.length) return;
  const c = fresh.find(c => c.p === S.me) || fresh[fresh.length - 1], on = c.p === S.me ? 'your day' : `${nameOf(c.p)}’s day`;
  el.textContent = fresh.length === 1 ? `${c.name} commented on ${on}` : `${fresh.length} new comments, including ${c.name} on ${on}`;
  el.onclick = () => { newsDone = true; el.hidden = true; openDay(c.p, c.d); };
}

function renderFoot() {
  const f = $('foot'), kids = [];
  if (!key || !S) { f.replaceChildren(); return; }
  if (S.me) {
    const gs = S.goals.filter(g => g.p === S.me && !g.end);
    kids.push(h('section', {}, h('h2', {}, 'Your goals'), h('ul', { class: 'plain' }, gs.map(g => h('li', {}, h('span', {}, h('b', {}, g.title), ' ', g.options.length ? target(g) : 'every day'), btn('Change', () => editGoal(g), 'link', { 'aria-label': 'Change ' + g.title })))), btn('Add a goal', () => editGoal(null))));
    if (S.admin) kids.push(h('section', {}, h('h2', {}, 'People'), h('p', {}, 'Everyone here has their own goals and logs them from their own phone.'),
      h('ul', { class: 'plain' }, S.people.map(p => h('li', {}, h('b', {}, p.name), p.id === S.me ? h('span', { class: 'small' }, 'You') : h('span', { class: 'row tight' },
        btn('New sign-in link', () => { if (confirm(`Make a new sign-in link for ${p.name}? Any earlier one stops working.`)) act('person_link', { p_key: key, p_person: p.id }).then(k => sendLink(p.name, k)).catch(x => say(x.message)); }, 'link', { 'aria-label': 'New sign-in link for ' + p.name }),
        btn('Remove', () => { if (confirm(`Remove ${p.name}? This deletes their goals, history and comments for good.`)) act('person_remove', { p_key: key, p_person: p.id }).then(() => say(p.name + ' removed.')).catch(x => say(x.message)); }, 'link', { 'aria-label': 'Remove ' + p.name }))))),
      btn('Add someone', () => { $('personErr').textContent = ''; $('personName').value = ''; $('personStep1').hidden = false; $('personStep2').hidden = true; $('person').showModal(); })));
    kids.push(h('section', {}, h('h2', {}, 'Spectators'), h('p', {}, 'Anyone with the invite link can see everyone’s days, react and comment. They don’t need an account.'),
      h('div', { class: 'row' }, btn('Share invite link', () => share('We’re doing our goals every day of 2027. Roast us when we don’t.')),
        S.admin && btn('Replace invite link', () => { if (confirm('Make a new link? The old one stops working, so you’ll need to send the new one round.')) act('new_invite', { p_key: key }).then(() => say('New link ready. Share it with your friends.')).catch(x => say(x.message)); }, 'btn line'))),
      h('div', { class: 'row' }, btn('Save a backup', backup, 'link'), btn('Sign out', () => { if (confirm(Object.keys(pending).length ? 'Some of what you logged hasn’t been sent yet and will be lost. Sign out anyway?' : 'Sign out on this device? You’ll need your sign-in link to get back in.')) signOut(); }, 'link')));
  } else kids.push(h('p', { class: 'small' }, 'Only people with the invite link can see this. Your name and comments are visible to all of them.'), h('div', { class: 'row' }, btn('Leave on this device', () => signOut(), 'link')));
  f.replaceChildren(...kids);
}
function renderGate() {
  const g = $('gate'); if (g.childNodes.length && !gateMsg) return;
  const err = h('p', { class: 'err', role: 'alert' }, gateMsg), link = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  gateMsg = '';
  g.replaceChildren(h('form', { onsubmit: e => { e.preventDefault(); trySignIn(link.value, err); } }, h('h2', { style: 'margin:0' }, 'Open your group'),
    h('label', {}, 'Paste your sign-in link, owner key or invite link', link), h('div', {}, h('button', { class: 'btn' }, 'Open')), err));
}
function render(force) {
  const ready = !!key && !!S;
  $('gate').hidden = !!key; $('main').hidden = !ready; $('tabs').hidden = true;
  renderHero(); renderFoot(); renderNews();
  if (!key) { renderGate(); return; }
  $('gate').replaceChildren(); if (!ready) return;
  renderTabs(); renderYear(); renderCal(); renderFeed(force);
}

// ---------- dialogs ----------
function shareDay(d) {
  const gs = goalsOn(S.me, d), bits = gs.map(g => { const l = logOf(g, d); return l ? (g.options.length ? amountText(l) : g.title.toLowerCase()) : null; }).filter(Boolean), note = noteOf(S.me, d);
  share(`Day ${dayNo(d)}: ${bits.length ? bits.join(', ') : 'nothing'}${dayState(S.me, d) === 'done' ? '. All done.' : '.'}${note ? ` “${note}”` : ''}`);
}
function editDay(d) {
  const gs = goalsOn(S.me, d), was = noteOf(S.me, d), fields = [];
  $('dayTitle').textContent = d === today() ? 'Today' : longDate(d);
  $('dayFields').replaceChildren(...gs.map(g => {
    const a = (logOf(g, d) || { a: {} }).a;
    if (!g.options.length) { const c = h('input', { type: 'checkbox' }); c.checked = !!a.done; fields.push([g, () => c.checked ? { done: 1 } : {}]); return h('label', { class: 'check' }, c, g.title); }
    const units = [...new Set([...g.options.map(o => o.unit), ...Object.keys(a)])], ins = units.map(u => [u, h('input', { type: 'number', inputmode: 'numeric', min: 0, max: 1000000, step: 1, value: a[u] || 0, onfocus: e => e.target.select() })]);
    fields.push([g, () => Object.fromEntries(ins.map(([u, i]) => [u, Math.max(0, Math.min(1000000, Math.round(Number(i.value) || 0)))]).filter(([, v]) => v > 0))]);
    return h('div', { class: 'fields' }, ins.map(([u, i]) => h('label', {}, capital(u), i)));
  }));
  $('dayNoteLabel').textContent = dayState(S.me, d) === 'miss' ? 'Excuse' : 'Caption'; $('dayNote').value = was;
  $('dayForm').onsubmit = async e => {
    e.preventDefault(); $('day').close();
    for (const [g, read] of fields) { const a = read(), cur = (logOf(g, d) || { a: {} }).a; if (JSON.stringify(a) !== JSON.stringify(cur)) { pending[g.id + '|' + d] = a; putLog(g.id, d, a); } }
    store.set('pending', pending); store.set('feed', S); render(true);
    const note = $('dayNote').value.trim();
    try { if (note !== was) await act('note', { p_key: key, p_day: d, p_note: note }); else await refresh(); if (!offline) say('Saved.'); }
    catch (x) { say(x.net ? 'Can’t reach the server, so the caption wasn’t saved.' : x.message); }
  };
  $('day').showModal();
}
function editGoal(g) {
  const err = $('goalErr'), list = $('goalOpts'); err.textContent = '';
  let count = true;
  const addRow = (unit = '', n = '') => {
    if (list.children.length >= 4) return;
    const r = h('div', { class: 'optrow' }, h('label', {}, 'How many', h('input', { type: 'number', inputmode: 'numeric', min: 1, max: 100000, step: 1, value: n })), h('label', {}, 'Of what', h('input', { maxlength: 24, value: unit, placeholder: 'push-ups', autocapitalize: 'off' })),
      btn('✕', () => { r.remove(); draw(); }, '', { 'aria-label': 'Remove this choice' }));
    list.append(r); draw();
  };
  const draw = () => {
    for (const b of $('goalKind').children) b.setAttribute('aria-pressed', String((b.dataset.v === 'n') === count));
    $('goalNums').hidden = !count; $('goalOr').hidden = list.children.length >= 4;
    [...list.children].forEach((r, i) => { r.lastChild.hidden = list.children.length < 2; r.classList.toggle('or', i > 0); });
  };
  const fill = (title, opts) => { $('goalTitle').value = title; list.replaceChildren(); count = opts.length > 0; (opts.length ? opts : [['', '']]).forEach(([u, n]) => addRow(u, n)); draw(); };
  $('goalHead').textContent = g ? 'Change this goal' : 'Add a goal';
  $('goalPresets').hidden = !!g; $('goalKind').hidden = !!g; $('goalStop').hidden = !g; $('goalHint').hidden = !g;
  $('goalPresets').replaceChildren(...(g ? [] : PRESETS.map(([t, o]) => btn(t, () => { fill(t === 'Something else' ? '' : t, o); if (t === 'Something else') $('goalTitle').focus(); }, 'chip'))));
  $('goalKind').replaceChildren(btn('Hit a number', () => { count = true; draw(); }, '', { 'data-v': 'n' }), btn('Just tick it off', () => { count = false; draw(); }, '', { 'data-v': 't' }));
  $('goalStart').value = g ? g.start : today(); $('goalStart').max = today();
  if (g) fill(g.title, g.options.map(o => [o.unit, o.target])); else fill('', [['', '']]);
  $('goalOr').onclick = () => addRow();
  $('goalStop').onclick = () => { if (confirm(`Stop “${g.title}”? Your history stays, and it won’t count from today.`)) act('goal_stop', { p_key: key, p_goal: g.id }).then(() => { $('goal').close(); say('Stopped.'); }).catch(x => { err.textContent = x.message; }); };
  $('goalForm').onsubmit = async e => {
    e.preventDefault(); err.textContent = '';
    const title = $('goalTitle').value.trim(), options = count ? [...list.children].map(r => { const [n, u] = r.querySelectorAll('input'); return { unit: u.value.trim().toLowerCase(), target: Number(n.value) }; }) : [];
    if (!title) { err.textContent = 'Give the goal a name.'; return; }
    if (!$('goalStart').value) { err.textContent = 'Pick a start date.'; return; }
    $('goalSave').disabled = true;
    try { await act('goal_save', { p_key: key, p_goal: g ? g.id : null, p_title: title, p_options: options, p_start: $('goalStart').value }); $('goal').close(); say(g ? 'Goal changed.' : 'Goal added.'); }
    catch (x) { err.textContent = x.message; }
    $('goalSave').disabled = false;
  };
  $('goal').showModal();
}
function sendLink(name, k) {
  const url = base() + '#me=' + k;
  $('personStep1').hidden = true; $('personStep2').hidden = false;
  $('personDone').textContent = `Send ${name} this link`;
  $('personWarn').textContent = `It signs them in as ${name}, so only send it to them.`;
  $('personSend').onclick = () => share(`Here’s your sign-in link for our daily habits, ${name}. Keep it to yourself. Open it and pick your goals:`, url);
  if (!$('person').open) $('person').showModal();
}
$('personForm').addEventListener('submit', async e => {
  e.preventDefault(); const name = $('personName').value.trim(); if (!name) { $('personErr').textContent = 'Type their name.'; return; }
  try { const k = await act('person_add', { p_key: key, p_name: name }); sendLink(name, k); } catch (x) { $('personErr').textContent = x.message; }
});
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
function backup() {
  const mine = S.goals.filter(g => g.p === S.me), data = { name: me().name, goals: mine, logs: S.logs.filter(l => mine.some(g => g.id === l.g)), notes: S.notes.filter(n => n.p === S.me) };
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: 'daily-habits-2027-backup.json' });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- start ----------
readHash();
render();
refresh();
addEventListener('hashchange', () => { readHash(); render(); refresh(); });
addEventListener('online', refresh);
let drawnDay = today();
function tick() {
  if (document.visibilityState !== 'visible') return;
  if (today() !== drawnDay) { drawnDay = today(); month = null; for (const k in lastTally) delete lastTally[k]; render(); }
  refresh();
}
document.addEventListener('visibilitychange', tick);
setInterval(tick, 60000);
let wide = innerWidth >= 700;
addEventListener('resize', () => { if (wide !== innerWidth >= 700) { wide = !wide; renderHero(); } });
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
