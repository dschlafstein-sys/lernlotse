/* Lernlotse – App-Oberfläche. Spricht nur mit dem eigenen Server (/api). */
(() => {
'use strict';
const $ = s => document.querySelector(s);
/* ---------- Sprache: Inhalte (esc) werden markiert und nie übersetzt, alles andere über das Wörterbuch */
const M0 = '\uE000', M1 = '\uE001';
const esc = v => M0 + String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])).replace(/[\uE000\uE001]/g, '') + M1;
const LANGS = {de:'Deutsch', es:'Español'};
let LANG = 'de'; try { LANG = localStorage.getItem('lk-lang') || 'de'; } catch (e) {}
if (!LANGS[LANG]) LANG = 'de';
const L = (de, es) => LANG === 'es' ? es : de;
const LOC = () => LANG === 'es' ? 'es-ES' : 'de-DE';
let DICT_RE = null;
function dictRe() {
  if (DICT_RE) return DICT_RE;
  const keys = Object.keys(window.LL_ES || {}).sort((a, b) => b.length - a.length).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  DICT_RE = keys.length ? new RegExp('(?<![\\p{L}\\p{N}])(?:' + keys.join('|') + ')(?![\\p{L}])', 'gu') : null;
  return DICT_RE;
}
function tr(s) {
  s = String(s ?? '');
  if (LANG === 'de' || !window.LL_ES || !dictRe()) return s.replace(/[\uE000\uE001]/g, '');
  return s.split(/(\uE000[\s\S]*?\uE001)/).map(part => part.charCodeAt(0) === 0xE000 ? part.slice(1, -1) : part.replace(dictRe(), m => window.LL_ES[m] ?? m)).join('').replace(/[\uE000\uE001]/g, '');
}
function setLang(l) { LANG = l; try { localStorage.setItem('lk-lang', l); if (S.me) localStorage.setItem('lk-lang-' + S.me.id, l); } catch (e) {} applyStatic(); render(); trAll(); }
async function trAll() { const c = cur(); if (c) await ensureTr(c); for (const t of S.topics) if (t !== c) await ensureTr(t); }
function applyStatic() { document.documentElement.lang = LANG; const p = document.querySelector('header.top p'); if (p) { p.dataset.de = p.dataset.de || p.textContent; p.textContent = tr(p.dataset.de); } }
const DAY = 864e5, MAXTXT = 400000;
const S = {me:null, users:[], topics:[], cur:null, view:'home', tab:'lernen', busy:'', rev:{id:null,shown:false}, early:false,
  qz:null, chats:{}, tbusy:false, cflt:'all', edit:null, delArm:null, uDel:null, hl:null, podLine:-1, podPlaying:false,
  el:null, pq:'', offline:false, installEvt:null, rate:1, scan:[], book:null, freeText:'', imports:[]};
const app = $('#app');
const today0 = () => { const d = new Date(); d.setHours(0,0,0,0); return d.getTime(); };
const parseDate = s => { if (!s) return null; const p = String(s).split('-').map(Number); return new Date(p[0], p[1]-1, p[2]).getTime(); };
const daysLeft = t => t.exam ? Math.round((parseDate(t.exam) - today0()) / DAY) : null;
const rid = () => Math.random().toString(36).slice(2, 10);
const cur = () => S.topics.find(t => t.id === S.cur);
const shuffle = a => { a = a.slice(); for (let i = a.length-1; i > 0; i--) { const j = Math.floor(Math.random()*(i+1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* ---------- Server */
class ApiError extends Error { constructor(m, s) { super(m); this.status = s; } }
async function api(path, opts = {}) {
  const o = {credentials:'same-origin', ...opts, headers:{...(opts.headers||{})}};
  if (o.json !== undefined) { o.body = JSON.stringify(o.json); o.headers['Content-Type'] = 'application/json'; delete o.json; }
  let r;
  try { r = await fetch(path, o); } catch (e) { throw new ApiError('Keine Verbindung zum Server.', 0); }
  if (r.status === 401 && path !== '/api/login') { S.me = null; S.view = 'login'; render(); throw new ApiError('Bitte neu anmelden.', 401); }
  if (!r.ok) { let m = 'Fehler ' + r.status; try { const j = await r.json(); m = typeof j.detail === 'string' ? j.detail : m; } catch (e) {} throw new ApiError(m, r.status); }
  return o.raw ? r : r.json();
}

/* ---------- FSRS-4.5 mit Standardgewichten */
const W = [0.4872,1.4003,3.7145,13.8206,5.1618,1.2298,0.8975,0.031,1.6474,0.1367,1.0461,2.1072,0.0793,0.3246,1.587,0.2272,2.8755], F = 19/81, DEC = -0.5;
const clampD = d => Math.min(10, Math.max(1, d));
function sched(c, g, now, t) {
  let s, d;
  if (!c.reps) { s = W[g-1]; d = clampD(W[4] - (g-3)*W[5]); }
  else {
    const el = Math.max(0, (now - c.last) / DAY), r = Math.pow(1 + F*el/c.s, DEC);
    d = clampD(W[7]*W[4] + (1-W[7])*(c.d - W[6]*(g-3)));
    s = g === 1 ? Math.min(c.s, W[11]*Math.pow(c.d,-W[12])*(Math.pow(c.s+1,W[13])-1)*Math.exp(W[14]*(1-r)))
      : c.s*(Math.exp(W[8])*(11-c.d)*Math.pow(c.s,-W[9])*(Math.exp(W[10]*(1-r))-1)*(g===2?W[15]:1)*(g===4?W[16]:1)+1);
  }
  let due = g === 1 ? now + 10*6e4 : now + Math.max(1, Math.round(s))*DAY;
  const ex = parseDate(t.exam);
  if (ex && g > 1 && now < ex - DAY && due > ex - DAY) due = ex - DAY;
  return {s, d, due, last:now, reps:(c.reps||0)+1, lapses:(c.lapses||0)+(g===1&&c.reps?1:0), seen:c.seen||now};
}
function ivl(t, c, g) { const now = Date.now(), ms = sched(c,g,now,t).due - now, m = Math.round(ms/6e4), d = Math.round(ms/DAY);
  return m < 60 ? m + ' Min' : ms < DAY ? '< 1 Tag' : d < 45 ? d + (d === 1 ? ' Tag' : ' Tage') : Math.round(d/30) + ' Mon'; } /* Einheiten übersetzt tr() */
function newPerDay(t) { const n = t.cards.filter(c => !c.reps).length, dl = daysLeft(t); if (dl == null || dl <= 0) return Math.min(n, 20); return Math.min(n, Math.ceil(n / Math.max(1, dl-1))); }
function queue(t) { const now = Date.now(), cut = now + (S.early ? 20*6e4 : 0), t0 = today0();
  const due = t.cards.filter(c => c.reps && c.due <= cut).sort((a,b) => a.due - b.due);
  const intro = t.cards.filter(c => c.seen && c.seen >= t0).length;
  const fresh = t.cards.filter(c => !c.reps).slice(0, Math.max(0, newPerDay(t) - intro));
  return {due, fresh, list: due.concat(fresh)}; }

/* ---------- Speichern: Server, mit Zwischenspeicher für unterwegs */
const cacheKey = () => 'lk-cache-' + (S.me ? S.me.id : 0);
function cacheAll() { try { localStorage.setItem(cacheKey(), JSON.stringify(S.topics)); } catch (e) {} }
function cacheGet() { try { return JSON.parse(localStorage.getItem(cacheKey()) || '[]'); } catch (e) { return []; } }
const WQ = {};
function clean(t) { const b = {...t}; delete b._dirty; return b; }
function save(t) {
  t.updated = Date.now(); t._dirty = true; cacheAll();
  const st = WQ[t.id] || (WQ[t.id] = {busy:false, dirty:false, p:Promise.resolve()});
  if (st.busy) { st.dirty = true; return st.p; }
  st.busy = true;
  st.p = (async () => {
    do { st.dirty = false;
      try { await api('/api/topics/' + t.id, {method:'PUT', json:clean(t)}); if (!st.dirty) t._dirty = false; S.offline = false; }
      catch (e) { if (e.status === 0) { S.offline = true; } else flash('Speichern fehlgeschlagen: ' + e.message); break; }
    } while (st.dirty);
    st.busy = false; cacheAll();
  })();
  return st.p;
}
function syncDirty() { S.topics.filter(t => t._dirty).forEach(t => save(t)); }
window.addEventListener('online', syncDirty);
async function loadTopics() {
  const local = cacheGet();
  try {
    const remote = await api('/api/topics');
    const byId = Object.fromEntries(remote.map(t => [t.id, t]));
    // Unterwegs geänderte, noch nicht hochgeladene Themen behalten
    for (const l of local) if (l._dirty && (!byId[l.id] || (l.updated||0) > (byId[l.id].updated||0))) byId[l.id] = l;
    S.topics = Object.values(byId); S.offline = false;
  } catch (e) { if (e.status === 401) return; S.topics = local; S.offline = true; flash('Offline – du lernst mit dem zuletzt geladenen Stand.'); }
  S.topics.forEach(t => { t.cards = t.cards || []; t.quiz = t.quiz || []; t.chunks = t.chunks || []; });
  S.topics.sort((a,b) => (b.updated||0) - (a.updated||0));
  cacheAll(); syncDirty();
}

/* ---------- Material */
function chunk(text, start = 0) { const paras = text.replace(/\r/g,'').split(/\n\s*\n/).map(p => p.replace(/[ \t]+/g,' ').trim()).filter(Boolean), out = []; let c = '';
  for (const p of paras) { if (p.length > 1800) { if (c) { out.push(c); c = ''; } for (let i = 0; i < p.length; i += 1400) out.push(p.slice(i, i+1400)); continue; }
    if (c && c.length + p.length > 1300) { out.push(c); c = p; } else c = c ? c + '\n\n' + p : p; }
  if (c) out.push(c); return out.map((t,i) => ({id:'S'+(start+i+1), t})); }

/* ---------- KI-Aufträge */
async function genCards(t) {
  try {
    while ((t.gen||0) < t.chunks.length) {
      const st = t.gen||0, part = t.chunks.slice(st, st+4);
      S.busy = 'Karten aus ' + part[0].id + '–' + part[part.length-1].id + ' von ' + t.chunks.length + ' Abschnitten …'; render();
      const r = await api('/api/ai/cards', {method:'POST', json:{topic_id:t.id, lang:LANG, start:st, count:4}});
      t.cards.push(...r.cards); t.gen = r.next; await save(t);
    }
    flash(t.cards.length + ' Karten bereit.'); ensureTr(t);
  } catch (e) { flash(e.message + ' Bisher erstellte Karten sind gespeichert.'); }
  S.busy = ''; render();
}
async function aiTask(t, label, fn) { S.busy = label; render(); try { await fn(); } catch (e) { flash(e.message); } S.busy = ''; render(); ensureTr(t); }
const genQuiz = t => aiTask(t, 'Quizfragen werden erstellt …', async () => { const r = await api('/api/ai/quiz', {method:'POST', json:{topic_id:t.id, lang:LANG}}); t.quiz.push(...r.quiz); await save(t); flash(r.quiz.length + ' neue Quizfragen.'); });
const genPod = t => aiTask(t, 'Podcast-Skript wird geschrieben …', async () => { podStop(); const r = await api('/api/ai/podcast', {method:'POST', json:{topic_id:t.id, lang:LANG}}); t.pod = r.pod; await save(t); });
const genSheet = t => aiTask(t, 'Spickzettel wird erstellt …', async () => { const r = await api('/api/ai/sheet', {method:'POST', json:{topic_id:t.id, lang:LANG}}); t.sheet = r.sheet; await save(t); });
/* ---------- Inhalte in der aktiven Sprache: Übersetzung wird im Thema gespeichert (t.i18n), Lernstand bleibt */
const ov = t => (LANG !== tlang(t) && t.i18n && t.i18n[LANG]) || null;
const dispLang = t => ov(t) ? LANG : tlang(t);
const nm = t => { const o = ov(t); return o && o.name && o.nameSrc === t.name ? o.name : t.name; };
const cx = (t, c) => { const o = ov(t), r = o && o.c && o.c[c.id]; return r && r.s === c.q + '\n' + c.a ? {q:r.q || c.q, a:r.a || c.a, quote:r.quote || c.quote} : c; };
const qx = (t, q) => { const o = ov(t), r = o && o.z && o.z[q.id]; return r && r.s === q.q ? {...q, q:r.q || q.q, explain:r.e || q.explain, options:q.options.map((x, i) => (r.o && r.o[i]) || x)} : q; };
const sx = t => { const o = ov(t); return o && o.sheet && o.sheetSrc === JSON.stringify(t.sheet) ? o.sheet : t.sheet; };
const px = t => { const o = ov(t); return o && o.pod && o.podSrc === JSON.stringify(t.pod) ? o.pod : t.pod; };
const chx = (t, c) => { const o = ov(t), r = o && o.ch && o.ch[c.id]; return r && r.s === c.t.length + ':' + c.t.slice(0, 60) ? r.t : c.t; };
let TRBUSY = false;
async function ensureTr(t) {
  const L2 = LANG; if (TRBUSY || !t || L2 === tlang(t) || !S.me || !S.me.ai || S.offline) return;
  t.i18n = t.i18n || {}; const o = t.i18n[L2] = t.i18n[L2] || {}; o.c = o.c || {}; o.z = o.z || {}; o.ch = o.ch || {};
  const jobs = [], need = (txt, set) => { if (txt != null && String(txt).trim()) jobs.push([String(txt), set]); };
  if (o.nameSrc !== t.name) { const src = t.name; need(src, v => { o.name = v; o.nameSrc = src; }); }
  for (const c of t.cards) { const k = c.q + '\n' + c.a; if (o.c[c.id] && o.c[c.id].s === k) continue; const r = {s:k}; need(c.q, v => r.q = v); need(c.a, v => r.a = v); need(c.quote, v => r.quote = v); jobs.push(['', () => { o.c[c.id] = r; }]); }
  for (const q of t.quiz) { if (o.z[q.id] && o.z[q.id].s === q.q) continue; const r = {s:q.q, o:[]}; need(q.q, v => r.q = v); need(q.explain, v => r.e = v); (q.options || []).forEach((x, i) => need(x, v => r.o[i] = v)); jobs.push(['', () => { o.z[q.id] = r; }]); }
  if (t.sheet && o.sheetSrc !== JSON.stringify(t.sheet)) { const src = JSON.stringify(t.sheet), sh = JSON.parse(src);
    sh.forEach(g => { need(g.title, v => g.title = v); (g.items || []).forEach(i => { need(i.term, v => i.term = v); need(i.fact, v => i.fact = v); need(i.note, v => i.note = v); }); });
    jobs.push(['', () => { o.sheet = sh; o.sheetSrc = src; }]); }
  if (t.pod && o.podSrc !== JSON.stringify(t.pod)) { const src = JSON.stringify(t.pod), pd = JSON.parse(src); pd.forEach(l => need(l.text, v => l.text = v)); jobs.push(['', () => { o.pod = pd; o.podSrc = src; }]); }
  for (const c of t.chunks) { const k = c.t.length + ':' + c.t.slice(0, 60); if (o.ch[c.id] && o.ch[c.id].s === k) continue; need(c.t, v => { o.ch[c.id] = {s:k, t:v}; }); }
  const work = jobs.filter(j => j[0]); if (!work.length) { jobs.forEach(j => j[1]()); return; }
  TRBUSY = true; const total = work.length; let done = 0;
  try {
    let i = 0;
    while (i < jobs.length) {
      const batch = []; let chars = 0;
      while (i < jobs.length && batch.length < 50 && (chars < 7000 || !batch.length)) { const j = jobs[i++]; if (j[0]) { batch.push(j); chars += j[0].length; } else if (!batch.length) j[1](); else { batch.push(j); } }
      const texts = batch.filter(j => j[0]);
      if (texts.length) { S.busy = 'Inhalt wird übersetzt …' + ' ' + Math.round(done / total * 100) + ' %'; renderBusy(); if (!$('#busy')) render();
        const r = await api('/api/ai/translate', {method:'POST', json:{texts:texts.map(j => j[0]), lang:L2}}); r.texts.forEach((x, k) => texts[k][1](x)); done += texts.length; }
      batch.filter(j => !j[0]).forEach(j => j[1]());
    }
    await save(t);
  } catch (e) { flash(e.message); }
  TRBUSY = false; S.busy = ''; if (LANG === L2) render();
}
async function tutorSend(t, text) {
  const ch = S.chats[t.id] || (S.chats[t.id] = []);
  if (text) ch.push({role:'user', content:text});
  S.tbusy = true; render();
  let live = $('#live'), acc = '';
  try {
    await save(t);
    const r = await api('/api/ai/tutor', {method:'POST', json:{topic_id:t.id, lang:LANG, messages:ch}, raw:true});
    const rd = r.body.getReader(), dec = new TextDecoder();
    for (;;) { const {done, value} = await rd.read(); if (done) break; acc += dec.decode(value, {stream:true}); live = $('#live'); if (live) { live.textContent = acc; live.scrollIntoView({block:'nearest'}); } }
    ch.push({role:'assistant', content:acc.trim() || '…'});
  } catch (e) { if (text) ch.pop(); if (!ch.length) delete S.chats[t.id]; flash(e.message); }
  S.tbusy = false; render(); const box = $('#tin'); if (box) box.focus();
}

/* ---------- Vorlesen mit der Stimme des Handys */
const synth = window.speechSynthesis;
const tlang = t => (t && t.lang) || 'de';
const SPK = {de:'de-DE', es:'es-ES'};
function voices(lang = 'de') { const v = synth ? synth.getVoices().filter(x => x.lang && x.lang.toLowerCase().startsWith(lang)) : [];
  const fem = /anna|helena|petra|marlene|vicki|katja|hedda|sabine|monica|mónica|paulina|lucia|lucía|elvira|laura|conchita|female|frau|mujer|google deutsch|google español/i;
  const a = v.find(x => fem.test(x.name)) || v[0] || null, b = v.find(x => x !== a && !fem.test(x.name)) || v.find(x => x !== a) || a;
  return {Lena:a, Max:b, same:a === b}; }
function podStop() { if (synth) synth.cancel(); S.podPlaying = false; S.podLine = -1; document.querySelectorAll('.pl.on').forEach(x => x.classList.remove('on')); const b = $('#pbtn'); if (b) b.textContent = tr('Abspielen'); }
function podPlay(t) {
  if (!synth) return;
  if (S.podPlaying) { podStop(); return; }
  synth.cancel(); const vv = voices(dispLang(t)); S.podPlaying = true; const b = $('#pbtn'); if (b) b.textContent = tr('Stopp');
  const pod = px(t);
  pod.forEach((l, i) => {
    const u = new SpeechSynthesisUtterance(l.text); u.lang = SPK[dispLang(t)] || 'de-DE'; u.rate = S.rate;
    const v = vv[l.who]; if (v) u.voice = v; if (vv.same) u.pitch = l.who === 'Lena' ? 1.15 : 0.85;
    u.onstart = () => { S.podLine = i; document.querySelectorAll('.pl.on').forEach(x => x.classList.remove('on')); const el = document.getElementById('pl'+i); if (el) { el.classList.add('on'); el.scrollIntoView({block:'nearest'}); } };
    if (i === pod.length - 1) u.onend = () => podStop();
    synth.speak(u);
  });
}
function speak(text, lang = 'de') { if (!synth) return; synth.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = SPK[lang] || 'de-DE'; u.rate = S.rate; const v = voices(lang).Lena; if (v) u.voice = v; synth.speak(u); }
if (synth) synth.onvoiceschanged = () => {};

/* ---------- Periodensystem */
let PSE = null, PSE_ES = null;
const CAT = {nm:'Nichtmetall', ng:'Edelgas', hal:'Halogen', am:'Alkalimetall', aem:'Erdalkalimetall', tm:'Übergangsmetall', pm:'Metall (Hauptgruppe)', met:'Halbmetall', lan:'Lanthanoid', act:'Actinoid'};
async function loadPse() { if (!PSE) { try { PSE = await (await fetch('/static/pse.json')).json(); } catch (e) { PSE = []; } }
  if (LANG === 'es' && !PSE_ES) { try { PSE_ES = await (await fetch('/static/pse-es.json?v=1')).json(); } catch (e) { PSE_ES = []; } } return PSE; }
const elName = e => LANG === 'es' && PSE_ES && PSE_ES[e[0] - 1] ? PSE_ES[e[0] - 1] : e[2];

/* ---------- Ansicht */
let tt = 0; function flash(m) { const el = $('#toast'); el.textContent = tr(m); el.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('on'), 6500); }
const busyBar = () => `<div id="busy" class="${S.busy ? 'on' : ''}"><i></i><span>${esc(tr(S.busy))}</span></div>`;
function renderBusy() { const b = $('#busy'); if (!b) return; b.className = S.busy ? 'on' : ''; b.querySelector('span').textContent = tr(S.busy); }
const examTxt = t => { const dl = daysLeft(t); return tr(dl == null ? 'Kein Prüfungstermin' : dl < 0 ? 'Prüfung vorbei' : dl === 0 ? 'Prüfung heute' : 'Prüfung in ' + dl + (dl === 1 ? ' Tag' : ' Tagen')); };
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const langBtn = () => `<button data-a="lang" title="Sprache / Idioma" aria-label="Sprache / Idioma">${LANG === 'de' ? 'ES' : 'DE'}</button>`;
function whoBar() { const w = $('#who'); if (!S.me) { w.innerHTML = tr(langBtn()); return; }
  w.innerHTML = tr(`<span>${esc(S.me.name)}${S.offline ? ' · offline' : ''}</span>${langBtn()}<button data-a="konto">Konto</button>`); }
function loginView() {
  return `<form id="loginf" class="form login"><h2>Anmelden</h2>
<label>Name<input type="text" name="name" autocomplete="username" autocapitalize="none" required></label>
<label>Passwort<input type="password" name="password" autocomplete="current-password" required></label>
<button class="btn pri">Anmelden</button><p class="mut small" style="margin:0">Konten legt der Verwalter unter „Konto → Familie“ an.</p></form>`;
}
function bookCard(b, inTopic) {
  if (!b) return '';
  return `<div class="book">${b.cover ? `<img src="${esc(b.cover)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}<div><b>${esc(b.title)}</b>
<p class="mut small" style="margin:2px 0 0">${esc([(b.authors || []).join(', '), b.publisher, b.year].filter(Boolean).join(' · '))}<br>ISBN ${esc(b.isbn)}${b.pages ? ' · ' + esc(b.pages) + ' Seiten' : ''}</p>
${b.free ? `<p class="small" style="margin:8px 0 0;color:var(--ok);font-weight:600">Frei verfügbarer Volltext gefunden (${esc(b.free.source)}).</p>${inTopic ? '' : '<button type="button" class="btn pri" data-a="freetext" style="margin-top:6px">Volltext als Material übernehmen</button>'}` : ''}
<details class="small" style="margin-top:8px"${inTopic ? '' : ' open'}><summary>Digitale Ausgabe legal beziehen</summary><ul class="blinks">${(b.links || []).map(l => /^https:\/\//.test(l.url) ? `<li><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a></li>` : '').join('')}</ul>
<p class="mut" style="margin:4px 0 0">Bei vielen Schulbüchern liegt ein Freischaltcode im gedruckten Buch, oder die Schule stellt die Lizenz. Gekaufte Seiten kannst du auch einfach unten fotografieren.</p></details></div></div>`;
}
function scanPanel() {
  return `<div class="scan"><div class="scanhead"><b>Buchseiten scannen</b><span class="btn filebtn pri">+ Seite fotografieren<input type="file" id="scancam" accept="image/*" capture="environment" multiple></span></div>
<div id="scanbox">${scanList()}</div></div>`;
}
function scanList() {
  if (!S.scan.length) return '<p class="mut small" style="margin:6px 0 0">Seite für Seite abfotografieren – gerade von oben, gut beleuchtet. Die KI liest den Text ab, auch Seitenzahlen und Aufgabennummern.</p>';
  return `<div class="thumbs">${S.scan.map((p, i) => `<div class="thumb"><img src="${p.url}" alt="Seite ${i+1}"><span>${i+1}</span><button type="button" data-a="scandel" data-i="${i}" aria-label="Seite ${i+1} entfernen">×</button></div>`).join('')}</div><p class="small" style="margin:6px 0 0">${S.scan.length} ${S.scan.length === 1 ? 'Seite' : 'Seiten'} bereit</p>`;
}
function refreshScan() { const b = $('#scanbox'); if (b) b.innerHTML = tr(scanList()); }
function clearScan() { S.scan.forEach(p => URL.revokeObjectURL(p.url)); S.scan = []; }
async function shrinkImg(file) {
  try { const bm = await createImageBitmap(file), k = Math.min(1, 2000 / Math.max(bm.width, bm.height)), c = document.createElement('canvas');
    c.width = Math.round(bm.width * k); c.height = Math.round(bm.height * k); c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .85)); return b || file; } catch (e) { return file; }
}
/* Material vom Server lesen lassen: Dateien und gescannte Seiten in kleinen Paketen */
async function readMaterial(files, pages, prog) {
  let txt = '';
  if (files.length) { prog('Dateien werden hochgeladen und gelesen …'); const fd = new FormData(); files.forEach(x => fd.append('files', x));
    const r = await api('/api/extract', {method:'POST', body:fd}); txt += r.text + '\n\n'; (r.notes || []).forEach(flash); }
  for (let i = 0; i < pages.length; i += 4) {
    const part = pages.slice(i, i + 4); prog('Buchseite ' + (i + 1) + (part.length > 1 ? '–' + (i + part.length) : '') + ' von ' + pages.length + ' wird gelesen …');
    const fd = new FormData(); part.forEach((p, k) => fd.append('files', p.blob, 'seite-' + (i + k + 1) + '.jpg'));
    const r = await api('/api/extract', {method:'POST', body:fd}); txt += r.text + '\n\n';
  }
  return txt.trim();
}
async function lookupIsbn(raw) {
  const v = String(raw || '').trim(); if (!v) { flash('Bitte eine ISBN eingeben.'); return; }
  const box = $('#bookbox'); if (box) box.innerHTML = tr('<p class="mut small">Buch wird gesucht …</p>');
  try { S.book = await api('/api/isbn/' + encodeURIComponent(v.replace(/\s/g, '')));
    const n = $('#newf [name=name]'); if (n && !n.value.trim()) n.value = S.book.title.slice(0, 80);
    const i = $('#isbn'); if (i) i.value = S.book.isbn;
  } catch (e) { S.book = null; flash(e.message); }
  if ($('#bookbox')) $('#bookbox').innerHTML = tr(bookCard(S.book, false));
}
function importsView() {
  const have = new Set(S.topics.map(t => t.importId).filter(Boolean)), list = S.imports.filter(x => !have.has(x.id));
  if (!list.length) return '';
  return `<section class="sec"><h2>Fertige Themen zum Übernehmen</h2><div class="grid">${list.map(x => `<div class="tcard" style="cursor:default"><span class="tname">${esc(x.name)}</span><span class="tmeta">${esc(x.desc || '')}</span><span class="tmeta">${(x.cards || []).length} Karten · ${(x.quiz || []).length} Quizfragen${x.sheet ? ' · Spickzettel' : ''}${x.pod ? ' · Podcast' : ''}</span><button class="btn pri" data-a="imp" data-id="${esc(x.id)}" style="margin-top:8px">In meine Themen übernehmen</button></div>`).join('')}</div></section>`;
}
function homeView() {
  const ts = S.topics;
  const install = standalone() ? '' : S.installEvt ? `<div class="hint">Lernlotse als App installieren? <button class="btn pri" data-a="install" style="margin-left:8px">Installieren</button></div>`
    : isIOS() ? `<div class="hint"><b>Als App aufs iPhone:</b> In Safari unten auf „Teilen“ tippen, dann „Zum Home-Bildschirm“.</div>`
    : `<div class="hint"><b>Als App aufs Handy:</b> Im Browser-Menü (⋮) „App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.</div>`;
  return busyBar() + `<section class="sec"><h2>Deine Themen</h2>${ts.length ? `<div class="grid">${ts.map(t => { const q = queue(t); return `<button class="tcard" data-a="open" data-id="${esc(t.id)}"><span class="tname">${esc(nm(t))}</span><span class="tmeta">${t.cards.length} Karten · ${q.list.length} heute dran</span><span class="tex">${esc(examTxt(t))}</span></button>`; }).join('')}</div>`
  : '<p class="mut">Noch keine Themen. Lege unten dein erstes an – ein Skript als PDF, ein Foto deiner Notizen oder kopierter Text reicht.</p>'}
<div class="tools"><button class="btn" data-a="pse">Periodensystem</button><button class="btn" data-a="mt">1×1-Tabelle bis 20</button><button class="btn" data-a="fs">Formelsammlung</button><span class="btn filebtn">Thema aus Datei übernehmen<input type="file" id="topicfile" accept=".json,application/json"></span></div></section>
${importsView()}<section class="sec"><h2>Neues Thema</h2><form id="newf" class="form">
<label>Schulbuch <span class="mut small" style="font-weight:400">optional – ISBN eintippen oder Strichcode auf der Rückseite fotografieren</span>
<div class="inrow isbnrow"><input type="text" id="isbn" inputmode="numeric" placeholder="978-3-…" autocomplete="off" style="flex:1"><button type="button" class="btn" data-a="isbn">Suchen</button><span class="btn filebtn">Strichcode<input type="file" id="isbncam" accept="image/*" capture="environment"></span></div></label>
<div id="bookbox">${bookCard(S.book, false)}</div>
<div class="row2"><label>Name des Themas<input type="text" name="name" placeholder="z. B. Bio – Zellatmung" required maxlength="80"></label><label>Prüfungstermin<input type="date" name="exam"></label></div>
${scanPanel()}
<label>Material hochladen <span class="mut small" style="font-weight:400">PDF, Foto, Word (.docx) oder Textdatei, mehrere möglich</span><input type="file" name="files" multiple accept=".pdf,.txt,.md,.docx,image/*"></label>
<label>oder Text einfügen<textarea name="paste" placeholder="Skript, Mitschrift oder Buchauszug hier einfügen …"></textarea></label>
<button class="btn pri" ${S.busy || !S.me.ai ? 'disabled' : ''}>Thema anlegen und Karten erstellen</button>
${S.me.ai ? '' : '<p class="small" style="margin:0;color:var(--bad)">Auf dem Server ist noch kein Claude-API-Schlüssel eingetragen.</p>'}
</form>${install}</section>
<p class="note mut">Jede Karte zeigt ihr Zitat aus dem Material; ein grüner Haken heißt, das Zitat steht dort wörtlich. Jedes Familienmitglied sieht nur seine eigenen Themen.</p>`;
}
const TABS = [['lernen','Lernen'],['quiz','Quiz'],['tutor','Tutor'],['podcast','Podcast'],['sheet','Spickzettel'],['plan','Lernplan'],['karten','Karten'],['quelle','Quelle / Seiten +']];
function topicView(t) {
  const q = queue(t), learned = t.cards.filter(c => c.reps).length, ok = t.cards.filter(c => c.ok).length, withQ = t.cards.filter(c => c.quote).length;
  const body = {lernen:lernView, quiz:quizView, tutor:tutorView, podcast:podView, sheet:sheetView, plan:planView, karten:kartenView, quelle:quelleView}[S.tab](t);
  return `<div class="thead"><button class="back" data-a="home">← Alle Themen</button><h2>${esc(nm(t))}</h2>${t.from ? `<p class="from mut">Geteilt von ${esc(t.from)}</p>` : ''}${t.book ? `<p class="from mut">Buch: ${esc(t.book.title)} · ISBN ${esc(t.book.isbn)}</p>` : ''}
<div class="stats"><span><b>${q.list.length}</b> heute dran</span><span><b>${learned}</b>/${t.cards.length} gelernt</span>${withQ ? `<span><b>${Math.round(ok/withQ*100)} %</b> Belege geprüft</span>` : ''}<span>${esc(examTxt(t))}</span><button class="btn addpg" data-a="addpg">＋ Seiten hinzufügen</button></div>
<nav class="tabs">${TABS.map(([k,l]) => `<button data-a="tab" data-k="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</nav></div>${busyBar()}<div class="pane">${body}</div>`;
}
const quoteBox = (src, quote, ok) => `<blockquote class="quote ${ok ? '' : 'warn'}"><span>${ok ? '✓ Beleg steht wörtlich im Material' : 'Zitat nicht wörtlich gefunden – bitte im Material prüfen'}${src ? ` · <button class="lnk" data-a="src" data-s="${esc(src)}">${esc(src)} öffnen</button>` : ''}</span>„${esc(quote)}“</blockquote>`;
const genMore = t => (t.gen||0) < t.chunks.length ? `<button class="btn pri" data-a="gen" ${S.busy ? 'disabled' : ''}>Karten aus den übrigen ${t.chunks.length - (t.gen||0)} Abschnitten erstellen</button>` : '';
function lernView(t) {
  if (!t.cards.length) return S.busy ? '<p class="mut">Die ersten Karten kommen gleich …</p>' : `<div class="done"><h3>Noch keine Karten.</h3>${genMore(t)}</div>`;
  const q = queue(t); let c = t.cards.find(x => x.id === S.rev.id);
  if (!c || !q.list.includes(c)) { c = q.list[0]; S.rev = {id: c ? c.id : null, shown:false}; }
  if (!c) { const soon = t.cards.filter(x => x.reps && x.due <= Date.now() + 20*6e4).length, nxt = t.cards.filter(x => x.reps).sort((a,b) => a.due - b.due)[0];
    return `<div class="done"><h3>Für heute geschafft.</h3><p class="mut">${nxt ? 'Nächste Wiederholung: ' + esc(new Date(nxt.due).toLocaleString(LOC(), {weekday:'long', hour:'2-digit', minute:'2-digit'})) + '.' : ''} Neue Karten verteilt der Lernplan auf die Tage bis zur Prüfung.</p>${soon ? `<button class="btn" data-a="early">${soon} Karten aus dieser Runde jetzt wiederholen</button>` : ''} ${genMore(t)}</div>`; }
  const d = cx(t, c);
  return `<p class="lcount mut small">${q.due.length} Wiederholungen · ${q.fresh.length} neue Karten</p>
<article class="icard"><div class="ihead"><span>${c.reps ? 'Wiederholung' : 'Neue Karte'}${c.src ? ' · ' + esc(c.src) : ''}</span>${synth ? `<button data-a="say">Vorlesen</button>` : ''}</div><h3 class="iq">${esc(d.q)}</h3>
<p class="said" id="said" ${S.rev.said || V.on === 'card' ? '' : 'hidden'}>${S.rev.said ? esc(S.rev.said) : 'Sprich jetzt deine Antwort …'}</p>
${S.rev.shown ? `${S.rev.said ? '<p class="small mut" style="margin:10px 0 0">Richtige Antwort:</p>' : ''}<div class="ia">${esc(d.a)}</div>${c.quote ? quoteBox(c.src, d.quote, c.ok) : ''}` : ''}</article>
${S.rev.shown ? `<div class="grades">${['Nochmal','Schwer','Gut','Leicht'].map((l,i) => `<button class="btn g${i+1}" data-a="grade" data-g="${i+1}"><b>${l}</b><span>${ivl(t,c,i+1)}</span></button>`).join('')}</div>` : `<div class="showrow">${micBtn('card')}<button class="btn pri big" data-a="show">Antwort zeigen</button></div>`}`;
}
function quizView(t) {
  const z = S.qz && S.qz.tid === t.id ? S.qz : null;
  if (!z) return `<p>${t.quiz.length} Fragen im Pool. Ein Durchgang zieht bis zu 10 davon zufällig.</p><div class="acts"><button class="btn pri" data-a="qstart" ${t.quiz.length ? '' : 'disabled'}>Quiz starten</button><button class="btn" data-a="qgen" ${S.busy ? 'disabled' : ''}>8 neue Fragen erzeugen</button></div>`;
  if (z.i >= z.items.length) return `<div class="done"><h3>${z.score} von ${z.items.length} richtig</h3><p class="mut">${z.score/z.items.length >= .8 ? 'Sitzt gut.' : 'Schau dir bei den falschen Fragen die Belege an.'}</p><div class="acts" style="justify-content:center"><button class="btn pri" data-a="qstart">Neuer Durchgang</button><button class="btn" data-a="qend">Fertig</button></div></div>`;
  const q0 = t.quiz.find(x => x.id === z.items[z.i]); if (!q0) { z.i++; return quizView(t); } const q = qx(t, q0);
  return `<p class="mut small">Frage ${z.i+1} von ${z.items.length} · ${z.score} richtig</p><article class="icard" style="min-height:0"><h3 class="iq" style="margin-top:0">${esc(q.q)}</h3></article>
${q.options.map((o,i) => `<button class="opt ${z.pick == null ? '' : i === q.correct ? 'right' : i === z.pick ? 'wrong' : ''}" data-a="qpick" data-i="${i}" ${z.pick == null ? '' : 'disabled'}>${esc(o)}</button>`).join('')}
${z.pick == null ? '' : `<p style="margin:14px 0 0"><b>${z.pick === q.correct ? 'Richtig.' : 'Nicht ganz.'}</b> ${esc(q.explain)}</p>${q.quote ? quoteBox(q.src, q.quote, q.ok) : ''}<button class="btn pri big" data-a="qnext">Weiter</button>`}`;
}
function tutorView(t) {
  const ch = S.chats[t.id];
  if (!ch) return `<p>Der Tutor fragt dich zu deinem Material ab, bewertet deine Antworten und hakt nach – mit Verweis auf den Abschnitt. Karten, die dir schwerfallen, kommen zuerst dran.</p><button class="btn pri" data-a="tstart" ${S.tbusy ? 'disabled' : ''}>Abfrage starten</button>`;
  return `<div class="chat">${ch.map(m => `<div class="msg ${m.role === 'user' ? 'u' : 'a'}">${esc(m.content)}</div>`).join('')}${S.tbusy ? '<div class="msg a" id="live">Denkt nach …</div>' : ''}</div>
<form id="tform" class="inrow"><textarea id="tin" name="m" placeholder="Deine Antwort … (tippen oder 🎤 sprechen)" ${S.tbusy ? 'disabled' : ''}>${esc(S.tdraft || '')}</textarea>${S.tbusy ? '' : micBtn('tin')}<button class="btn pri" ${S.tbusy ? 'disabled' : ''}>Senden</button></form>
<div class="acts"><button class="btn" data-a="treset">Neu beginnen</button></div>`;
}
function podView(t) {
  if (!t.pod) return `<p>Ein Gespräch zwischen Lena und Max, das dein Material erklärt – zum Anhören unterwegs. Vorgelesen wird mit der Stimme deines Handys.</p><button class="btn pri" data-a="pgen" ${S.busy ? 'disabled' : ''}>Podcast erstellen</button>`;
  return `<div class="acts">${synth ? `<button class="btn pri" data-a="pplay" id="pbtn">${S.podPlaying ? 'Stopp' : 'Abspielen'}</button>
<label class="btn" style="display:inline-flex;align-items:center;gap:8px;font-weight:500">Tempo <select data-a="rate" id="rate">${[0.8,0.9,1,1.15,1.3].map(r => `<option value="${r}" ${S.rate === r ? 'selected' : ''}>${String(r).replace('.', ',')}×</option>`).join('')}</select></label>` : '<span class="mut small">Vorlesen wird von diesem Browser nicht unterstützt – das Skript kannst du lesen.</span>'}
<button class="btn" data-a="pgen" ${S.busy ? 'disabled' : ''}>Neu erstellen</button></div>
<div class="pod">${px(t).map((l,i) => `<div class="pl ${S.podLine === i && S.podPlaying ? 'on' : ''}" id="pl${i}"><b>${esc(l.who)}</b> ${esc(l.text)}</div>`).join('')}</div>`;
}
function sheetView(t) {
  if (!t.sheet) return `<p>Alle Formeln, Definitionen und Kernfakten deines Materials auf einer Seite – zum Auswendiglernen kurz vor der Prüfung.</p><button class="btn pri" data-a="sgen" ${S.busy ? 'disabled' : ''}>Spickzettel erstellen</button>`;
  return `<div class="acts" style="margin:0 0 16px"><button class="btn" data-a="scopy">Als Text kopieren</button><button class="btn" data-a="sgen" ${S.busy ? 'disabled' : ''}>Neu erstellen</button></div>
<div class="sheet">${sx(t).map(g => `<h3>${esc(g.title)}</h3>${g.items.map(i => `<div class="srow"><span class="mut">${esc(i.term)}</span><span class="f">${esc(i.fact)}</span>${i.note || i.src ? `<span class="n">${esc(i.note)}${i.src ? ` · <button class="lnk" data-a="src" data-s="${esc(i.src)}">${esc(i.src)}</button>` : ''}</span>` : ''}</div>`).join('')}`).join('')}</div>`;
}
function planView(t) {
  const dl = daysLeft(t), npd = newPerDay(t), newLeft = t.cards.filter(c => !c.reps).length, t0 = today0();
  let left = newLeft; const days = [];
  for (let k = 0; k < 7; k++) { const a = t0 + k*DAY, b = a + DAY; const rev = t.cards.filter(c => c.reps && c.due < b && (k === 0 || c.due >= a)).length; const nw = Math.min(left, k === 0 ? queue(t).fresh.length : npd); left -= nw; days.push({a, rev, nw}); }
  const mx = Math.max(1, ...days.map(d => d.rev + d.nw));
  return `<div class="kpis"><div class="kpi"><b>${dl == null ? '–' : Math.max(0, dl)}</b><span class="mut small">Tage bis zur Prüfung</span></div><div class="kpi"><b>${newLeft}</b><span class="mut small">neue Karten offen</span></div><div class="kpi"><b>${npd}</b><span class="mut small">neue Karten pro Tag</span></div><div class="kpi"><b>${t.cards.filter(c => c.reps && c.s >= 21).length}</b><span class="mut small">Karten sicher (≥ 3 Wochen)</span></div></div>
<h3 style="margin:22px 0 4px;font-size:19px">Die nächsten 7 Tage</h3><div class="bars">${days.map(d => `<div class="bar"><span>${esc(new Date(d.a).toLocaleDateString(LOC(), {weekday:'short', day:'2-digit', month:'2-digit'}))}</span><div><i style="width:${Math.round((d.rev+d.nw)/mx*100)}%"></i></div><span>${d.rev + d.nw}</span></div>`).join('')}</div>
<form id="pform" class="form" style="margin-top:22px"><div class="row2"><label>Name<input type="text" name="name" value="${esc(t.name)}" maxlength="80"></label><label>Prüfungstermin<input type="date" name="exam" value="${esc(t.exam || '')}"></label></div><button class="btn">Speichern</button></form>
<p class="mut small">Neue Karten werden gleichmäßig bis zum Vortag der Prüfung verteilt. Wiederholungen legt das FSRS-Verfahren so, dass du etwa 90 % behältst; keine Karte wird nach dem Vortag der Prüfung angesetzt.</p>`;
}
function kartenView(t) {
  const list = t.cards.filter(c => S.cflt === 'all' || (c.quote && !c.ok));
  const others = S.users.filter(u => u.id !== S.me.id);
  return `<div class="toolbar"><button class="btn ${S.cflt === 'all' ? 'pri' : ''}" data-a="cflt" data-k="all">Alle (${t.cards.length})</button><button class="btn ${S.cflt === 'bad' ? 'pri' : ''}" data-a="cflt" data-k="bad">Beleg prüfen (${t.cards.filter(c => c.quote && !c.ok).length})</button><button class="btn" data-a="cadd">Karte hinzufügen</button>
<span class="btn filebtn">Importieren (Anki/CSV)<input type="file" id="imp" accept=".apkg,.colpkg,.csv,.txt,.tsv"></span>${genMore(t)}</div>
<div class="clist">${S.edit === 'new' ? editForm({q:'', a:''}) : ''}${list.slice(0, S.climit || 200).map(c => S.edit === c.id ? editForm(c) : `<div class="ci"><span class="chip">${c.src ? esc(c.src) : 'eigene'}</span>${c.quote ? `<span class="chip ${c.ok ? 'ok' : 'bad'}">${c.ok ? 'Beleg geprüft' : 'Beleg prüfen'}</span>` : ''}<p><b>${esc(cx(t, c).q)}</b></p><p>${esc(cx(t, c).a)}</p>${c.quote ? `<p class="mut small">„${esc(cx(t, c).quote)}“</p>` : ''}<div class="acts"><button class="btn" data-a="cedit" data-id="${esc(c.id)}">Bearbeiten</button><button class="btn" data-a="cdel" data-id="${esc(c.id)}">Löschen</button>${c.src ? `<button class="btn" data-a="src" data-s="${esc(c.src)}">Quelle</button>` : ''}</div></div>`).join('')}</div>
${list.length > (S.climit || 200) ? `<button class="btn big" data-a="cmore">Weitere ${list.length - (S.climit || 200)} Karten zeigen</button>` : ''}
${others.length ? `<form id="shf" class="form" style="margin-top:28px"><label>Thema an ein Familienmitglied geben<select name="to">${others.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label><p class="mut small" style="margin:0">Die Person bekommt eine eigene Kopie mit Material und Karten und lernt mit eigenem Fortschritt.</p><button class="btn">Kopie senden</button></form>` : ''}
<div class="acts" style="margin-top:28px"><button class="btn danger" data-a="tdel">${S.delArm === t.id ? 'Wirklich löschen? Nochmal tippen' : 'Ganzes Thema löschen'}</button></div>`;
}
const editForm = c => `<form class="ci ed" id="eform" data-id="${esc(c.id || 'new')}"><label class="small mut">Frage<textarea name="q" required>${esc(c.q)}</textarea></label><label class="small mut">Antwort<textarea name="a" required>${esc(c.a)}</textarea></label><div class="acts"><button class="btn pri">Speichern</button><button type="button" class="btn" data-a="ccancel">Abbrechen</button></div></form>`;
function quelleView(t) { return (t.book ? bookCard(t.book, true) : '') + `<form id="addf" class="form" style="margin:14px 0 20px"><h3 style="font-size:19px;margin:0">Seiten zum Thema hinzufügen</h3><p class="mut small" style="margin:0">Fotografiere weitere Buchseiten oder lade Dateien hoch. Daraus entstehen neue Abschnitte und Karten – dein Lernstand bleibt erhalten.</p>${scanPanel()}<label>oder Dateien<input type="file" name="files" multiple accept=".pdf,.txt,.md,.docx,image/*"></label><button class="btn pri" ${S.busy ? 'disabled' : ''}>Zum Thema hinzufügen und Karten erstellen</button></form>` + (t.chunks.length ? `<p class="mut small">Dein Material in ${t.chunks.length} Abschnitten. Jede Karte verweist auf einen davon.</p>${t.chunks.map(c => `<div class="src ${S.hl === c.id ? 'hl' : ''}" id="src-${esc(c.id)}"><b>${esc(c.id)}</b>${esc(chx(t, c))}</div>`).join('')}` : '<p class="mut">Dieses Thema hat noch kein Material.</p>'); }
function pseView() {
  if (!PSE || (LANG === 'es' && !PSE_ES)) { loadPse().then(render); return '<p class="mut sec">Lädt …</p>'; }
  const q = S.pq.trim().toLowerCase(), hit = e => !q || e[1].toLowerCase() === q || elName(e).toLowerCase().includes(q) || String(e[0]) === q;
  const sel = PSE.find(e => e[0] === S.el);
  const cell = e => `<button class="el c-${e[6]} ${S.el === e[0] ? 'sel' : ''}" style="grid-row:${e[4]};grid-column:${e[5]};${hit(e) ? '' : 'opacity:.18'}" data-a="el" data-z="${e[0]}" aria-label="${esc(elName(e))}"><small>${e[0]}</small><b>${esc(e[1])}</b></button>`;
  return `<div class="thead"><button class="back" data-a="home">← Zurück</button><h2>Periodensystem</h2></div><div class="pane">
${sel ? `<div class="eldetail"><div class="el c-${sel[6]}"><small>${sel[0]}</small><b>${esc(sel[1])}</b></div><div><h3 style="font-size:24px">${esc(elName(sel))}</h3><p style="margin:6px 0 0">Ordnungszahl ${sel[0]} · Atommasse ${sel[3] == null ? '–' : esc(String(sel[3]).replace('.', ','))} u<br>${CAT[sel[6]]} · ${sel[4] > 7 ? (sel[4] === 9 ? 'Periode 6' : 'Periode 7') : 'Periode ' + sel[4] + ', Gruppe ' + sel[5]}</p></div></div>` : '<p class="mut small">Tippe auf ein Element für Details.</p>'}
<input class="search" id="pq" type="search" placeholder="Element suchen (Name, Symbol, Nummer)" value="${esc(S.pq)}">
<div class="pse-wrap"><div class="pse">${PSE.map(cell).join('')}<div class="gap" style="grid-row:8"></div></div></div>
<div class="legend">${Object.entries(CAT).map(([k,v]) => `<span><i class="c-${k}"></i>${v}</span>`).join('')}</div></div>`;
}
/* ---------- Formelsammlung */
let FS = null, FS_ES = null; const FSV = {fach:'Mathe', stufe:'', q:''};
const STUFEN = ['5–6', '7–8', '9–10', '11–13'];
async function loadFs() { if (!FS) { try { FS = await (await fetch('/static/formeln.json?v=2')).json(); } catch (e) { FS = []; } }
  if (LANG === 'es' && !FS_ES) { try { const es = await (await fetch('/static/formeln-es.json?v=1')).json(); FS_ES = es.length === FS.length ? es : []; } catch (e) { FS_ES = []; } } return FS; }
const fsRow = (f, i) => LANG === 'es' && FS_ES && FS_ES[i] ? [f[0], f[1], ...FS_ES[i]] : f;
function fsView() {
  const head = `<div class="thead"><button class="back" data-a="home">← Zurück</button><h2>Formelsammlung</h2></div><div class="pane">`;
  if (!FS || (LANG === 'es' && !FS_ES)) { loadFs().then(render); return head + '<p class="mut">Lädt …</p></div>'; }
  const q = FSV.q.trim().toLowerCase();
  const list = FS.map(fsRow).filter(f => (q ? true : f[0] === FSV.fach) && (!FSV.stufe || f[1] === FSV.stufe) && (!q || (f[2] + ' ' + f[3] + ' ' + f[4] + ' ' + f[5]).toLowerCase().includes(q)));
  const FK = {m:'Mathe', p:'Physik', c:'Chemie'}, tabs = Object.entries(FK).map(([k, x]) => `<button data-a="fsfach" data-k="${k}" class="${!q && FSV.fach === x ? 'on' : ''}">${x}</button>`).join('');
  const chips = ['', ...STUFEN].map(x => `<button class="mtchip fschip${FSV.stufe === x ? ' on' : ''}" data-a="fsstufe" data-k="${x}">${x ? 'Klasse ' + x : 'Alle Klassen'}</button>`).join('');
  let body = '', lastS = '', lastT = '';
  for (const f of list) {
    const sk = (q ? f[0] + ' · ' : '') + f[1];
    if (sk !== lastS) { body += `<h3 class="fsst">${q ? f[0] + ' · ' : ''}Klasse ${f[1]}</h3>`; lastS = sk; lastT = ''; }
    if (f[2] !== lastT) { body += `<h4 class="fsth">${esc(f[2])}</h4>`; lastT = f[2]; }
    body += `<div class="fsrow"><span class="fsn">${esc(f[3])}</span><span class="fsf">${esc(f[4])}</span>${f[5] ? `<span class="fsno">${esc(f[5])}</span>` : ''}</div>`;
  }
  return head + `<nav class="tabs" style="margin:0 0 12px">${tabs}</nav><div class="fschips">${chips}</div>
<input class="search" id="fsq" type="search" placeholder="Formel suchen (z. B. Pythagoras, Dichte, pH)" value="${esc(FSV.q)}">
${list.length ? body : '<p class="mut">Nichts gefunden.</p>'}
<p class="mut small" style="margin-top:22px">Zum Nachschlagen und Wiederholen. Maßgeblich ist immer die Formelsammlung, die in deiner Prüfung erlaubt ist.</p></div>`;
}

/* ---------- Einmaleins bis 20 */
const MT = {sel:null, rows:new Set([2,3,4,5,6,7,8,9,10]), upto:10, q:null};
function mtNew() {
  const rows = [...MT.rows]; if (!rows.length) { flash('Wähle mindestens eine Reihe.'); return; }
  const items = [];
  for (let i = 0; i < 20; i++) { const a = rows[Math.floor(Math.random() * rows.length)], b = 1 + Math.floor(Math.random() * MT.upto); items.push(Math.random() < .5 ? [a, b] : [b, a]); }
  MT.q = {items, i:0, ok:0, wrong:[], last:null, t0:Date.now()};
}
function mtView() {
  const N = 20, sel = MT.sel, z = MT.q;
  const head = `<div class="thead"><button class="back" data-a="home">← Zurück</button><h2>Einmaleins bis 20</h2></div><div class="pane">`;
  if (z && z.i < z.items.length) {
    const [a, b] = z.items[z.i];
    return head + `<p class="mut small">Aufgabe ${z.i + 1} von ${z.items.length} · ${z.ok} richtig</p>
<article class="icard mtq"><div class="mtask">${a} · ${b} = <span>?</span></div>
<form id="mtf" class="inrow mtin"><input id="mtans" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" aria-label="Ergebnis" placeholder="Ergebnis"><button class="btn pri">Prüfen</button></form>
${z.last ? `<p class="mtfb ${z.last.ok ? 'good' : 'bad'}">${z.last.ok ? 'Richtig!' : 'Leider falsch.'} ${z.last.a} · ${z.last.b} = ${z.last.a * z.last.b}</p>` : ''}</article>
<div class="acts"><button class="btn" data-a="mtstop">Üben beenden</button></div></div>`;
  }
  if (z) {
    const secs = Math.round((z.t1 - z.t0) / 1000);
    return head + `<div class="done"><h3>${z.ok} von ${z.items.length} richtig</h3><p class="mut">Zeit: ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} Min</p>
${z.wrong.length ? `<p>Das solltest du noch üben:</p><p class="mtwrong">${z.wrong.map(([a, b]) => `${a} · ${b} = ${a * b}`).join('<br>')}</p>` : '<p>Alles richtig – super!</p>'}
<div class="acts" style="justify-content:center"><button class="btn pri" data-a="mtstart">Noch eine Runde</button>${z.wrong.length ? '<button class="btn" data-a="mtretry">Fehler wiederholen</button>' : ''}<button class="btn" data-a="mtend">Zur Tabelle</button></div></div></div>`;
  }
  let g = '<div class="mt-wrap"><div class="mt" role="grid"><span class="mth mtc0">·</span>';
  for (let c = 1; c <= N; c++) g += `<button class="mth${sel && sel[1] === c ? ' on' : ''}" data-a="mtcol" data-c="${c}">${c}</button>`;
  for (let r = 1; r <= N; r++) {
    g += `<button class="mth${sel && sel[0] === r ? ' on' : ''}" data-a="mtrow" data-r="${r}">${r}</button>`;
    for (let c = 1; c <= N; c++) {
      const hl = sel && ((sel[0] === r && (!sel[1] || c <= sel[1])) || (sel[1] === c && (!sel[0] || r <= sel[0])));
      g += `<button class="mtv${hl ? ' hl' : ''}${sel && sel[0] === r && sel[1] === c ? ' sel' : ''}${r === c ? ' sq' : ''}" data-a="mtcell" data-r="${r}" data-c="${c}">${r * c}</button>`;
    }
  }
  g += '</div></div>';
  const info = sel && sel[0] && sel[1] ? `<p class="mtinfo">${sel[0]} · ${sel[1]} = <b>${sel[0] * sel[1]}</b></p>`
    : sel && sel[0] ? `<p class="mtinfo">Reihe ${sel[0]}: ${Array.from({length:10}, (_, i) => sel[0] * (i + 1)).join(', ')} …</p>`
    : sel && sel[1] ? `<p class="mtinfo">Reihe ${sel[1]}: ${Array.from({length:10}, (_, i) => sel[1] * (i + 1)).join(', ')} …</p>`
    : '<p class="mut small">Tippe auf ein Feld, um die Aufgabe zu sehen, oder auf eine Zahl am Rand, um die ganze Reihe zu markieren. Quadratzahlen sind fett.</p>';
  const chips = Array.from({length:N}, (_, i) => i + 1).map(n => `<button class="mtchip${MT.rows.has(n) ? ' on' : ''}" data-a="mtpick" data-n="${n}">${n}</button>`).join('');
  return head + info + g + `<section class="sec"><h2>Üben</h2><p class="mut small" style="margin:0 0 8px">Welche Reihen möchtest du üben?</p><div class="mtchips">${chips}</div>
<div class="acts"><button class="btn" data-a="mtall">Alle</button><button class="btn" data-a="mtsmall">Kleines Einmaleins (1–10)</button><button class="btn" data-a="mtbig">Großes Einmaleins (11–20)</button></div>
<div class="acts"><label class="check"><input type="checkbox" id="mtupto" ${MT.upto === 20 ? 'checked' : ''}> Mal-Zahlen bis 20 statt bis 10</label></div>
<button class="btn pri big" data-a="mtstart">20 Aufgaben üben</button></section></div>`;
}
function mtCheck() {
  const z = MT.q, el = $('#mtans'); if (!z || !el) return; const v = el.value.trim(); if (!v) return;
  const [a, b] = z.items[z.i], ok = +v === a * b;
  if (ok) z.ok++; else z.wrong.push([a, b]);
  z.last = {a, b, ok}; z.i++; if (z.i >= z.items.length) z.t1 = Date.now();
  render(); const n = $('#mtans'); if (n) n.focus();
}

function kontoView() {
  const others = S.users;
  return `<div class="thead"><button class="back" data-a="home">← Zurück</button><h2>Konto</h2></div><div class="pane">
<p>Angemeldet als <b>${esc(S.me.name)}</b>. KI-Aufrufe heute: ${S.me.used_today ?? 0} von ${S.me.limit ?? '–'}.</p>
<form id="pwf" class="form"><h3 style="font-size:19px">Passwort ändern</h3><label>Altes Passwort<input type="password" name="old" autocomplete="current-password" required></label><label>Neues Passwort (mind. 8 Zeichen)<input type="password" name="new" autocomplete="new-password" minlength="8" required></label><button class="btn">Ändern</button></form>
${S.me.admin ? `<section class="sec"><h2>Familie</h2><table class="users">${others.map(u => `<tr><td><b>${esc(u.name)}</b>${u.admin ? ' <span class="chip">Verwalter</span>' : ''}</td><td style="text-align:right">${u.id === S.me.id ? '' : `<button class="btn" data-a="upw" data-id="${u.id}">Passwort setzen</button> <button class="btn danger" data-a="udel" data-id="${u.id}">${S.uDel === u.id ? 'Wirklich?' : 'Löschen'}</button>`}</td></tr>`).join('')}</table>
<form id="kf" class="form" style="margin-top:16px"><h3 style="font-size:19px">Claude-API-Schlüssel</h3><p class="mut small" style="margin:0">Von console.anthropic.com → API Keys. Beginnt mit sk-ant-usr- (oder sk-ant-api03-).</p><label>Schlüssel<input type="password" name="key" autocomplete="off" required></label><button class="btn">Speichern und testen</button></form>
<form id="nuf" class="form" style="margin-top:16px"><h3 style="font-size:19px">Familienmitglied hinzufügen</h3><div class="row2"><label>Name<input type="text" name="name" required autocapitalize="none"></label><label>Passwort (mind. 8)<input type="text" name="password" minlength="8" required></label></div><label class="check"><input type="checkbox" name="admin"> darf selbst Konten verwalten</label><button class="btn pri">Anlegen</button></form></section>` : ''}
<div class="acts" style="margin-top:24px"><button class="btn danger" data-a="logout">Abmelden</button></div></div>`;
}
/* ---------- Spracheingabe */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const V = {rec:null, on:null, base:'', fin:''};
function micBtn(target) {
  const on = V.on === target;
  return `<button type="button" class="btn mic${on ? ' rec' : ''}" data-a="mic" data-t="${target}" aria-label="${on ? 'Aufnahme beenden' : 'Antwort sprechen'}" title="${on ? 'Aufnahme beenden' : 'Antwort sprechen'}">${on ? '■ Stopp' : '🎤'}</button>`;
}
function voiceSet(target, text) {
  if (target === 'tin') { S.tdraft = text; const el = $('#tin'); if (el) el.value = text; }
  else if (target === 'card') { S.rev.said = text; const el = $('#said'); if (el) { el.textContent = text || tr('Sprich jetzt deine Antwort …'); el.hidden = false; } }
}
function voiceStop() { if (V.rec) { try { V.rec.stop(); } catch (e) {} } }
function voiceStart(target) {
  if (!SR) { flash(isIOS() ? 'Tipp ins Antwortfeld und nutze das Mikrofon auf der Tastatur.' : 'Dieser Browser kann keine Sprache erkennen. Bitte Chrome oder Safari nutzen.');
    if (target === 'tin') { const el = $('#tin'); if (el) el.focus(); } return; }
  voiceStop();
  const r = new SR(); r.lang = SPK[cur() ? dispLang(cur()) : LANG] || 'de-DE'; r.continuous = true; r.interimResults = true;
  V.rec = r; V.on = target; V.fin = '';
  V.base = target === 'tin' ? (S.tdraft || '').trim() : '';
  r.onresult = ev => { let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) { const tx = ev.results[i][0].transcript; if (ev.results[i].isFinal) V.fin += tx + ' '; else interim += tx; }
    voiceSet(target, ((V.base ? V.base + ' ' : '') + V.fin + interim).replace(/\s+/g, ' ').trim()); };
  r.onerror = ev => { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') flash('Bitte den Mikrofonzugriff für lernlotse.org erlauben.');
    else if (ev.error === 'no-speech') flash('Nichts gehört – bitte noch einmal versuchen.'); };
  r.onend = () => { if (V.rec === r) { V.rec = null; V.on = null; render(); const el = $('#tin'); if (el && target === 'tin') el.focus(); } };
  try { r.start(); render(); if (target === 'card') voiceSet('card', ''); } catch (e) { V.rec = null; V.on = null; flash('Mikrofon konnte nicht gestartet werden.'); }
}

function render() {
  whoBar();
  if (!S.me) { app.innerHTML = tr(loginView()); return; }
  const t = cur();
  app.innerHTML = tr(S.view === 'pse' ? pseView() : S.view === 'mt' ? mtView() : S.view === 'fs' ? fsView() : S.view === 'konto' ? kontoView() : t ? topicView(t) : homeView());
}

/* ---------- Aktionen */
async function refreshMe() { try { S.me = await api('/api/me'); S.users = await api('/api/users'); } catch (e) {} }
document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]'); if (!b || b.disabled || b.tagName === 'SELECT') return;
  const a = b.dataset.a, t = cur();
  if (a === 'lang') { setLang(LANG === 'de' ? 'es' : 'de'); return; }
  if (a === 'isbn') lookupIsbn($('#isbn').value);
  else if (a === 'scandel') { const p = S.scan.splice(+b.dataset.i, 1)[0]; if (p) URL.revokeObjectURL(p.url); refreshScan(); }
  else if (a === 'freetext') { b.disabled = true; api('/api/isbn/' + S.book.isbn + '/fulltext', {method:'POST'}).then(r => { S.freeText = r.text; b.textContent = tr('Volltext übernommen ✓'); flash('Volltext wird beim Anlegen als Material verwendet.'); }).catch(e => { b.disabled = false; flash(e.message); }); }
  else if (a === 'imp') { const x = S.imports.find(i => i.id === b.dataset.id); if (!x) return;
    const nt = JSON.parse(JSON.stringify(x)); nt.importId = x.id; nt.id = 't-' + Date.now().toString(36) + rid().slice(0,4); nt.created = Date.now(); nt.gen = (nt.chunks || []).length; nt.exam = nt.exam || ''; delete nt.desc;
    nt.cards = (nt.cards || []).map(c => ({id:rid(), q:c.q, a:c.a, src:c.src, quote:c.quote, ok:!!c.ok})); nt.quiz = nt.quiz || [];
    S.topics.unshift(nt); save(nt); S.cur = nt.id; S.view = 'topic'; S.tab = 'plan'; S.rev = {id:null, shown:false}; render(); scrollTo(0,0); flash('Übernommen. Trag jetzt deinen Prüfungstermin ein.'); }
  else if (a === 'open') { S.cur = b.dataset.id; S.view = 'topic'; S.tab = 'lernen'; S.early = false; S.rev = {id:null, shown:false}; S.edit = null; S.delArm = null; S.hl = null; S.climit = 200; render(); scrollTo(0,0); ensureTr(cur()); }
  else if (a === 'home') { podStop(); clearScan(); S.cur = null; S.view = 'home'; render(); scrollTo(0,0); }
  else if (a === 'konto') { podStop(); S.cur = null; S.view = 'konto'; S.uDel = null; refreshMe().then(render); render(); }
  else if (a === 'pse') { S.view = 'pse'; render(); scrollTo(0,0); }
  else if (a === 'fs') { S.view = 'fs'; render(); scrollTo(0,0); }
  else if (a === 'fsfach') { FSV.fach = {m:'Mathe', p:'Physik', c:'Chemie'}[b.dataset.k]; FSV.q = ''; render(); }
  else if (a === 'fsstufe') { FSV.stufe = b.dataset.k; render(); }
  else if (a === 'mt') { S.view = 'mt'; MT.q = null; render(); scrollTo(0,0); }
  else if (a === 'mtcell') { const r = +b.dataset.r, c = +b.dataset.c; MT.sel = MT.sel && MT.sel[0] === r && MT.sel[1] === c ? null : [r, c]; render(); }
  else if (a === 'mtrow') { const r = +b.dataset.r; MT.sel = MT.sel && MT.sel[0] === r && !MT.sel[1] ? null : [r, 0]; render(); }
  else if (a === 'mtcol') { const c = +b.dataset.c; MT.sel = MT.sel && MT.sel[1] === c && !MT.sel[0] ? null : [0, c]; render(); }
  else if (a === 'mtpick') { const n = +b.dataset.n; MT.rows.has(n) ? MT.rows.delete(n) : MT.rows.add(n); render(); }
  else if (a === 'mtall') { MT.rows = new Set(Array.from({length:20}, (_, i) => i + 1)); render(); }
  else if (a === 'mtsmall') { MT.rows = new Set(Array.from({length:10}, (_, i) => i + 1)); MT.upto = 10; render(); }
  else if (a === 'mtbig') { MT.rows = new Set(Array.from({length:10}, (_, i) => i + 11)); render(); }
  else if (a === 'mtstart') { mtNew(); render(); scrollTo(0,0); const n = $('#mtans'); if (n) n.focus(); }
  else if (a === 'mtretry') { const w = MT.q.wrong; MT.q = {items:shuffle(w.concat(w)), i:0, ok:0, wrong:[], last:null, t0:Date.now()}; render(); const n = $('#mtans'); if (n) n.focus(); }
  else if (a === 'mtstop' || a === 'mtend') { MT.q = null; render(); scrollTo(0,0); }
  else if (a === 'el') { S.el = +b.dataset.z; render(); }
  else if (a === 'install') { S.installEvt.prompt(); S.installEvt = null; }
  else if (a === 'addpg') { if (S.tab === 'podcast') podStop(); S.tab = 'quelle'; S.edit = null; render(); const f = $('#addf'); if (f) f.scrollIntoView({block:'start'}); }
  else if (a === 'tab') { if (S.tab === 'podcast') podStop(); if (S.tab === 'quelle') clearScan(); S.tab = b.dataset.k; S.edit = null; S.delArm = null; render(); }
  else if (a === 'mic') { if (V.on === b.dataset.t) voiceStop(); else voiceStart(b.dataset.t); }
  else if (a === 'show') { voiceStop(); S.rev.shown = true; render(); }
  else if (a === 'say') { const c = t.cards.find(x => x.id === S.rev.id); if (c) { const d = cx(t, c); speak(S.rev.shown ? d.q + '. ' + d.a : d.q, dispLang(t)); } }
  else if (a === 'grade') { const c = t.cards.find(x => x.id === S.rev.id); if (c) { Object.assign(c, sched(c, +b.dataset.g, Date.now(), t)); save(t); } S.rev = {id:null, shown:false}; render(); }
  else if (a === 'early') { S.early = true; render(); }
  else if (a === 'gen') { save(t).then(() => genCards(t)); }
  else if (a === 'src') { S.tab = 'quelle'; S.hl = b.dataset.s; render(); const el = document.getElementById('src-' + b.dataset.s); if (el) el.scrollIntoView({block:'center'}); }
  else if (a === 'qgen') genQuiz(t);
  else if (a === 'qstart') { S.qz = {tid:t.id, items:shuffle(t.quiz).slice(0,10).map(q => q.id), i:0, pick:null, score:0}; render(); }
  else if (a === 'qpick') { const z = S.qz, q = t.quiz.find(x => x.id === z.items[z.i]); z.pick = +b.dataset.i; if (z.pick === q.correct) z.score++; render(); }
  else if (a === 'qnext') { S.qz.i++; S.qz.pick = null; render(); scrollTo(0,0); }
  else if (a === 'qend') { S.qz = null; render(); }
  else if (a === 'tstart') tutorSend(t, '');
  else if (a === 'treset') { delete S.chats[t.id]; render(); }
  else if (a === 'pgen') genPod(t);
  else if (a === 'pplay') podPlay(t);
  else if (a === 'sgen') genSheet(t);
  else if (a === 'scopy') { const txt = sx(t).map(g => g.title + '\n' + g.items.map(i => '- ' + (i.term ? i.term + ': ' : '') + i.fact + (i.note ? ' (' + i.note + ')' : '')).join('\n')).join('\n\n');
    navigator.clipboard.writeText(txt).then(() => flash('Spickzettel kopiert.'), () => flash('Kopieren nicht möglich.')); }
  else if (a === 'cflt') { S.cflt = b.dataset.k; render(); }
  else if (a === 'cmore') { S.climit = (S.climit || 200) + 300; render(); }
  else if (a === 'cadd') { S.edit = 'new'; render(); }
  else if (a === 'cedit') { S.edit = b.dataset.id; render(); }
  else if (a === 'ccancel') { S.edit = null; render(); }
  else if (a === 'cdel') { t.cards = t.cards.filter(c => c.id !== b.dataset.id); save(t); render(); }
  else if (a === 'tdel') { if (S.delArm === t.id) { const id = t.id; S.topics = S.topics.filter(x => x !== t); cacheAll(); api('/api/topics/' + id, {method:'DELETE'}).catch(e => flash(e.message)); S.cur = null; S.view = 'home'; S.delArm = null; } else S.delArm = t.id; render(); }
  else if (a === 'logout') { podStop(); api('/api/logout', {method:'POST'}).catch(() => {}); try { localStorage.removeItem(cacheKey()); } catch (e) {} S.me = null; S.topics = []; S.cur = null; S.view = 'login'; render(); }
  else if (a === 'udel') { const id = +b.dataset.id; if (S.uDel === id) { api('/api/users/' + id, {method:'DELETE'}).then(refreshMe).then(() => { S.uDel = null; render(); flash('Konto gelöscht.'); }).catch(e => flash(e.message)); } else { S.uDel = id; render(); } }
  else if (a === 'upw') { const id = +b.dataset.id, row = b.closest('td'); row.innerHTML = tr(`<form class="inrow" data-upw="${id}"><input type="text" name="pw" minlength="8" placeholder="Neues Passwort" style="flex:1;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);min-height:44px"><button class="btn pri">OK</button></form>`); row.querySelector('input').focus(); }
});
document.addEventListener('change', async e => {
  if (e.target.id === 'topicfile') { const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { const x = JSON.parse(await f.text()); if (!x || !Array.isArray(x.chunks) || !Array.isArray(x.cards)) throw new Error();
      if (!S.imports.find(i => i.id === x.id)) S.imports.push(x); render();
      const b = document.querySelector('[data-a=imp][data-id="' + CSS.escape(x.id) + '"]'); if (b) b.click(); else flash('Dieses Thema ist schon übernommen.'); }
    catch (err) { flash('Die Datei ist kein Lernlotse-Thema.'); } return; }
  if (e.target.id === 'scancam') { for (const f of e.target.files) { const blob = await shrinkImg(f); S.scan.push({blob, url:URL.createObjectURL(blob)}); } e.target.value = ''; refreshScan(); return; }
  if (e.target.id === 'isbncam') { const f = e.target.files[0]; e.target.value = ''; if (!f) return; const box = $('#bookbox'); if (box) box.innerHTML = tr('<p class="mut small">Strichcode wird gelesen …</p>');
    const fd = new FormData(); fd.append('file', await shrinkImg(f), 'barcode.jpg');
    try { const r = await api('/api/isbn-scan', {method:'POST', body:fd}); $('#isbn').value = r.isbn; await lookupIsbn(r.isbn); } catch (err) { if (box) box.innerHTML = ''; flash(err.message); } return; }
  if (e.target.id === 'mtupto') { MT.upto = e.target.checked ? 20 : 10; return; }
  if (e.target.id === 'rate') { S.rate = +e.target.value; if (S.podPlaying) { podStop(); podPlay(cur()); } }
  if (e.target.id === 'imp') { const f = e.target.files[0], t = cur(); if (!f || !t) return;
    const fd = new FormData(); fd.append('file', f); S.busy = 'Karten werden importiert …'; render();
    try { const r = await api('/api/import', {method:'POST', body:fd}); t.cards.push(...r.cards); await save(t); flash(r.cards.length + ' Karten importiert.'); } catch (err) { flash(err.message); }
    S.busy = ''; render(); }
});
document.addEventListener('input', e => { if (e.target.id === 'tin') { S.tdraft = e.target.value; return; } if (e.target.id === 'fsq') { FSV.q = e.target.value; const pos = e.target.selectionStart; render(); const n = $('#fsq'); n.focus(); try { n.setSelectionRange(pos, pos); } catch (er) {} return; } if (e.target.id === 'pq') { S.pq = e.target.value; const pos = e.target.selectionStart; render(); const n = $('#pq'); n.focus(); try { n.setSelectionRange(pos, pos); } catch (er) {} } });
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, t = cur();
  if (f.id === 'loginf') { const btn = f.querySelector('button'); btn.disabled = true;
    try { await api('/api/login', {method:'POST', json:{name:f.name.value, password:f.password.value}}); await boot(); } catch (err) { flash(err.message); btn.disabled = false; } }
  else if (f.id === 'mtf') mtCheck();
  else if (f.id === 'newf') createTopic(f);
  else if (f.id === 'addf') addMaterial(t, f);
  else if (f.id === 'tform') { voiceStop(); const m = f.m.value.trim(); if (m && !S.tbusy) { S.tdraft = ''; tutorSend(t, m); } }
  else if (f.id === 'pform') { t.exam = f.exam.value; t.name = f.name.value.trim() || t.name; save(t); flash('Gespeichert.'); render(); }
  else if (f.id === 'eform') { const q = f.q.value.trim(), a = f.a.value.trim(); if (!q || !a) return;
    if (f.dataset.id === 'new') t.cards.unshift({id:rid(), q, a, src:'', quote:'', ok:false}); else { const c = t.cards.find(x => x.id === f.dataset.id); if (c) { c.q = q; c.a = a; } }
    S.edit = null; save(t); render(); }
  else if (f.id === 'shf') { try { await save(t); await api('/api/topics/' + t.id + '/share', {method:'POST', json:{to:+f.to.value}}); flash('Kopie gesendet.'); } catch (err) { flash(err.message); } }
  else if (f.id === 'pwf') { try { await api('/api/password', {method:'POST', json:{old:f.old.value, new:f.new.value}}); flash('Passwort geändert.'); f.reset(); } catch (err) { flash(err.message); } }
  else if (f.id === 'kf') { try { await api('/api/admin/key', {method:'POST', json:{key:f.key.value}}); f.reset(); flash('Schlüssel gespeichert – die KI funktioniert.'); await refreshMe(); render(); } catch (err) { flash(err.message); } }
  else if (f.id === 'nuf') { try { await api('/api/users', {method:'POST', json:{name:f.name.value, password:f.password.value, admin:f.admin.checked}}); await refreshMe(); flash('Konto angelegt.'); render(); } catch (err) { flash(err.message); } }
  else if (f.dataset.upw) { try { await api('/api/users/' + f.dataset.upw + '/password', {method:'POST', json:{password:f.pw.value}}); flash('Passwort gesetzt.'); render(); } catch (err) { flash(err.message); } }
});
document.addEventListener('keydown', e => {
  if (e.target.id === 'isbn' && e.key === 'Enter') { e.preventDefault(); lookupIsbn(e.target.value); return; }
  if (e.target.id === 'tin' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.form.requestSubmit(); return; }
  const t = cur(); if (!t || S.view !== 'topic' || S.tab !== 'lernen' || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (!S.rev.shown && (e.key === ' ' || e.key === 'Enter') && S.rev.id) { e.preventDefault(); S.rev.shown = true; render(); }
  else if (S.rev.shown && /^[1-4]$/.test(e.key)) { const b = app.querySelector('[data-a=grade][data-g="' + e.key + '"]'); if (b) b.click(); }
});
async function addMaterial(t, f) {
  const files = [...f.files.files]; if (!files.length && !S.scan.length) { flash('Fotografiere Seiten oder wähle Dateien.'); return; }
  const btn = f.querySelector('button.pri:not(.filebtn)'); if (btn) btn.disabled = true;
  try { const txt = await readMaterial(files, S.scan, m => { S.busy = m; renderBusy(); });
    if (txt.length < 20) throw new Error('Auf den Seiten wurde kein Text gefunden.');
    const n = t.chunks.length, add = chunk(txt, n); t.chunks.push(...add); clearScan(); await save(t);
    flash(add.length + ' neue Abschnitte (' + add[0].id + '–' + add[add.length-1].id + '). Karten werden erstellt – Quiz, Podcast und Spickzettel bitte danach mit „Neu erstellen“ aktualisieren.'); S.tab = 'lernen'; await genCards(t);
  } catch (e) { S.busy = ''; renderBusy(); if (btn) btn.disabled = false; flash(e.message); }
}
async function createTopic(f) {
  const name = f.name.value.trim() || 'Neues Thema', exam = f.exam.value, files = [...f.files.files]; let txt = f.paste.value.trim();
  if (!files.length && !txt && !S.scan.length && !S.freeText) { flash('Fotografiere Seiten, lade eine Datei hoch oder füge Text ein.'); return; }
  const btn = f.querySelector('button'); btn.disabled = true;
  S.busy = files.length ? 'Material wird hochgeladen und gelesen … (Fotos und Scans dauern etwas)' : 'Text wird aufbereitet …'; renderBusy();
  try {
    const got = await readMaterial(files, S.scan, m => { S.busy = m; renderBusy(); });
    txt = [S.freeText || '', got, txt].filter(Boolean).join('\n\n').trim();
    if (txt.length < 80) throw new Error('Im Material wurde zu wenig Text gefunden. Versuche ein anderes Dokument oder füge Text ein.');
    let cut = false; if (txt.length > MAXTXT) { txt = txt.slice(0, MAXTXT); cut = true; }
    const t = {id:'t-' + Date.now().toString(36) + rid().slice(0,4), name, exam, created:Date.now(), chunks:chunk(txt), cards:[], quiz:[], gen:0, pod:null, sheet:null, book:S.book || null, lang:LANG};
    clearScan(); S.book = null; S.freeText = '';
    S.topics.unshift(t); await save(t);
    S.cur = t.id; S.view = 'topic'; S.tab = 'lernen'; S.rev = {id:null, shown:false};
    if (cut) flash('Das Material war sehr lang. Übernommen sind die ersten ' + MAXTXT.toLocaleString(LOC()) + ' Zeichen.');
    await genCards(t);
  } catch (e) { S.busy = ''; renderBusy(); btn.disabled = false; flash(e.message); }
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.view === 'home' && !cur()) render(); });

async function boot() {
  try { S.me = await api('/api/me'); } catch (e) {
    if (e.status === 0) { // offline gestartet: letzten Stand zeigen
      try { const m = JSON.parse(localStorage.getItem('lk-me') || 'null'); if (m) { S.me = m; S.offline = true; S.topics = cacheGet(); S.topics.forEach(t => { t.cards = t.cards || []; t.quiz = t.quiz || []; t.chunks = t.chunks || []; }); render(); return; } } catch (er) {}
    }
    S.me = null; render(); return;
  }
  try { localStorage.setItem('lk-me', JSON.stringify(S.me)); const ml = localStorage.getItem('lk-lang-' + S.me.id); if (ml && ml !== LANG) { LANG = ml; localStorage.setItem('lk-lang', ml); applyStatic(); } } catch (e) {}
  S.view = 'home'; render();
  try { S.users = await api('/api/users'); } catch (e) {}
  await loadTopics(); try { S.imports = await api('/api/imports'); } catch (e) {} render(); trAll();
}
applyStatic();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot();
})();
