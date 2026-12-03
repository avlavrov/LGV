// CGV app: state, loading, WebGL read rendering, Canvas2D for ruler/coverage, UI.
'use strict';

// ======================= Server mode =======================
// An LGV server puts one data block into the page it serves: <script type="application/json"
// id="lgv-host"> (data, never run). Present and valid, it switches LGV to server mode: the server's
// references replace the public presets, gene tracks come from the server (geneBase), there is no
// update check, a Catalog button appears, and Link builds the server's own link (linkTemplate), never
// one with file paths or tokens. Every field is checked: known keys only, the right types and lengths,
// paths on this page's own server only. A bad field is dropped. A block that is present but broken (not
// a JSON object, too long, or a page not served over http/https) fails closed: LGV runs locked — this
// server's data paths only, no public presets, no gene site, no update check, no Link — with a message.
// Only a page without any block is the normal LGV. Fuzzed in tools/test-fuzz.js.
const HOST_KEYS = ['references', 'geneBase', 'catalogUrl', 'linkTemplate', 'loginUrl', 'updateCheck', 'dataPaths'];
// data and references a link may name, when the block does not list its own (dataPaths)
const HOST_DATA_PATHS = ['/d/', '/ref/'];
const HOST_REF_KEYS = ['id', 'label', 'fa', 'fai', 'gzi'];
// A path on the page's own server ('/d/…'): one leading '/', no '//host', no backslash, space or
// control character; kept only when it resolves to the page's own origin. Returns the absolute URL.
function ownPath(s, base) {
  if (typeof s !== 'string' || s.length > 2000 || !/^\/(?![/\\])[^\s\\\x00-\x1f\x7f]*$/.test(s)) return null;
  // the resolved path must not turn into '//host' (a protocol-relative address wherever it is reused)
  try { const b = new URL(base); if (!/^https?:$/.test(b.protocol)) return null; const x = new URL(s, b); return x.origin === b.origin && !/^\/\/|\\/.test(x.pathname) ? x.href : null; } catch (e) { return null; }
}
// A link under one of the server's data prefixes, path compared as written: no '..' or '.' segment,
// no '//', no backslash, no encoded '/', backslash, '.' or '%', and the path decoded once must equal what the
// browser will request. Keeps a crafted link from reaching any other endpoint of the server with the
// session cookie (e.g. /logout). → true / false.
function onDataPath(u, base, prefixes) {
  const m = /^(?:https?:\/\/[^/?#]*)?(\/[^?#]*)/i.exec(u); if (!m) return false;
  const raw = m[1];
  if (/\/\/|\\|%2f|%5c|%2e|%25|%00/i.test(raw)) return false; // %25: no double-encoded tricks
  let dec; try { dec = decodeURIComponent(raw); } catch (e) { return false; }
  if (/(^|\/)\.{1,2}(\/|$)/.test(dec) || /\/\/|\\|[\x00-\x1f\x7f]/.test(dec)) return false;
  let x; try { x = new URL(u, base); } catch (e) { return false; }
  let got; try { got = decodeURIComponent(x.pathname); } catch (e) { return false; }
  return got === dec && x.origin === new URL(base).origin && prefixes.some(p => x.pathname.startsWith(p));
}
const hostText = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
// A link template: a path of this server; placeholders {sample}, {locus}, {ref} only as whole values
// of query parameters (`/open?sample={sample}&locus={locus}`); no fragment.
function okLinkTemplate(s, base) {
  if (typeof s !== 'string' || s.length > 500 || /#/.test(s) || !ownPath(s, base)) return false;
  const u = new URL(s, base);
  if (/[{}]|%7b|%7d/i.test(u.pathname)) return false;
  for (const [k, v] of u.searchParams) if (/[{}]/.test(k) || (/[{}]/.test(v) && !/^\{(sample|locus|ref)\}$/.test(v))) return false;
  return true;
}
// → { cfg, dropped: [field names] } or null (no server mode). Dropped fields are named, never their values.
function parseHostConfig(text, base) {
  let o = null;
  try { if (typeof text === 'string' && text.length <= 65536) o = JSON.parse(text); } catch (e) { o = null; }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !ownPath('/', base)) return null;
  const cfg = lockedHost(base), dropped = [];
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (!HOST_KEYS.includes(k)) { dropped.push(String(k).slice(0, 40)); continue; }
    if (k === 'references') {
      if (!Array.isArray(v) || v.length > 50) { dropped.push(k); continue; }
      v.forEach((r, i) => {
        const ok = r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).every(x => HOST_REF_KEYS.includes(x))
          && typeof r.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(r.id) && !['demo', 'last', 'none'].includes(r.id) && !(r.id in cfg.presets)
          && hostText(r.label, 80) && ownPath(r.fa, base) && (r.fai === undefined || ownPath(r.fai, base)) && (r.gzi === undefined || ownPath(r.gzi, base));
        if (!ok) { dropped.push(k + '[' + i + ']'); return; }
        cfg.presets[r.id] = { label: r.label, fa: ownPath(r.fa, base), fai: r.fai === undefined ? null : ownPath(r.fai, base), gzi: r.gzi === undefined ? null : ownPath(r.gzi, base) };
      });
    } else if (k === 'updateCheck') { if (v !== false) dropped.push(k); }
    else if (k === 'dataPaths') {
      // prefixes like '/d/': one '/' at each end, plain path characters, no '.' segments
      const okP = x => typeof x === 'string' && x.length <= 100 && /^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/)+$/.test(x) && !/(^|\/)\.{1,2}\//.test(x);
      if (Array.isArray(v) && v.length >= 1 && v.length <= 20 && v.every(okP)) cfg.dataPaths = v.slice(); else dropped.push(k);
    }
    else if (k === 'linkTemplate') { if (okLinkTemplate(v, base)) cfg.linkTemplate = v; else dropped.push(k); }
    else { const u = typeof v === 'string' && v.length <= 500 ? ownPath(v, base) : null; if (!u) { dropped.push(k); continue; } cfg[k] = k === 'geneBase' && !u.endsWith('/') ? u + '/' : u; }
  }
  return { cfg, dropped };
}
// The settings of a server page before its block's fields are read; also the whole of them when the
// block is broken (locked mode: nothing outside this server, no Link, no Catalog).
function lockedHost(base) {
  return { presets: Object.create(null), geneBase: '', catalogUrl: '', linkTemplate: '', loginUrl: ownPath('/login', base) || '', dataPaths: HOST_DATA_PATHS.slice() };
}
// The server's link from its template: {sample} repeats its parameter once per sample, {locus} and
// {ref} fill theirs; a placeholder with no value drops its parameter.
function fillLinkTemplate(tpl, base, v) {
  const u = new URL(tpl, base), p = new URLSearchParams();
  for (const [k, x] of u.searchParams) {
    if (x === '{sample}') for (const s of v.samples || []) p.append(k, s);
    else if (x === '{locus}' || x === '{ref}') { const y = x === '{locus}' ? v.locus : v.ref; if (y) p.append(k, y); }
    else p.append(k, x);
  }
  u.search = p.toString(); u.hash = '';
  return u.href;
}
// The sample id of a server data path /d/<token>/<sampleId>/<file> on the page's origin (never the token).
function sampleIdOf(url, base) {
  let x; try { x = new URL(url); if (x.origin !== new URL(base).origin) return null; } catch (e) { return null; }
  const p = x.pathname.split('/');
  if (p.length !== 5 || p[1] !== 'd' || !p[2] || !p[3] || !p[4]) return null;
  try { const id = decodeURIComponent(p[3]); return hostText(id, 200) ? id : null; } catch (e) { return null; }
}
// ======================= end of server mode parsing =======================
const HOST_READ = (() => {
  const el = typeof document !== 'undefined' && document.getElementById('lgv-host');
  if (!el) return null;
  const r = el.tagName === 'SCRIPT' && el.type === 'application/json' ? parseHostConfig(el.textContent, location.href) : null;
  return r || { cfg: Object.assign(lockedHost(location.href), { locked: true }), dropped: [], bad: true }; // fails closed
})();
const HOST = HOST_READ && HOST_READ.cfg; // null: normal mode (no block at all)

// ======================= Display profile =======================
const DEFAULT_PROFILE = {
  version: 4,
  readHeight: 10,                // px, smooth 1–24
  colorBy: 'pair',               // none | strand | fpStrand | pair | tag
  colorTag: 'HP',
  groupBy: 'none',               // none | strand | fpStrand | pair | tag | firstOfPair
  groupTag: 'HP',
  sortBy: 'start',               // start | base | mapq | strand | insert
  mapqAlpha: { low: 0, high: 40, transparency: 0.5 }, // reads at MQ ≤ low are this transparent (1: only an outline), opaque from high
  baseQualityShading: true,
  filters: { minMapq: 0, hideDuplicates: true, hideSecondary: true, hideSupplementary: false, hideQcFail: true },
  showSoftClips: true,
  coverage: { height: 56, alleleThreshold: 0.2 },
  trackMinHeight: 240,
  showGenes: true,               // MANE transcripts under the reference (GRCh38 only)
  geneSets: { canonical: false, all: false }, // Ensembl gene tracks (bigBed, read by region from LGV's site)
  startReference: 'last',        // opened at start: last (the last one opened; GRCh38 before any) | hg38 | hg19 | chm13 | demo | none           // px: with many samples each keeps at least this height; the view scrolls
  downsample: { enabled: true, maxReads: 100, window: 50 }, // like IGV: reads kept per window; coverage counts all
  maxReads: 300000,
  maxLoadMB: 64,                 // windows with more compressed alignment data ask before loading
  readWindowKb: 200,             // reads are loaded in windows up to this wide; wider: coverage only, reads on request
  hideToolbar: false,
  viewPairs: false,              // show mates joined in one row
  cardPair: true,                // read details: the read and its mate side by side
  pairs: { maxSpan: 10000 },     // pairs spanning more than this (bp) are shown as single reads
  language: 'en',                // en | ru
};
const PROFILE_KEY = 'cgv.profile.v1';
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function mergeProfile(base, over) {
  const out = clone(base);
  // up to profile v2 the setting was the opacity of low-MAPQ reads
  const mq = over && over.mapqAlpha;
  if (mq && typeof mq === 'object' && typeof mq.minAlpha === 'number' && mq.transparency === undefined) over = Object.assign({}, over, { mapqAlpha: Object.assign({}, mq, { transparency: 1 - mq.minAlpha }) });
  // up to profile v4 GRCh38 was the default at start; now the last reference (GRCh38 before any)
  if (over && (over.version || 0) < 5 && over.startReference === 'hg38') over = Object.assign({}, over, { startReference: 'last' });
  for (const k of Object.keys(over || {})) {
    if (!Object.prototype.hasOwnProperty.call(base, k)) continue; // own keys only: "__proto__" or "constructor" from a pasted profile are ignored
    if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = Object.assign({}, base[k], over[k] && typeof over[k] === 'object' ? over[k] : {});
    else if (typeof over[k] === typeof base[k]) out[k] = over[k];
  }
  return sanitizeProfile(out, base);
}
// Allowed values for a profile pasted or stored by the user: numbers are clamped to a sane range,
// choices must be one of the listed ones, tags two characters. Anything else keeps the default.
const PROFILE_RULES = {
  readHeight: [1, 24], 'mapqAlpha.low': [0, 255], 'mapqAlpha.high': [0, 255], 'mapqAlpha.transparency': [0, 1],
  'filters.minMapq': [0, 255], 'coverage.height': [14, 400], 'coverage.alleleThreshold': [0, 1],
  'downsample.maxReads': [1, 100000], 'downsample.window': [1, 1000000], maxReads: [1000, 5000000],
  maxLoadMB: [1, 4096], readWindowKb: [1, 1000], trackMinHeight: [80, 2000], startReference: ['last', 'hg38', 'hg19', 'chm13', 'demo', 'none'], 'pairs.maxSpan': [0, 10000000], version: [0, 1000],
  colorBy: ['none', 'strand', 'fpStrand', 'pair', 'tag'], groupBy: ['none', 'strand', 'fpStrand', 'pair', 'tag', 'firstOfPair'],
  sortBy: ['start', 'base', 'mapq', 'strand', 'insert'], language: ['en', 'ru'],
  colorTag: /^[A-Za-z][A-Za-z0-9]$/, groupTag: /^[A-Za-z][A-Za-z0-9]$/,
};
function sanitizeProfile(p, base) {
  const fix = (obj, def, path) => {
    for (const k of Object.keys(def)) {
      const key = path ? path + '.' + k : k, rule = PROFILE_RULES[key], v = obj[k];
      if (def[k] && typeof def[k] === 'object') { if (!v || typeof v !== 'object' || Array.isArray(v)) obj[k] = clone(def[k]); else fix(v, def[k], key); continue; }
      if (typeof v !== typeof def[k]) { obj[k] = def[k]; continue; }
      if (typeof v === 'number') { if (!Number.isFinite(v)) obj[k] = def[k]; else if (Array.isArray(rule)) obj[k] = Math.max(rule[0], Math.min(rule[1], v)); }
      else if (typeof v === 'string' && rule && (Array.isArray(rule) ? !rule.includes(v) : !rule.test(v))) obj[k] = def[k];
    }
    for (const k of Object.keys(obj)) if (!Object.prototype.hasOwnProperty.call(def, k)) delete obj[k];
  };
  fix(p, base, '');
  return p;
}
let P = DEFAULT_PROFILE;
try { const s = localStorage.getItem(PROFILE_KEY); if (s) P = mergeProfile(DEFAULT_PROFILE, JSON.parse(s)); } catch (e) { P = clone(DEFAULT_PROFILE); }
if (P === DEFAULT_PROFILE) P = clone(DEFAULT_PROFILE);
if (HOST && !['last', 'demo', 'none'].includes(P.startReference)) P.startReference = 'last'; // a server offers its own references only
// profile v1 kept the old 8 px default read height; v2 defaults to 10 px
if (P.version < 4) {
  if (P.version < 2 && P.readHeight === 8) P.readHeight = 10;
  // v4: MAPQ transparency defaults 0 / 40 / 50%; a profile still on the old defaults (0 / 30 / 80%) takes the new ones
  const m = P.mapqAlpha; if (m.low === 0 && m.high === 30 && Math.abs(m.transparency - 0.8) < 1e-9) P.mapqAlpha = { low: 0, high: 40, transparency: 0.5 };
  P.version = 5; try { localStorage.setItem(PROFILE_KEY, JSON.stringify(P)); } catch (e) { /* storage unavailable */ } }
function saveProfile() { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(P)); } catch (e) { /* storage unavailable: the profile lives until reload */ } }

// ======================= State =======================
// Samples are tracks, stacked under one ruler and reference. All tracks show the same window.
// Track: { id, bam, name, demo, map (view contig → BAM ref), back (BAM ref → view contig),
//          data { reads, cov, insert, total, sampled }, shown, layout, scroll, msg, vao, fbuf, cbuf, n }
const S = {
  tracks: [], trackSeq: 0, fasta: null,
  selected: null,      // selected: { T, rec, row, gi, pn }
  hl: null,            // { name, id }: the highlighted read of track id, outlined with its mate in every panel
  stats: { reads: 0, loadMs: 0, buildMs: 0, drawMs: 0, bytes: 0 },
};

// ======================= Panels (split screen) =======================
// The view can be split into panels side by side, as in IGV: each panel shows its own region of the
// genome, with every track, its own ruler, loaded window, layout and scrolling. The code below the
// panel machinery works on "the current panel": S.view, S.data, S.msg ... and a track's data,
// layout, scroll and GPU buffers (T.data, T.shown, T.layout, T.scroll, T.vao ...) are the current
// panel's. usePanel(pn) makes a panel current; every entry point (an event, a frame, a load that
// resumes after an await) chooses its panel first.
const PANEL_KEYS = ['view', 'data', 'msg', 'loading', 'loadToken', 'forceLoad', 'approved', 'forceReads', 'readsOk', 'sortPos', 'rubber'];
const TRACK_PANEL_KEYS = ['data', 'shown', 'layout', 'scroll', 'vao', 'fbuf', 'cbuf', 'n', 'msg', 'built'];
const PANEL_GAP = 6, PANEL_HDR = 20, PANEL_MIN_W = 60;
let panelSeq = 0;
function newPanel(view) {
  return { id: ++panelSeq, view: view || { refId: 0, start: 0, bpPerPx: 1 }, data: null, msg: null, loading: false, loadToken: 0, forceLoad: false, approved: null, forceReads: false, readsOk: null,
    sortPos: null, rubber: null, x0: 0, w: 0, ts: new Map(), focusName: null };
}
let CUR = newPanel();
S.panels = [CUR]; S.active = CUR;
for (const k of PANEL_KEYS) Object.defineProperty(S, k, { get: () => CUR[k], set: v => { CUR[k] = v; }, enumerable: true });
function usePanel(pn) { CUR = pn; W = pn.w || W; }
// Runs f(pn) with each panel current in turn, then returns to the panel that was current.
function forEachPanel(f) {
  const prev = CUR;
  for (const pn of S.panels.slice()) { usePanel(pn); f(pn); }
  usePanel(S.panels.includes(prev) ? prev : S.active);
}
// A track's state in the current panel.
function trackState(T) {
  let x = CUR.ts.get(T.id);
  if (!x) CUR.ts.set(T.id, x = { data: null, shown: null, layout: null, scroll: 0, vao: null, fbuf: null, cbuf: null, n: 0, msg: null, built: null });
  return x;
}
function makeTrack(o) {
  for (const k of TRACK_PANEL_KEYS) { delete o[k]; Object.defineProperty(o, k, { get() { return trackState(o)[k]; }, set(v) { trackState(o)[k] = v; } }); }
  return o;
}
// As many panels as fit at a useful width, and never fewer than 6.
function maxPanels() { return Math.max(6, Math.floor((FULL_W + PANEL_GAP) / (PANEL_MIN_W + PANEL_GAP))); }
// The chromosome map runs across the top; panel headers (with several panels) come under it.
const IDEO_H = 30;
function ideoH() { return S.contigs ? IDEO_H : 0; }
function panelHdr() { return ideoH() + (S.panels.length > 1 ? PANEL_HDR : 0); }
// Places the panels side by side over the full width. keepSpan: each panel keeps the stretch of
// genome it shows (panels added or closed); otherwise it keeps its scale (the window was resized).
// The panels share the width; the samples' scroll bar, when shown, keeps its own strip on the right
// so that nothing (the × of a sample, reads) lies under it.
let vbarOn = false; const VBAR_W = 12;
function layoutPanels(keepSpan) {
  const LW = Math.max(1, FULL_W - (vbarOn ? VBAR_W : 0));
  const n = S.panels.length, step = (LW + PANEL_GAP) / n;
  const prev = CUR;
  S.panels.forEach((pn, i) => {
    const oldW = pn.w, x0 = Math.round(i * step), x1 = Math.round((i + 1) * step - PANEL_GAP * (n > 1 ? 1 : 0));
    pn.x0 = x0; pn.w = Math.max(1, (i === n - 1 ? LW : x1) - x0);
    if (oldW && S.contigs && oldW !== pn.w) {
      usePanel(pn);
      const v = pn.view, c = v.start + oldW * v.bpPerPx / 2;
      if (keepSpan) v.bpPerPx = oldW * v.bpPerPx / pn.w;
      v.start = c - pn.w * v.bpPerPx / 2; clampView();
    }
  });
  usePanel(S.panels.includes(prev) ? prev : S.active);
}
function panelAtX(x) { for (const pn of S.panels) if (x < pn.x0 + pn.w + PANEL_GAP / 2) return pn; return S.panels[S.panels.length - 1]; }
// The panel under a pointer event, made current, and the event's position inside it.
function local(e) { const pn = panelAtX(e.offsetX); usePanel(pn); return { pn, x: e.offsetX - pn.x0, y: e.offsetY }; }
function freePanel(pn) { const prev = CUR; usePanel(pn); for (const T of S.tracks) freeVao(T); usePanel(S.panels.includes(prev) && prev !== pn ? prev : S.active); }
// Back to one panel (a new genome, a sample opened at its own place).
function resetPanels() {
  for (const pn of S.panels) if (pn !== S.panels[0]) freePanel(pn);
  const keep = S.panels[0];
  S.panels = [keep]; S.active = keep; usePanel(keep); layoutPanels(false);
}
function closePanel(pn) {
  if (S.panels.length < 2) return;
  const i = S.panels.indexOf(pn); if (i < 0) return;
  freePanel(pn); S.panels.splice(i, 1);
  if (S.active === pn) S.active = S.panels[Math.min(i, S.panels.length - 1)];
  if (S.selected && S.selected.pn === pn) S.selected = null;
  if (cardState && cardState.pn === pn) hideCard();
  usePanel(S.active); layoutPanels(true); requestLoad(); draw(); syncLocus();
}
// Panels for a list of loci ({ id, s, e }): one locus keeps the active panel, several replace them.
function setPanels(list) {
  list = list.slice(0, maxPanels());
  const keep = S.active;
  for (const pn of S.panels) if (pn !== keep) freePanel(pn);
  S.panels = [keep];
  for (let i = 1; i < list.length; i++) S.panels.push(newPanel({ refId: list[i].id, start: 0, bpPerPx: 1 }));
  S.active = keep; layoutPanels(false);
  S.panels.forEach((pn, i) => { usePanel(pn); goto(list[i].id, list[i].s, list[i].e); });
  usePanel(keep); syncLocus();
}
// IGV's "View mate region in split screen": a new panel next to this one, centered on the mate, at
// the same scale; the read and its mate are outlined in every panel.
// A read name this panel keeps in view whatever downsampling leaves out (a mate opened from a card).
function keepRead(pn, T, name) {
  if (!pn.keep) pn.keep = new Map();
  let set = pn.keep.get(T.id); if (!set) pn.keep.set(T.id, set = new Set());
  set.delete(name); set.add(name);
  while (set.size > 20) set.delete(set.values().next().value);
}
function openMatePanel(rec, T) {
  const src = CUR, v = T.back[rec.mateRef];
  if (!(rec.flag & 1) || rec.flag & 8 || rec.mateRef < 0) return;
  if (v < 0) { toast(t('sample.mateNoContig', { name: T.bam.refs[rec.mateRef].name })); return; }
  if (S.panels.length >= maxPanels()) { toast(t('split.full', { n: S.panels.length })); return; }
  navPush();
  const span = W * S.view.bpPerPx, mc = recTags(rec).MC, mlen = typeof mc === 'string' ? cigarStrRefLen(mc) : rec.end - rec.pos;
  const center = rec.matePos + Math.max(1, mlen) / 2;
  const pn = newPanel({ refId: v, start: 0, bpPerPx: S.view.bpPerPx });
  S.panels.splice(S.panels.indexOf(src) + 1, 0, pn);
  layoutPanels(true);
  usePanel(pn); S.hl = pn.focusName = { name: rec.name, id: T.id }; keepRead(pn, T, rec.name);
  goto(v, center - span / 2, center + span / 2);
  S.active = pn; syncLocus();
}

// ======================= DOM =======================
const $ = id => document.getElementById(id);
const stage = $('stage'), glCanvas = $('gl'), ov = $('ov'), ctx = ov.getContext('2d');
let W = 0, H = 0, DPR = 1, FULL_W = 0; // W: width of the current panel; FULL_W: of the whole view

// track geometry (CSS px)
const RULER_H = 26, REF_H = 14;
function covTop() { return panelHdr() + RULER_H + REF_H + geneH() + 4; } // where the stack (annotation tracks and samples) begins
// ---- gene track (MANE, GRCh38): a fixed band under the reference sequence ----
const GENE_ROW = 16, GENE_H = 2 * GENE_ROW + 2;
// The bundled genes are GRCh38: shown only when the coordinates are GRCh38 (chr1 of its length).
function genesActive() {
  if (!GENES.ready || !S.contigs) return false;
  if (S._g38 && S._g38[0] === S.contigs) return S._g38[1];
  const i = contigId('chr1'), on = i >= 0 && S.contigs[i].len === 248956422;
  S._g38 = [S.contigs, on]; return on;
}
function geneH() { return P.showGenes && genesActive() ? GENE_H : 0; }
function geneTop() { return panelHdr() + RULER_H + REF_H + 2; }
function groupGap() { return P.groupBy === 'none' ? 0 : 20; }
// ---- The stack under the fixed ruler, reference and MANE gene track: annotation tracks and samples
// in the order the user sets (each is dragged up or down by its name line; S.order). A new annotation
// track goes above the first sample, a new sample to the end. Annotation tracks keep their own height;
// the samples share the rest of the view equally, but not below their minimum height: then the stack
// is taller than the view and scrolls under the fixed ruler (S.vscroll, shared by all panels).
// A sample is two items of the stack, its coverage (T._cov) and its reads (T itself), placed next to
// each other when opened and moved apart if the user wants. The BAM switch in the top bar hides the
// reads of all samples and keeps their coverage.
const LABEL_H = 15; // a sample's name label at the top of its reads
const covItem = T => T._cov || (T._cov = { covOf: T });
function stackItems() {
  const ord = S.order || (S.order = []);
  const live = o => o.covOf ? S.tracks.includes(o.covOf) : o.bam ? S.tracks.includes(o) : ANN.tracks.includes(o);
  for (let k = ord.length - 1; k >= 0; k--) if (!live(ord[k])) ord.splice(k, 1);
  for (const a of ANN.tracks) if (!ord.includes(a)) { const k = ord.findIndex(o => o.bam || o.covOf); if (k < 0) ord.push(a); else ord.splice(k, 0, a); }
  for (const T of S.tracks) {
    if (!ord.includes(T)) ord.push(T);
    const c = covItem(T); if (!ord.includes(c)) ord.splice(ord.indexOf(T), 0, c); // right above its reads
  }
  const vis = annVis();
  return ord.filter(o => o.covOf ? !o.covOf.hideCov : o.bam ? SHOW.bam : vis.includes(o));
}
// Heights: annotation tracks their own; a coverage its fixed height; the reads of the samples share the
// rest of the view equally (not below their minimum height: then the stack scrolls). A sample whose
// reads are not shown gives that share to its coverage (up to 400 px); hidden reads keep a strip with
// the sample's label (its switches and ×).
function stackLayout() {
  const items = stackItems(), avail = H - covTop(), y = new Map(), h = new Map(), n = S.tracks.length;
  const covBase = n > 1 ? Math.max(14, Math.min(P.coverage.height, Math.round(avail / n * 0.3))) : P.coverage.height;
  const readsShown = T => SHOW.bam && !T.hideReads;
  let fixed = 0, flex = 0;
  for (const o of items) {
    if (o.covOf) { if (readsShown(o.covOf)) fixed += covBase + 6; else flex++; }
    else if (o.bam) { if (o.hideReads) fixed += LABEL_H + 4; else flex++; }
    else fixed += annHeight(o) + 2;
  }
  const minH = Math.max(40, P.trackMinHeight - covBase - 6);
  const slot = flex ? Math.max((avail - fixed) / flex, minH) : 0;
  let at = 0;
  for (const o of items) {
    const hh = o.covOf ? (readsShown(o.covOf) ? covBase + 6 : Math.min(400, Math.max(covBase + 6, slot))) : o.bam ? (o.hideReads ? LABEL_H + 4 : slot) : annHeight(o) + 2;
    y.set(o, at); h.set(o, hh); at += hh;
  }
  return { items, y, h, slot, covBase, total: Math.max(at, n ? 0 : avail), first: items[0], last: items[items.length - 1] };
}
function trackSlot() { return stackLayout().slot; }
function tracksHeight() { return stackLayout().total; }
function clampVScroll() { S.vscroll = Math.max(0, Math.min(tracksHeight() - (H - covTop()), S.vscroll || 0)); }
function vscrollBy(d) { const v = S.vscroll || 0; S.vscroll = v + d; clampVScroll(); if (S.vscroll !== v) draw(); return S.vscroll - v; }
// The geometry of sample i: its coverage [covTop, covTop + covH) and its reads [readsTop, bottom);
// y0 / end span both. A part not shown has no room (covH 0; noReads with no label when the BAM switch
// is off). covAlone: the coverage is not right above its reads, so it names its sample.
function trackGeom(i) {
  const L = stackLayout(), T = S.tracks[i], top = covTop() - (S.vscroll || 0), c = T && T._cov, NO = -1e6;
  const hasC = !!c && L.y.has(c), hasR = !!T && L.y.has(T);
  const k = L.items.indexOf(T), afterOwnCov = k > 0 && L.items[k - 1] === c;
  let cT = NO, covH = 0, readsTop = NO, bottom = NO;
  if (hasC) { const y = top + L.y.get(c), gap = L.first !== c ? 3 : 0; cT = y + gap; covH = L.h.get(c) - 6 - gap; }
  if (hasR) {
    const y = top + L.y.get(T); readsTop = y + (afterOwnCov || L.first === T ? 0 : 3);
    bottom = T.hideReads ? readsTop + LABEL_H : Math.max(readsTop, y + L.h.get(T) - (L.last !== T ? 4 : 0));
  }
  const tops = [hasC && cT, hasR && readsTop].filter(v => v !== false), ends = [hasC && cT + covH + 6, hasR && bottom].filter(v => v !== false);
  const y0 = tops.length ? Math.min(...tops) : top + L.total, end = ends.length ? Math.max(...ends) : y0;
  // every sample, also a single one, is named in a small label at the top of its reads (it may cover
  // a row or two), with its switches and × on the right; there is no separate header row
  return { y0, end, lbl: hasR, covTop: cT, covH, readsTop, bottom, noReads: !hasR || !!T.hideReads, covAlone: hasC && (!hasR || T.hideReads || L.items[L.items.indexOf(c) + 1] !== T), sepCov: hasC && L.first !== c, sepReads: hasR && !afterOwnCov && L.first !== T };
}
const inCovY = (g, y) => g.covH > 0 && y >= g.covTop && y < g.covTop + g.covH + 4;
const inReadsY = (g, y) => g.lbl && y >= g.readsTop && y < g.bottom;
function trackAtY(y) { for (let i = 0; i < S.tracks.length; i++) { const g = trackGeom(i); if (inCovY(g, y) || inReadsY(g, y)) return i; } return -1; }

// ======================= Colors (from CSS tokens) =======================
let COL = {};
function hexToRgb(h) {
  h = h.trim();
  if (h.startsWith('rgb')) { const m = h.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2]]; }
  if (h[0] === '#') { if (h.length === 4) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3]; return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
  return [128, 128, 128];
}
function readColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = n => cs.getPropertyValue(n).trim();
  COL = {
    css: { bg: g('--bg'), fg: g('--fg'), muted: g('--muted'), line: g('--line'), cov: g('--cov'), accent: g('--accent'), panel: g('--panel'), gene: g('--gene'), geneClin: g('--gene-clin') },
    read: hexToRgb(g('--read')), fwd: hexToRgb(g('--read-fwd')), rev: hexToRgb(g('--read-rev')),
    del: hexToRgb(g('--del')), skip: hexToRgb(g('--muted')), ins: hexToRgb(g('--ins')), clip: hexToRgb(g('--clip')),
    big: hexToRgb(g('--pair-large')), small: hexToRgb(g('--pair-small')), rf: hexToRgb(g('--pair-rf')), ff: hexToRgb(g('--pair-ff')), mu: hexToRgb(g('--pair-unmapped')),
    base: { 65: hexToRgb(g('--base-a')), 67: hexToRgb(g('--base-c')), 71: hexToRgb(g('--base-g')), 84: hexToRgb(g('--base-t')), 78: hexToRgb(g('--muted')) },
    cat: [1, 2, 3, 4, 5, 6, 7, 8].map(i => hexToRgb(g('--cat-' + i))),
    link: hexToRgb(g('--muted')), overlap: hexToRgb(g('--fg')),
  };
  COL.baseCss = { 65: g('--base-a'), 67: g('--base-c'), 71: g('--base-g'), 84: g('--base-t'), 78: g('--muted') };
}

// ======================= WebGL =======================
// Transparency is ordinary alpha blending, done exactly: the canvas holds premultiplied colors, so a
// read at opacity a shows as its color × a + whatever is under it × (1 − a), the page background
// included (never lighter than the background, never double-counted).
const gl = glCanvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, alpha: true });
const GL = {};
function initGL() {
  if (!gl) return false;
  const vs = `#version 300 es
  precision highp float;
  layout(location=0) in vec2 a_corner;
  layout(location=1) in vec4 a_x;      // x0, x1, row, grp
  layout(location=2) in vec3 a_y;      // yA, yB, minpx
  layout(location=3) in vec4 a_color;
  uniform float u_viewInt, u_viewFrac, u_bpPerPx, u_rowH, u_gap, u_grpGap, u_scroll, u_top, u_mmFade, u_dpr, u_arrows;
  uniform vec2 u_size;
  out vec4 v_color;
  out vec3 v_box;   // outlined bodies: position inside the box (px), and the box height
  out vec2 v_out;   // outlined bodies: box width (px), outline opacity (0: no outline)
  void main() {
    // minpx < 0: an isolated mismatch that fades when zoomed out; 10..11: a body with an outline whose
    // opacity is the fraction (pale reads, see bodyCode)
    bool outl = a_y.z >= 9.5 && a_y.z < 499.0;
    float minpx = outl ? 1.0 : abs(a_y.z);
    v_out = vec2(0.0); v_box = vec3(0.0);
    float fade = a_y.z < 0.0 ? clamp(u_mmFade / u_bpPerPx, 0.0, 1.0) : 1.0;
    // positions are whole numbers relative to the window start; the view start comes as a whole part
    // and a fraction, so the subtraction stays exact in 32-bit floats even far into a large window
    float px0 = ((a_x.x - u_viewInt) - u_viewFrac) / u_bpPerPx;
    float px1 = ((a_x.y - u_viewInt) - u_viewFrac) / u_bpPerPx;
    float h = max(u_rowH - u_gap, 1.0);
    float y0 = u_top + a_x.z * u_rowH + a_x.w * u_grpGap - u_scroll;
    float ya = y0 + h * a_y.x, yb = y0 + h * a_y.y;
    // snap to whole device pixels: a thin line (a pair link, a deletion) keeps the same thickness
    // wherever scrolling puts it, instead of covering one pixel row at one offset and two at another
    float th = max(max(1.0, floor(u_dpr)), floor((yb - ya) * u_dpr + 0.5));
    ya = floor((ya + yb) * 0.5 * u_dpr - th * 0.5 + 0.5) / u_dpr; yb = ya + th / u_dpr;
    float x, y;
    if (a_y.z >= 499.0) {
      // strand arrow, as in IGV: a corner cut off the read's 3' end in the background color, so the
      // end comes to a point. 500/501: right end (forward read), top/bottom corner; 502/503: left end.
      // x0, x1: the read's extent; the cut is at most half the row high and a quarter of the read long.
      float code = a_y.z - 500.0, right = code < 1.5 ? 1.0 : 0.0, bottom = mod(code, 2.0);
      float w = min(h * 0.45, (px1 - px0) * 0.25);
      float e = right > 0.5 ? px1 : px0, dir = right > 0.5 ? -1.0 : 1.0;
      float edge = bottom > 0.5 ? yb : ya, mid = (ya + yb) * 0.5;
      if (w < 1.5 || h < 4.0 || u_arrows < 0.5) w = 0.0; // zoomed out (see u_arrows): plain rectangles
      // triangle (e + dir*w, edge), (e, edge), (e, mid); the 4th corner repeats the 3rd
      x = a_corner.y > 0.5 ? e : (a_corner.x < 0.5 ? e + dir * w : e);
      y = a_corner.y > 0.5 ? mid : edge;
      // the cut edge of an outlined read gets its outline: distance to it from the right-angle corner
      float hh = abs(mid - edge), alt = w * hh / max(sqrt(w * w + hh * hh), 1e-3);
      bool corner = a_corner.y < 0.5 && a_corner.x > 0.5;
      v_box = vec3(corner ? 1.0 : 0.0, alt, -1.0); v_out = vec2(0.0, a_color.a);
    } else {
      if (px1 - px0 < minpx) { float c = (px0 + px1) * 0.5; px0 = c - minpx * 0.5; px1 = c + minpx * 0.5; }
      x = mix(px0, px1, a_corner.x); y = mix(ya, yb, a_corner.y);
      if (outl) { v_box = vec3((x - px0), (y - ya), yb - ya); v_out = vec2(px1 - px0, fract(a_y.z)); }
    }
    gl_Position = vec4(x / u_size.x * 2.0 - 1.0, 1.0 - y / u_size.y * 2.0, 0.0, 1.0);
    v_color = vec4(a_color.rgb, a_color.a * fade);
  }`;
  const fs = `#version 300 es
  precision mediump float;
  in vec4 v_color; in vec3 v_box; in vec2 v_out; out vec4 o;
  uniform highp float u_dpr;
  uniform vec3 u_bg, u_outline;
  void main() {
    o = v_color;
    if (v_box.z < -0.5) {
      // strand arrow: the cut-off corner in the background color; on an outlined read a line along the cut
      bool line = v_box.x * v_box.y < 1.0 / u_dpr;
      o = vec4(line ? u_outline : u_bg, 1.0);
    } else if (v_out.y > 0.0) {
      // one device pixel at the edges of the box at the outline's opacity (thin rows: a mix of both)
      float e = 1.0 / u_dpr, h = v_box.z, w = v_out.x;
      // the fill is the read's color over the background at its opacity (never lighter than the
      // background) at every scale. The outline on the sides that are 3 device pixels or more apart:
      // a read narrower than that keeps only its top and bottom lines, a thinner row only the sides;
      // a box too small for any keeps its fill, at least faintly
      bool sx = w * u_dpr >= 3.0, sy = h * u_dpr >= 3.0;
      bool ex = sx && (v_box.x < e || v_box.x > w - e), ey = sy && (v_box.y < e || v_box.y > h - e);
      if (ex || ey) o = vec4(u_outline, 1.0);
      else if (!sx && !sy) o = vec4(v_color.rgb, max(v_color.a, 0.35));
    }
  }`;
  const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  GL.prog = prog;
  GL.u = {}; for (const n of ['u_viewInt', 'u_viewFrac', 'u_bpPerPx', 'u_rowH', 'u_gap', 'u_grpGap', 'u_scroll', 'u_top', 'u_size', 'u_mmFade', 'u_dpr', 'u_arrows', 'u_bg', 'u_outline']) GL.u[n] = gl.getUniformLocation(prog, n);
  GL.quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, GL.quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  Object.assign(GL, makeVao());
  gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return true;
}
// One vertex array + instance buffers; each track has its own.
function makeVao() {
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, GL.quad);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const fbuf = gl.createBuffer(), cbuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, fbuf);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 0); gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 28, 16); gl.vertexAttribDivisor(2, 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, cbuf);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 0, 0); gl.vertexAttribDivisor(3, 1);
  gl.bindVertexArray(null);
  return { vao, fbuf, cbuf, n: 0 };
}
function freeVao(o) { if (!GL_OK || !o.vao) return; gl.deleteVertexArray(o.vao); gl.deleteBuffer(o.fbuf); gl.deleteBuffer(o.cbuf); o.vao = null; }
const GL_OK = (() => { try { return initGL(); } catch (e) { console.error(e); return false; } })();
// Which GPU path the browser uses: a software renderer is the usual cause of slow frames.
const GL_RENDERER = (() => { if (!GL_OK) return ''; try { const d = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); } catch (e) { return ''; } })();
const GL_SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render|software|microsoft basic/i.test(GL_RENDERER);
// Drivers compile shaders lazily on the first draw, which can freeze one frame for hundreds of ms.
// Draw one invisible instance during start-up so that cost is paid before any data arrives.
function warmUpGL() {
  if (!GL_OK) return;
  gl.bindBuffer(gl.ARRAY_BUFFER, GL.fbuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 0, 0, 0, 1, 1]), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, GL.cbuf); gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array([0, 0, 0, 0]), gl.STATIC_DRAW);
  gl.useProgram(GL.prog); gl.bindVertexArray(GL.vao);
  gl.uniform2f(GL.u.u_size, 1, 1); gl.uniform1f(GL.u.u_bpPerPx, 1); gl.uniform1f(GL.u.u_rowH, 1); gl.uniform1f(GL.u.u_dpr, 1);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
}

// ======================= Instance buffer =======================
// Sized once from a count of what will go in (long reads give millions of instances: growing by
// copying, and a property lookup per value, cost seconds there); grows only if the count was short.
class InstBuf {
  constructor(cap) { this.f = new Float32Array(cap * 7); this.c = new Uint8Array(cap * 4); this.n = 0; this.cap = cap; }
  grow() { this.cap *= 2; const f = new Float32Array(this.cap * 7); f.set(this.f); this.f = f; const c = new Uint8Array(this.cap * 4); c.set(this.c); this.c = c; }
  add(x0, x1, row, grp, yA, yB, minpx, rgb, a) {
    if (this.n >= this.cap) this.grow();
    const f = this.f, c = this.c, n = this.n, i = n * 7, j = n * 4;
    f[i] = x0; f[i + 1] = x1; f[i + 2] = row; f[i + 3] = grp; f[i + 4] = yA; f[i + 5] = yB; f[i + 6] = minpx;
    c[j] = rgb[0]; c[j + 1] = rgb[1]; c[j + 2] = rgb[2]; c[j + 3] = (a * 255 + 0.5) | 0;
    this.n = n + 1;
  }
}

// ======================= Derived data =======================
// Opacity of a read body by its mapping quality (the transparency setting at MQ ≤ low, opaque from high).
// Only the body: mismatches, insertions and clips keep their own colors (base quality alone pales them).
function mapqAlpha(m) {
  const { low, high } = P.mapqAlpha, minAlpha = 1 - P.mapqAlpha.transparency;
  if (high <= low) return m >= high ? 1 : minAlpha;
  const t = Math.min(1, Math.max(0, (m - low) / (high - low)));
  return minAlpha + (1 - minAlpha) * t;
}
// Bodies paler than this get an outline in the read's color, so a faint (or empty) read still shows
// where it lies; instance code 10 + the outline's opacity (see the shader).
// Every read body has a thin outline of one pale gray (u_outline), whatever its MAPQ, so a pale or
// empty read still shows where it lies; instance code 10 (see the shader). Pointed 3' ends from
// ARROW_BP wide and closer.
const ARROW_BP = 5000, BODY_CODE = 10.5, OUTLINE_MIX = 0.3; // outline: 30% of the way from background to text color
const bodyCode = () => BODY_CODE;
function qualAlpha(q) { if (!P.baseQualityShading || q === 255) return 1; if (q < 5) return 0.2; if (q < 20) return 0.2 + 0.8 * (q - 5) / 15; return 1; }
function hashStr(s) { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

function readColor(rec, T) {
  switch (P.colorBy) {
    case 'strand': return rec.flag & F_REV ? COL.rev : COL.fwd;
    case 'fpStrand': return fpRev(rec) ? COL.rev : COL.fwd;
    case 'tag': { const v = recTags(rec)[P.colorTag]; return v === undefined ? COL.read : COL.cat[hashStr(v) % 8]; }
    case 'pair': {
      const o = pairOrientation(rec), ins = T.data.insert;
      if (o === 'other') return COL.cat[(rec.mateRef >>> 0) % 8];
      if (o === 'mateUnmapped') return COL.mu;
      if (o === 'RF') return COL.rf;
      if (o === 'FF' || o === 'RR') return COL.ff;
      if (o === 'FR') { const t = Math.abs(rec.tlen); if (t > ins.hi) return COL.big; if (t && t < ins.lo) return COL.small; }
      return COL.read;
    }
    default: return COL.read;
  }
}

// The strand of the first read of the pair, the same for both mates (strand-specific RNA-seq
// libraries): a first read's own strand, a second read's mate's strand; an unpaired read's own.
function fpRev(rec) { return (rec.flag & F_PAIRED) && (rec.flag & F_R2) && !(rec.flag & F_R1) ? !!(rec.flag & F_MREV) : !!(rec.flag & F_REV); }
function groupKey(rec) {
  switch (P.groupBy) {
    case 'strand': return rec.flag & F_REV ? t('g.rev') : t('g.fwd');
    case 'fpStrand': return fpRev(rec) ? t('g.fpRev') : t('g.fpFwd');
    case 'firstOfPair': return rec.flag & F_R1 ? t('g.first') : rec.flag & F_R2 ? t('g.second') : t('g.unpaired');
    case 'pair': { const o = pairOrientation(rec); return { FR: t('g.FR'), RF: 'RF', FF: 'FF', RR: 'RR', other: t('g.other'), mateUnmapped: t('g.mateUnmapped'), unpaired: t('g.unpaired') }[o]; }
    case 'tag': { const v = recTags(rec)[P.groupTag]; return v === undefined ? t('g.tagNone', { tag: P.groupTag }) : P.groupTag + ': ' + v; }
    default: return '';
  }
}

// Reads in a layout item: the item itself, or both mates of a pair unit.
function readsOf(it) { return it.reads || [it]; }
function refAtFactory() { const ref = S.data.ref; return p => ref.at(p); }
// Soft-clipped bases that differ from the reference (all of them where the reference is unknown).
function clipMismatches(rec) {
  if (rec._clipMM) return rec._clipMM;
  const out = [], [L, R] = clipLens(rec), ref = S.data.ref;
  const add = (pos, qi) => { const b = readBaseAt(rec, qi), rb = ref.at(pos); if (b !== 78 && b !== rb) out.push({ pos, b, q: rec.qual[qi] }); };
  for (let i = 0; i < L; i++) add(rec.pos - L + i, i);
  for (let i = 0; i < R; i++) add(rec.end + i, rec.lseq - R + i);
  return (rec._clipMM = out);
}
function feats(rec) { if (!rec.feats) rec.feats = computeFeatures(rec, refAtFactory()); return rec.feats; }

// Rebuilds every panel (a setting changed); rebuildPanel only the current one (its data arrived).
function rebuild() { const t0 = performance.now(); forEachPanel(rebuildPanel); S.stats.buildMs = performance.now() - t0; }
function rebuildPanel() {
  const t0 = performance.now();
  for (const T of S.tracks) rebuildTrack(T);
  S.stats.buildMs = performance.now() - t0;
  S.tracks.forEach(clampTrackScroll);
}
// The rows to build for a track at its scroll: the visible ones and a screenful above and below.
function rowsWanted(T, nGroups) {
  const i = S.tracks.indexOf(T), g = trackGeom(Math.max(0, i)), H = Math.max(1, g.bottom - g.readsTop), rh = Math.max(0.5, P.readHeight);
  const vis = Math.ceil(H / rh) + 1, sc = T.scroll || 0;
  return [Math.floor((sc - nGroups * groupGap()) / rh) - vis, Math.ceil((sc + H) / rh) + vis];
}
// true when the rows now in view go past what was built
function rowsBuiltFor(T, i) {
  if (!T.shown || !T.built) return true;
  const g = trackGeom(i), H = Math.max(1, g.bottom - g.readsTop), rh = Math.max(0.5, P.readHeight), sc = T.scroll || 0;
  const a = Math.floor((sc - T.shown.groups.length * groupGap()) / rh), b = Math.ceil((sc + H) / rh);
  return a >= T.built[0] && b <= T.built[1];
}
// Rebuild of one track: layout → sort → instances. Filters and downsampling acted while loading.
function rebuildTrack(T) {
  const d = S.data, td = T.data;
  if (!d || !td) { T.shown = null; T.n = 0; return; }
  // reads are already filtered (and downsampled) while loading; coverage came with them
  let reads = td.reads;
  let sampled = reads.length < td.total;
  if (reads.length > P.maxReads) { // safety cap; the choice depends on each read alone, not on its neighbours
    const keep = Math.floor(4294967296 * P.maxReads / reads.length);
    reads = reads.filter(r => hashStr(readKey(r)) < keep); sampled = true;
  }
  const cov = td.cov;
  // Stable layout: rows are kept while nothing that decides placement changes (see ReadLayout).
  const sorting = P.sortBy !== 'start' && S.sortPos != null;
  const sig = JSON.stringify([T.id, S.view.refId, P.groupBy, P.groupTag, P.sortBy, sorting ? S.sortPos : null, P.filters, P.downsample, LANG, P.viewPairs, P.viewPairs ? P.pairs.maxSpan : 0, !!P.showSoftClips]);
  if (!T.layout || T.layout.sig !== sig) T.layout = new ReadLayout(sig, 2);
  // Layout items: reads, or in pair view units holding both mates ({ key, pos, end, reads, mate }).
  // With soft clips shown, items span the clipped bases too, so the layout leaves room for them.
  const clips = !!P.showSoftClips, units = P.viewPairs || clips;
  const items = P.viewPairs ? pairUnits(reads, P.pairs.maxSpan, clips)
    : clips ? reads.map(r => { const [a, b] = readExtent(r, true); return { key: readKey(r), pos: a, end: b, reads: [r], mate: null }; }).sort((x, y) => x.pos - y.pos || (x.key < y.key ? -1 : 1))
    : reads;
  const keyOf = units ? (u => u.key) : readKey, firstRead = units ? (u => u.reads[0]) : (r => r);
  let prio = null;
  if (sorting) {
    const k = sortKeyFactory(S.sortPos), p0 = S.sortPos;
    prio = { pos: p0, key: units ? (u => { const r = u.reads.find(x => x.pos <= p0 && x.end > p0); return r ? k(r) : [7, 0]; }) : k };
  }
  const { groups, totalRows: rowCursor } = T.layout.update(items, it => groupKey(firstRead(it)), prio, keyOf);
  // instances: bodies → lines → features on top
  // Instances only for the rows near the visible ones (a screen above and below): long reads that all
  // overlap stack thousands of rows deep, of which a screenful is seen; render rebuilds when the
  // scroll leaves this range (see rowsBuiltFor).
  const [r0, r1] = rowsWanted(T, groups.length);
  T.built = [r0, r1];
  const bodies = [], marks = [], links = [];
  groups.forEach((g, gi) => g.rows.forEach((row, ri) => {
    const R = g.start + ri;
    if (R < r0 || R > r1) return;
    for (const it of row) {
      for (const rec of readsOf(it)) bodies.push([rec, R, gi]);
      if (it.reads && (it.reads.length === 2 || it.mate)) links.push([it, R, gi]);
    }
  }));
  // how many instances: per read its blocks, deletion / skip marks, features, clips and two arrows
  let need = links.length * 2 + 16;
  for (const [rec] of bodies) {
    let gaps = 0; for (const c of rec.cigar) { const op = c & 15; if (op === 2 || op === 3) gaps++; }
    need += 2 * gaps + 1 + feats(rec).length + 4;
  }
  const ib = new InstBuf(need);
  // pair view: a line between mates (to the mate's place when it is not loaded); overlap of mates shaded
  for (const [u, R, gi] of links) {
    // the line between mates: one gray, whatever the reads' colors and MAPQ
    if (u.reads.length === 2) {
      const [l, r] = u.reads[0].pos <= u.reads[1].pos ? u.reads : [u.reads[1], u.reads[0]];
      if (r.pos > l.end) ib.add(l.end - d.start, r.pos - d.start, R, gi, 0.47, 0.53, 0, COL.link, 1);
    } else if (u.mate) {
      const r = u.reads[0], [m0, m1] = u.mate;
      if (m0 >= r.end) ib.add(r.end - d.start, m0 - d.start, R, gi, 0.47, 0.53, 0, COL.link, 1);
      else if (m1 <= r.pos) ib.add(m1 - d.start, r.pos - d.start, R, gi, 0.47, 0.53, 0, COL.link, 1);
    }
  }
  for (const [rec, R, gi] of bodies) {
    const col = readColor(rec, T), a = mapqAlpha(rec.mapq), bc = bodyCode(a);
    // bodies per aligned block, broken at D/N
    let r = rec.pos, segStart = rec.pos;
    for (const c of rec.cigar) {
      const op = c & 15, n = c >>> 4;
      if (op === 0 || op === 7 || op === 8) r += n;
      else if (op === 2 || op === 3) {
        if (r > segStart) ib.add(segStart - d.start, r - d.start, R, gi, 0, 1, bc, col, a);
        marks.push([op === 2 ? 2 : 3, r, r + n, R, gi, 1]); // deletion / splice lines: full strength at any MAPQ
        r += n; segStart = r;
      }
    }
    if (r > segStart) ib.add(segStart - d.start, r - d.start, R, gi, 0, 1, bc, col, a);
    if (P.showSoftClips) { // clipped bases: the read's own color, a little thinner so the clip boundary shows
      const [L, Rc] = clipLens(rec);
      if (L) ib.add(rec.pos - L - d.start, rec.pos - d.start, R, gi, 0.12, 0.88, bc, col, a);
      if (Rc) ib.add(rec.end - d.start, rec.end + Rc - d.start, R, gi, 0.12, 0.88, bc, col, a);
    }
  }
  for (const [t, x0, x1, R, gi, a] of marks) ib.add(x0 - d.start, x1 - d.start, R, gi, t === 2 ? 0.44 : 0.48, t === 2 ? 0.56 : 0.52, 0, t === 2 ? COL.del : COL.skip, a);
  for (const [rec, R, gi] of bodies) {
    for (const f of feats(rec)) {
      if (f.t === 0) ib.add(f.pos - d.start, f.pos + 1 - d.start, R, gi, 0, 1, flaggedPos(cov, d, f.pos) ? 1 : -1, COL.base[f.b] || COL.base[78], qualAlpha(f.q));
      else if (f.t === 1) ib.add(f.pos - d.start, f.pos - d.start, R, gi, -0.08, 1.08, 2, COL.ins, 1);
      else if ((f.t === 4 || f.t === 5) && !P.showSoftClips && f.len >= 1) ib.add(f.pos - d.start, f.pos - d.start, R, gi, 0, 1, 1.5, COL.clip, 1);
    }
    if (P.showSoftClips) for (const m of clipMismatches(rec)) ib.add(m.pos - d.start, m.pos + 1 - d.start, R, gi, 0.1, 0.9, -1, COL.base[m.b] || COL.base[78], qualAlpha(m.q));
  }
  for (const [u, R, gi] of links) {
    if (u.reads.length !== 2) continue;
    const [p, q] = u.reads, o0 = Math.max(p.pos, q.pos), o1 = Math.min(p.end, q.end);
    if (o1 > o0) ib.add(o0 - d.start, o1 - d.start, R, gi, 0, 1, 1, COL.overlap, 0.22);
  }
  // strand arrows last: the 3' end of every read is cut to a point (seen when the row is tall enough
  // and the view narrow enough, see ARROW_BP); the color is the read's, for the outline along the cut
  // of a pale read (alpha: that outline's opacity, 0 for solid reads), the cut itself is background
  for (const [rec, R, gi] of bodies) {
    const [e0, e1] = readExtent(rec, P.showSoftClips), c = rec.flag & F_REV ? 502 : 500;
    ib.add(e0 - d.start, e1 - d.start, R, gi, 0, 1, c, COL.base[78], 1);
    ib.add(e0 - d.start, e1 - d.start, R, gi, 0, 1, c + 1, COL.base[78], 1);
  }
  T.shown = { reads, cov, groups, totalRows: rowCursor, sampled, total: td.total };
  if (GL_OK) {
    if (!T.vao) Object.assign(T, makeVao());
    gl.bindBuffer(gl.ARRAY_BUFFER, T.fbuf); gl.bufferData(gl.ARRAY_BUFFER, ib.f.subarray(0, ib.n * 7), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, T.cbuf); gl.bufferData(gl.ARRAY_BUFFER, ib.c.subarray(0, ib.n * 4), gl.STATIC_DRAW);
    T.n = ib.n;
  }
}

// A position where non-reference alleles pass the threshold (same rule as the coverage highlight).
const CNT = new Uint32Array(6), CNT2 = new Uint32Array(6);
function flaggedPos(cov, d, pos) {
  if (cov.depthOnly) return false;
  const refc = d.ref.at(pos); if (!refc) return false;
  const c = cov.counts(pos, CNT), t = c[0] + c[1] + c[2] + c[3] + c[4]; if (t < 2) return false;
  const ri = { 65: 0, 67: 1, 71: 2, 84: 3 }[refc]; if (ri === undefined) return false;
  return (t - c[ri]) / t >= P.coverage.alleleThreshold;
}

// Sort key of a read at a position; smaller goes higher.
function sortKeyFactory(pos) {
  const rb = refAtFactory()(pos);
  return rec => {
    switch (P.sortBy) {
      case 'base': { const b = baseAtRefPos(rec, pos); if (!b) return [8, 0]; if (b === 45) return [2, 0]; return b === rb ? [3, 0] : [1, b]; }
      case 'mapq': return [1, -rec.mapq];
      case 'strand': return [1, rec.flag & F_REV ? 1 : 0];
      case 'insert': return [1, -Math.abs(rec.tlen)];
    }
    return [1, 0];
  };
}

// ======================= View =======================
// Coordinates come from the reference when one is loaded, otherwise from the BAM header.
// S.contigs: [{ name, len }]; per track T.map[viewContig] = BAM ref id or -1; T.back[bamRef] = view contig or -1.
function refLen() { return S.contigs ? S.contigs[S.view.refId].len : 0; }
function contigId(name) {
  if (!S.contigs) return -1;
  if (!S._ck) { S._ck = new Map(); S.contigs.forEach((c, i) => { for (const k of contigKeys(c.name)) if (!S._ck.has(k)) S._ck.set(k, i); }); }
  for (const k of contigKeys(name)) if (S._ck.has(k)) return S._ck.get(k);
  return -1;
}
function viewEnd() { return S.view.start + W * S.view.bpPerPx; }
function viewCenter() { return S.view.start + W * S.view.bpPerPx / 2; }
function clampView() {
  const L = refLen(); if (!L || !W) return;
  const minBpp = 1 / 48, maxBpp = Math.max(minBpp, L / W);
  S.view.bpPerPx = Math.min(maxBpp, Math.max(minBpp, S.view.bpPerPx));
  const span = W * S.view.bpPerPx;
  S.view.start = Math.min(L - span * 0.5, Math.max(-span * 0.5, S.view.start));
}
// Without groups the scroll range follows the rows the visible part uses, so a deep spot off screen
// does not leave empty space under a coverage dip. With groups their offsets stay fixed.
function contentHeight(T) {
  const sh = T.shown; if (!sh) return 0;
  if (sh.groups.length === 1) return rowsInUse(sh.groups[0], S.view.start, viewEnd()) * P.readHeight;
  return sh.totalRows * P.readHeight + sh.groups.length * groupGap();
}
function clampTrackScroll(T, i) { const g = trackGeom(i), maxS = Math.max(0, contentHeight(T) - (g.bottom - g.readsTop) + 24); T.scroll = Math.min(maxS, Math.max(0, T.scroll || 0)); }
function clampScroll() { forEachPanel(() => S.tracks.forEach(clampTrackScroll)); }
function goto(refId, start, end) {
  S.view.refId = refId;
  const span = Math.max(20, end - start);
  S.view.bpPerPx = span / Math.max(1, W);
  S.view.start = start;
  clampView(); for (const T of S.tracks) T.scroll = 0; requestLoad(); draw(); syncLocus();
}
function zoomAt(px, factor) {
  const bp = S.view.start + px * S.view.bpPerPx;
  S.view.bpPerPx *= factor; clampView();
  S.view.start = bp - px * S.view.bpPerPx; clampView();
  requestLoad(); draw(); syncLocus();
}
function pan(dpx) { S.view.start += dpx * S.view.bpPerPx; clampView(); requestLoad(); draw(); syncLocus(); }

// ======================= Workers =======================
// Samples are read in Web Workers made from the core script's own text (see the end of core.js):
// several samples inflate in parallel and the page stays responsive. Where workers cannot start
// (a page policy, an old browser) everything runs on the page as before.
const POOL = { workers: [], next: 0, seq: 0, wait: new Map(), ok: null, url: null };
// A worker that does not answer in time is stopped and replaced: a stuck decoder never hangs CGV,
// and the page does not retry the same data itself (that would freeze it instead).
const WORKER_TIMEOUT = { open: 30000, fetch: 60000 };
function makeWorker() {
  const w = new Worker(POOL.url);
  w.onmessage = e => {
    if (e.data.op === 'ref') { answerRef(w, e.data); return; } // a CRAM in the worker needs reference bases
    const x = POOL.wait.get(e.data.id); if (x) { POOL.wait.delete(e.data.id); clearTimeout(x.timer); x.cb(e.data); }
  };
  w.onerror = () => failWorker(w, 'worker');
  if (PAGE_ORIGIN) w.postMessage({ op: 'origin', origin: PAGE_ORIGIN }); // a blob: worker does not know the page's origin
  return w;
}
// Ends every call waiting on worker w with an error, and puts a fresh worker in its place.
function failWorker(w, code, ms) {
  diag('worker', `${code} after ${Math.round((ms || 0) / 1000)} s: restarted`);
  for (const [id, x] of POOL.wait) if (x.w === w) { POOL.wait.delete(id); clearTimeout(x.timer); x.cb({ ok: false, err: { code, vars: { s: Math.round((ms || 0) / 1000) }, message: 'worker ' + code } }); }
  const i = POOL.workers.indexOf(w); if (i < 0) return;
  try { w.terminate(); } catch (e) { /* already gone */ }
  try { POOL.workers[i] = makeWorker(); } catch (e) { POOL.workers.splice(i, 1); }
  // tracks that used it open their file again in a new worker before their next read
  for (const T of S.tracks) { if (T.worker === w) { T.worker = null; T.reattach = true; } if (T.helpers) T.helpers.delete(w); }
}
function workerPool() {
  if (POOL.ok !== null) return POOL.ok && POOL.workers.length > 0;
  try {
    const code = $('cgv-core') && $('cgv-core').textContent;
    if (!code || typeof Worker === 'undefined') throw new Error('no worker');
    POOL.url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const n = Math.max(1, Math.min(6, navigator.hardwareConcurrency || 4));
    for (let i = 0; i < n; i++) POOL.workers.push(makeWorker());
    POOL.ok = true;
  } catch (e) { POOL.ok = false; }
  return POOL.ok;
}
function callWorker(w, msg) {
  return new Promise((resolve, reject) => {
    const id = ++POOL.seq;
    const cb = m => m.ok ? resolve(m) : reject(Object.assign(new CgvError(m.err.code || 'worker', m.err.vars), m.err.code ? {} : { message: m.err.message }));
    const ms = WORKER_TIMEOUT[msg.op] || WORKER_TIMEOUT.fetch, timer = setTimeout(() => failWorker(w, 'workerTimeout', ms), ms);
    POOL.wait.set(id, { cb, w, timer });
    w.postMessage(Object.assign({ id }, msg));
  });
}
// Reference bases for a CRAM decoded in a worker, from the page's reference and contig matching.
async function answerRef(w, m) {
  const T = S.tracks.find(x => x.id === m.key);
  let bases = null;
  try { bases = T && T.bam.refProvider ? await T.bam.refProvider(m.refId, m.a, m.b) : null; } catch (e) { bases = null; }
  w.postMessage({ op: 'refResult', rid: m.rid, bases }, bases && bases.buffer && bases.byteOffset === 0 && bases.byteLength === bases.buffer.byteLength ? [bases.buffer] : []);
}
const srcDesc = s => s instanceof UrlSource ? { url: s.url, headers: s.headers } : { blob: s.blob, name: s.name };
// Gives a track its worker; on any failure the track simply reads on the page.
async function attachWorker(T) {
  if (!workerPool()) return;
  const w = POOL.workers[POOL.next++ % POOL.workers.length];
  try { await callWorker(w, { op: 'open', key: T.id, cram: !!T.bam.isCram, bam: srcDesc(T.bam.src), bai: srcDesc(T.bam.baiSrc) }); T.worker = w; }
  catch (e) { T.worker = null; }
}
// One read at a time per sample, and per panel only the newest waits: a worker answers in order, so
// reads for views already left behind (fast panning and zooming) would queue up in it and make the
// newest wait — past the time limit, which then restarts the worker. A request replaced by a newer
// one for the same panel ends with 'superseded', which the panel ignores (its load token moved on).
function trackFetch(T, br, ls, le, opts, slot) {
  const pn = slot || CUR; // slot: what a newer request replaces (the panel; a one-off read passes its own)
  if (!T.fq) T.fq = { busy: false, wait: new Map() };
  const q = T.fq, old = q.wait.get(pn);
  if (old) old.reject(new CgvError('superseded'));
  // the read in progress is for a view this panel has left: stop it if it is a long one (a wide
  // window, over 2 s so far: shorter ones are cheaper to finish than a restart) and its worker serves
  // nobody else at the moment — the new view need not wait for it
  if (q.cur && q.cur.pn === pn && performance.now() - q.cur.t0 > 2000 && T.worker) {
    const ws = q.cur.ws || [T.worker], busy = new Map();
    for (const x of POOL.wait.values()) busy.set(x.w, (busy.get(x.w) || 0) + 1);
    if (ws.every(w => (busy.get(w) || 0) <= 1)) for (const w of ws) if (busy.get(w)) failWorker(w, 'superseded', performance.now() - q.cur.t0);
  }
  return new Promise((resolve, reject) => {
    q.wait.set(pn, { resolve, reject, args: [br, ls, le, opts] });
    pumpFetch(T);
  });
}
function pumpFetch(T) {
  const q = T.fq; if (q.busy || !q.wait.size) return;
  const [pn, job] = q.wait.entries().next().value; q.wait.delete(pn);
  q.cur = { pn, t0: performance.now() };
  const where = pn.view && S.contigs && S.contigs[pn.view.refId] ? S.contigs[pn.view.refId].name + ':' : '';
  q.busy = true;
  const t0 = performance.now();
  fetchNow(T, ...job.args).then(r => { diag('load', `${T.name} ${where}${job.args[1]}-${job.args[2]} ${r.reads.length} reads ${Math.round(performance.now() - t0)} ms`); job.resolve(r); },
    e => { diag('load', `${T.name} failed after ${Math.round(performance.now() - t0)} ms: ${e && (e.code || e.message)}`); job.reject(e); })
    .finally(() => { q.busy = false; q.cur = null; pumpFetch(T); });
}
// A worker's answer back into the page's coverage object.
function covFromWorker(c) {
  const cov = new SparseCoverage(c.start, c.end);
  for (const [bi, blk] of c.blocks) cov.blocks.set(bi, blk);
  if (c.depthOnly) cov.depthOnly = true;
  if (c.sum) { const sm = new CovSummary(c.start, c.end, c.sum.bin); sm.max5 = sm.max6 = c.sum.max5; cov._sum = sm; }
  return cov;
}
// The worker of a track plus others with the same file open, for reading a wide window in parts.
async function helperWorkers(T, k) {
  if (!T.helpers) T.helpers = new Map();
  const out = [T.worker];
  for (const w of POOL.workers) {
    if (out.length >= k) break;
    if (w === T.worker) continue;
    let p = T.helpers.get(w);
    if (!p) { p = callWorker(w, { op: 'open', key: T.id, cram: !!T.bam.isCram, bam: srcDesc(T.bam.src), bai: srcDesc(T.bam.baiSrc) }).then(() => true, () => false); T.helpers.set(w, p); }
    if (await p) out.push(w);
  }
  return out;
}
const DEPTH_PART_BP = 2e6; // a depth-only window wider than two of these is read in parts by several workers
async function fetchNow(T, br, ls, le, opts) {
  if (T.reattach) { T.reattach = false; await attachWorker(T); }
  if (T.worker) {
    try {
      // depth-only (wide) windows: the same bins for the whole window, read in parts side by side —
      // decompressing is most of the time, and each worker takes its own part
      if (opts.depthOnly) {
        const bin = covBinFor(le - ls), want = Math.min(POOL.workers.length, Math.floor((le - ls) / DEPTH_PART_BP));
        opts = Object.assign({}, opts, { covBin: bin });
        if (want >= 2) {
          const ws = await helperWorkers(T, want), n = ws.length, cuts = [ls];
          for (let i = 1; i < n; i++) cuts.push(Math.floor((ls + (le - ls) * i / n) / bin) * bin);
          cuts.push(le);
          let parts = null;
          if (n >= 2) {
            if (T.fq && T.fq.cur) T.fq.cur.ws = ws;
            try { parts = await Promise.all(ws.map((w, i) => callWorker(w, { op: 'fetch', key: T.id, args: [br, cuts[i], cuts[i + 1], opts] }))); }
            catch (e) { if (e.code !== 'worker' || !T.worker) throw e; } // a helper died: read it whole below
          }
          if (parts) {
            const sm = new CovSummary(ls, le, bin), m = sm.max5; let total = 0;
            parts.forEach((p, i) => {
              T.bam.maxSpan = Math.max(T.bam.maxSpan, p.maxSpan || 0); total += p.res.total;
              const off = Math.floor(cuts[i] / bin) - sm.b0, src = p.res.cov.sum.max5;
              for (let j = 0; j < src.length; j++) if (src[j] > m[off + j]) m[off + j] = src[j];
            });
            const cov = new SparseCoverage(ls, le); cov.depthOnly = true; cov._sum = sm;
            return { reads: [], total, sampled: [], cov, tooMany: false };
          }
        }
      }
      const m = await callWorker(T.worker, { op: 'fetch', key: T.id, args: [br, ls, le, opts] });
      T.bam.maxSpan = Math.max(T.bam.maxSpan, m.maxSpan || 0);
      return { reads: m.res.reads, total: m.res.total, sampled: m.res.sampled, cov: covFromWorker(m.res.cov), tooMany: !!m.res.tooMany };
    } catch (e) { if (e.code !== 'worker') throw e; T.worker = null; } // the worker died: read on the page
  }
  return T.bam.fetch(br, ls, le, opts);
}

// ======================= Loading =======================
let loadTimer = 0;
function requestLoad() { clearTimeout(loadTimer); loadTimer = setTimeout(loadAll, 120); }
// Every panel checks its window; panels whose data still covers their view return at once.
function loadAll() { forEachPanel(() => { ensureData(); }); }
// Time a window with reads takes, from the start of loading to the first frame drawn (reading in
// the workers, reference, layout and drawing on the page): ms per byte of index-estimated data over
// the open samples, a running mean of the last loads with reads (LOAD_RATE).
let LOAD_RATE = 0;
function windowBytes(tracks, refId, ls, le) { return tracks.reduce((a, T) => a + (T.map[refId] >= 0 ? T.bam.estimateBytes(T.map[refId], ls, le) : 0), 0); }
function noteLoad(bytes, ms) { if (bytes < 262144 || ms < 100) return; const r = ms / bytes; LOAD_RATE = LOAD_RATE ? LOAD_RATE * 0.6 + r * 0.4 : r; }
async function ensureData() {
  if (!S.contigs || !W) return;
  const pn = CUR, back = () => { if (!S.panels.includes(pn)) return false; usePanel(pn); return true; }; // after each await
  const vs = Math.max(0, Math.floor(S.view.start)), ve = Math.min(refLen(), Math.ceil(viewEnd()));
  const d = S.data;
  const span0 = ve - vs;
  // a window loaded with depth-only coverage is loaded again in detail when zoomed in below COV_DETAIL_BP
  // reads are loaded up to the read window (View), wider only when asked for this contig (up to 1.5x)
  const readsWanted = sp => SHOW.bam && sp <= P.readWindowKb * 1000 || SHOW.bam && S.forceReads || (S.readsOk && S.readsOk.refId === S.view.refId && sp <= S.readsOk.span * 1.5);
  const needReads = span0 <= COV_DETAIL_BP && readsWanted(span0);
  if (d && d.refId === S.view.refId && vs >= d.start && ve <= d.end && !(d.depthOnly && needReads) && !(d.estimate && !S.loading && span0 <= DEPTH_EXACT_BP)) return;
  const span = span0, margin = Math.round(Math.min(span, 20000) / 2);
  let ls = Math.max(0, vs - margin); const le = Math.min(refLen(), ve + margin);
  const tracks = S.tracks.slice(), refId = S.view.refId;
  // with downsampling, reads starting before the query start are left out (see BamFile.fetch), so the
  // query starts one read length earlier, on a window boundary; reads kept never depend on the query
  if (tracks.length && P.downsample.enabled) {
    const w = P.downsample.window, back = Math.max(1000, ...tracks.map(T => T.bam.maxSpan));
    ls = Math.max(0, Math.floor((ls - back) / w) * w);
  }
  const clear = () => { S.data = null; for (const T of tracks) { T.data = null; T.shown = null; T.n = 0; } };
  if (!tracks.length && span > REF_VIEW_BP) { clear(); S.msg = null; draw(); return; } // reference only: bases are drawn when zoomed in
  // decide by the amount of data the index points to, not by window length: 30x WGS and a
  // 3000x panel differ a hundredfold for the same window
  // The limit is for data over links (it is downloaded); files on disk read quickly, so for them it
  // is 8 times higher. Once a contig was loaded anyway, it is not asked about again in this panel for
  // windows up to 1.5 times as large (with long reads every window of a short contig needs the
  // same data, and asking again at each zoom helped no one).
  // wide windows: depth from the indexes at once; past DEPTH_EXACT_BP that is all that is shown
  let estShown = false;
  if (tracks.length && span > COV_DETAIL_BP) {
    const ests = tracks.map(T => T.map[refId] >= 0 ? indexCov(T, T.map[refId], ls, le) : null);
    if (ests.some(Boolean)) {
      S.loadToken++;
      S.data = { refId, start: ls, end: le, ref: new SparseRef(), depthOnly: true, estimate: true };
      tracks.forEach((T, i) => {
        T.data = { reads: [], insert: insertSizeBounds([]), cov: ests[i] || new SparseCoverage(ls, le), total: 0, sampled: [] };
        T.msg = T.map[refId] < 0 ? { text: t('sample.noContig', { name: S.contigs[refId].name }) } : { text: t(span > DEPTH_EXACT_BP ? 'reads.wideEst' : 'reads.wide', { span: fmtBp(COV_DETAIL_BP), exact: fmtBp(DEPTH_EXACT_BP) }) };
      });
      S.msg = null; S.loading = false; rebuildPanel(); draw(); estShown = true;
      if (span > DEPTH_EXACT_BP) return;
    }
  }
  const est = tracks.reduce((a, T) => a + (T.map[refId] >= 0 ? T.bam.estimateBytes(T.map[refId], ls, le) * (T.remote ? 1 : 1 / 8) : 0), 0);
  const ok = S.approved && S.approved.refId === refId && est <= S.approved.bytes * 1.5;
  if (S.forceLoad) S.approved = { refId, bytes: est };
  if (est > P.maxLoadMB * 1048576 && !S.forceLoad && !ok) {
    if (!estShown) clear();
    const size = fmtBytes(tracks.reduce((a, T) => a + (T.map[refId] >= 0 ? T.bam.estimateBytes(T.map[refId], ls, le) : 0), 0));
    S.msg = { text: t('wide', { span: fmtBp(span), size }), action: t('wide.btn', { size }) };
    draw(); return;
  }
  S.forceLoad = false;
  // a window wider than the read window: exact depth only (fast), and an offer to load the reads
  const noReads = span <= COV_DETAIL_BP && tracks.length && !readsWanted(span0);
  if (S.forceReads) S.readsOk = { refId, span: span0 };
  S.forceReads = false;
  const token = ++S.loadToken; S.loading = true; S.msg = null; draw();
  const t0 = performance.now();
  try {
    const depthOnly = span > COV_DETAIL_BP || noReads;
    const opts = { depthOnly, maxReads: P.maxReads, filters: P.filters, downsample: P.downsample.enabled ? { max: P.downsample.maxReads, window: P.downsample.window } : null };
    // samples load side by side; one that fails shows its error in its own track
    const results = await Promise.all(tracks.map(async T => {
      const br = T.map[refId];
      if (br < 0) return { T, res: null, msg: t('sample.noContig', { name: S.contigs[refId].name }) };
      // reads asked for by name (a mate being opened) are kept also where the area is downsampled
      const keep = pn.keep && pn.keep.get(T.id);
      try { return { T, res: await trackFetch(T, br, ls, le, keep ? Object.assign({}, opts, { keep: [...keep] }) : opts), msg: null }; }
      catch (e) { return { T, res: null, msg: errText(e), error: true }; }
    }));
    if (!back() || token !== S.loadToken) return;
    const all = results.flatMap(r => r.res ? r.res.reads : []);
    // Reference bases only where they are used: under reads (mismatches, allele highlight) and the
    // view itself when it is narrow enough to show bases. A 46 Mb window with a few reads reads a few kb.
    // Each read gets the reference along all of it, soft clips included, also where it sticks out of
    // the window: its mismatches are found once and kept, so a part without reference would never
    // show them (letters and colors missing on reads at the window's edges).
    const L = refLen();
    const want = all.map(r => { const [a, b] = readExtent(r, true); return [Math.max(0, a), Math.min(L, b)]; }).filter(x => x[1] > x[0]);
    if (span <= REF_VIEW_BP) want.push([ls, le]);
    const parts = mergeIntervals(want, 2000), ref = new SparseRef(), name = S.contigs[refId].name;
    let fromMD = false, ri = 0, sorted = null;
    for (const [a, b] of parts) {
      let seq = null;
      if (S.fasta) { try { seq = await S.fasta.fetch(name, a, b); } catch (e) { seq = null; } if (!back()) return; }
      if (!seq || seq.length !== b - a) { // no reference: rebuild bases from the reads' MD tags
        seq = new Uint8Array(b - a); fromMD = true;
        if (!sorted) sorted = results.length > 1 ? all.slice().sort((x, y) => x.pos - y.pos) : all;
        while (ri < sorted.length && sorted[ri].end <= a) ri++;
        for (let k = ri; k < sorted.length && sorted[k].pos < b; k++) fillRefFromMD(sorted[k], seq, a);
      }
      ref.add(a, seq);
    }
    if (token !== S.loadToken) return;
    S.refFromMD = fromMD && tracks.length > 0;
    S.data = { refId, start: ls, end: le, ref, depthOnly, noReads };
    for (const { T, res, msg, error } of results) {
      T.data = { reads: res ? res.reads : [], insert: insertSizeBounds(res ? res.reads : []),
        cov: res ? res.cov : new SparseCoverage(ls, le), total: res ? res.total : 0, sampled: res ? res.sampled : [] };
      // no reads in wide windows (coverage only), nor past the read limit: say why in the reads area
      T.msg = msg ? { text: msg, error: !!error } : res && noReads && res.total ? { text: t('reads.limit', { span: fmtBp(P.readWindowKb * 1000) }) }
        : res && depthOnly && res.total ? { text: t('reads.wide', { span: fmtBp(COV_DETAIL_BP) }) }
        : res && res.tooMany ? { text: t('reads.tooMany', { n: fmtInt(P.maxReads) }) } : null;
    }
    if (!depthOnly) for (const { T, res } of results) if (res && T.map[refId] >= 0) calibrateIdx(T, T.map[refId], res.cov, ls, le);
    S.stats.loadMs = performance.now() - t0;
    if (noReads && SHOW.bam && results.some(r => r.res && r.res.total)) {
      // the offer, with the expected time when every file has been timed, else the data size
      const bytes = windowBytes(tracks, refId, ls, le), ms = LOAD_RATE * bytes, size = fmtBytes(bytes);
      // reads that would be kept: all of them, or at most the downsampling cap per window
      const cap = P.downsample.enabled ? Math.ceil((le - ls) / P.downsample.window) * P.downsample.maxReads : Infinity;
      const n = results.reduce((a, r) => a + (r.res ? Math.min(r.res.total, cap, P.maxReads) : 0), 0);
      S.msg = { text: t('reads.ask', { span: fmtBp(span0), lim: fmtBp(P.readWindowKb * 1000), n: fmtInt(n) }), action: ms ? t('reads.askBtnT', { s: (ms / 1000).toFixed(ms < 10000 ? 1 : 0) }) : t('reads.askBtn', { size }), kind: 'reads' };
    }
    S.loading = false;
    // the records were replaced: a selection in this panel no longer points at them
    if (S.selected && S.selected.pn === pn) { S.selected = null; if (cardState && cardState.pn === pn) hideCard(); }
    rebuildPanel();
    if (pn.focusName) { focusRead(pn.focusName); pn.focusName = null; }
    draw();
    if (!depthOnly && tracks.length) noteLoad(windowBytes(tracks, refId, ls, le), performance.now() - t0);
  } catch (e) {
    if (!back() || token !== S.loadToken) return;
    S.loading = false; S.msg = { text: errText(e), error: true }; draw();
  }
}

// Filters and downsampling act while reading, so changing them re-reads the window.
const REF_VIEW_BP = 200000; // windows up to this size also load the reference between reads
const COV_DETAIL_BP = 1000000; // wider views count coverage depth only (no allele colors), which loads several times faster
// Wider views than COV_DETAIL_BP first show depth estimated from the index (at once, nothing read);
// up to DEPTH_EXACT_BP the exact depth is then read and replaces it.
const DEPTH_EXACT_BP = 10000000;
// Index estimate of a sample's depth over [ls, le): bytes per 16 kb window from the index, turned
// into depth with the bytes per depth-base this file showed in windows read in detail (T.bam.idxCal);
// before any such window, relative units. null when the index cannot tell.
function indexCov(T, br, ls, le) {
  let x = null; try { x = T.bam.indexDepth ? T.bam.indexDepth(br, ls, le) : null; } catch (e) { x = null; }
  if (!x || !x.bytes.length) return null;
  const cal = T.bam.idxCal, f = cal && cal.d > 0 ? cal.b / cal.d : 0;
  const sm = new CovSummary(ls, le, x.win), m = new Float32Array(sm.max5.length);
  for (let i = 0; i < m.length; i++) { const k = sm.b0 + i - x.w0; if (k >= 0 && k < x.bytes.length) m[i] = f ? x.bytes[k] / (f * x.win) : x.bytes[k]; }
  sm.max5 = sm.max6 = m;
  const cov = new SparseCoverage(ls, le); cov.depthOnly = true; cov._sum = sm; cov.estimate = f ? 'depth' : 'relative';
  return cov;
}
// After a window read in detail: its mean depth and the index's bytes over the same 16 kb windows
// (whole ones only), added up per file; their ratio converts later index estimates into depth.
function calibrateIdx(T, br, cov, ls, le) {
  if (!T.bam.indexDepth || cov.depthOnly || le - ls < 2000) return;
  let x = null; try { x = T.bam.indexDepth(br, ls, le); } catch (e) { return; }
  if (!x) return;
  // windows only partly inside count for that part
  let b = 0; x.bytes.forEach((v, i) => { const a = (x.w0 + i) * x.win, z = a + x.win; b += v * Math.max(0, Math.min(z, le) - Math.max(a, ls)) / x.win; });
  let d = 0; cov.forEach(ls, le, (pos, blk, o) => { d += blk[o] + blk[o + 1] + blk[o + 2] + blk[o + 3] + blk[o + 4]; });
  if (b <= 0 || d <= 0) return;
  const c = T.bam.idxCal || (T.bam.idxCal = { b: 0, d: 0 }); c.b += b; c.d += d;
}
function reloadData() { if (!S.contigs) return; forEachPanel(() => { S.data = null; for (const T of S.tracks) { T.data = null; T.shown = null; T.n = 0; } }); S.selected = null; hideCard(); loadAll(); }
// Scrolls each track of the current panel so that a read with this name is in sight (a mate just
// opened in its own panel).
function focusRead(f) {
  const name = f.name;
  S.tracks.forEach((T, i) => {
    const sh = T.shown; if (!sh || T.id !== f.id) return;
    const rh = P.readHeight, gg = groupGap(), g = trackGeom(i);
    for (let gi = 0; gi < sh.groups.length; gi++) {
      const G = sh.groups[gi], ri = G.rows.findIndex(row => row.some(it => readsOf(it).some(r => r.name === name)));
      if (ri < 0) continue;
      const y = (G.start + ri) * rh + gi * gg + gg;
      T.scroll = Math.max(0, y - (g.bottom - g.readsTop) / 3); clampTrackScroll(T, i);
      return;
    }
  });
}

// ======================= Rendering =======================
let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
function fmtBp(n) {
  const L = NUM_LOCALE[LANG];
  if (n >= 1e6) return (n / 1e6).toLocaleString(L, { maximumFractionDigits: 2 }) + ' ' + t('unit.mb');
  if (n >= 1e3) return (n / 1e3).toLocaleString(L, { maximumFractionDigits: 1 }) + ' ' + t('unit.kb');
  return Math.round(n) + ' ' + t('unit.bp');
}
function fmtBytes(n) { return n >= 1 << 30 ? (n / (1 << 30)).toLocaleString(NUM_LOCALE[LANG], { maximumFractionDigits: 1 }) + ' GB' : Math.max(1, Math.round(n / (1 << 20))) + ' MB'; }
function fmtInt(n) { return Math.round(n).toLocaleString(NUM_LOCALE[LANG]); }

// ---- Diagnostic log: what took long (reads of samples, slow frames, long main-thread tasks,
// worker restarts), kept in memory only (last 300 entries) and copied from About for a bug report.
const DIAG = [];
function diag(kind, msg) { DIAG.push(`${new Date().toISOString().slice(11, 23)} ${kind} ${msg}`); if (DIAG.length > 300) DIAG.shift(); }
try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.duration >= 200) diag('busy', `page busy ${Math.round(e.duration)} ms`); }).observe({ type: 'longtask', buffered: true }); } catch (e) { /* not in this browser */ }
const frameTimes = [];
function render() {
  const t0 = performance.now(), tp = {};
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, FULL_W, H);
  clampVScroll();
  if (GL_OK) { gl.viewport(0, 0, glCanvas.width, glCanvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  const prev = CUR;
  for (const pn of S.panels) { usePanel(pn); renderPanel(pn, tp); }
  usePanel(S.panels.includes(prev) ? prev : S.active);
  drawPanelFrames();
  drawIdeogram();
  drawMessage(); updateVBar();
  S.stats.drawMs = performance.now() - t0;
  if (S.stats.drawMs > 200) diag('frame', `${Math.round(S.stats.drawMs)} ms ` + JSON.stringify(tp));
  S.stats.parts = tp;
  frameTimes.push(S.stats.drawMs); if (frameTimes.length > 15) frameTimes.shift();
  updateStatus();
}
// One panel: WebGL reads inside the panel's columns, then Canvas2D shifted to the panel and clipped.
function renderPanel(pn, tp) {
  let tl = performance.now();
  const add = (k, v) => { tp[k] = (tp[k] || 0) + v; };
  if (!drag) S.tracks.forEach(clampTrackScroll);
  S.tracks.forEach((T, i) => { if (T.shown && !rowsBuiltFor(T, i)) rebuildTrack(T); });
  if (GL_OK && S.data && S.tracks.some(T => T.shown && T.n)) {
    const vx = Math.round(pn.x0 * DPR), vw = Math.max(1, Math.round((pn.x0 + pn.w) * DPR) - vx);
    gl.viewport(vx, 0, vw, glCanvas.height);
    gl.useProgram(GL.prog);
    const vrel = S.view.start - S.data.start, vint = Math.floor(vrel);
    gl.uniform1f(GL.u.u_viewInt, vint); gl.uniform1f(GL.u.u_viewFrac, vrel - vint);
    gl.uniform1f(GL.u.u_bpPerPx, S.view.bpPerPx);
    gl.uniform1f(GL.u.u_rowH, P.readHeight);
    gl.uniform1f(GL.u.u_gap, P.readHeight >= 5 ? 1 : 0);
    gl.uniform1f(GL.u.u_grpGap, groupGap());
    gl.uniform2f(GL.u.u_size, vw / DPR, H);
    gl.uniform1f(GL.u.u_mmFade, 1.5);
    // pointed 3' ends only from ARROW_BP wide and closer; further out reads are plain rectangles
    gl.uniform1f(GL.u.u_arrows, W * S.view.bpPerPx <= ARROW_BP ? 1 : 0);
    { const bg = hexToRgb(COL.css.bg), fg = hexToRgb(COL.css.fg), ol = bg.map((c, i) => (c + (fg[i] - c) * OUTLINE_MIX) / 255);
      gl.uniform3f(GL.u.u_bg, bg[0] / 255, bg[1] / 255, bg[2] / 255); gl.uniform3f(GL.u.u_outline, ol[0], ol[1], ol[2]); }
    gl.uniform1f(GL.u.u_dpr, DPR);
    gl.enable(gl.SCISSOR_TEST);
    const clipTop = covTop();
    S.tracks.forEach((T, i) => {
      if (!T.shown || !T.n || T.hideReads || !SHOW.bam) return;
      const g = trackGeom(i), y0 = Math.max(g.readsTop, clipTop), y1 = Math.min(g.bottom, H);
      if (y1 <= y0) return; // scrolled out of sight
      gl.scissor(vx, Math.max(0, Math.floor((H - y1) * DPR)), vw, Math.max(0, Math.floor((y1 - y0) * DPR)));
      gl.bindVertexArray(T.vao);
      gl.uniform1f(GL.u.u_scroll, T.scroll);
      gl.uniform1f(GL.u.u_top, g.readsTop + groupGap());
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, T.n);
    });
    gl.disable(gl.SCISSOR_TEST);
  }
  let n = performance.now(); add('reads', n - tl); tl = n;
  ctx.save(); ctx.translate(pn.x0, 0); ctx.beginPath(); ctx.rect(0, 0, pn.w, H); ctx.clip();
  const part = (k, f) => { f(); const m = performance.now(); add(k, m - tl); tl = m; };
  part('ruler', () => { ctx.save(); ctx.translate(0, panelHdr()); drawRuler(); drawRefTrack(); ctx.restore(); drawGenes(pn); });
  drawRubber();
  // tracks: below the ruler only, and only those in sight
  ctx.save(); ctx.beginPath(); ctx.rect(0, covTop(), pn.w, H - covTop()); ctx.clip();
  const inSight = i => { const g = trackGeom(i); return g.end > covTop() && g.y0 < H; };
  part('tracks', () => drawAnnTracks(pn));
  part('coverage', () => S.tracks.forEach((T, i) => { if (inSight(i)) drawCoverage(T, trackGeom(i)); }));
  part('labels', () => S.tracks.forEach((T, i) => { if (!inSight(i)) return; const g = trackGeom(i); drawReadsOverlay(T, g); drawTrackHeader(T, i, g); }));
  drawMoveMark();
  ctx.restore();
  ctx.restore();
}
// With several panels: a header over each (its locus and ×, the active one underlined) and a
// line between panels.
function drawPanelFrames() {
  if (S.panels.length < 2 || !S.contigs) return;
  ctx.save();
  const prev = CUR;
  for (const pn of S.panels) {
    usePanel(pn);
    const x = pn.x0, w = pn.w, act = pn === S.active, y0 = ideoH();
    ctx.save(); ctx.translate(0, y0);
    ctx.fillStyle = COL.css.panel; ctx.fillRect(x, 0, w, PANEL_HDR - 1);
    if (act) { ctx.fillStyle = COL.css.accent; ctx.fillRect(x, PANEL_HDR - 3, w, 2); }
    ctx.font = (act ? '600 ' : '') + '11px ' + SANS; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = act ? COL.css.fg : COL.css.muted;
    const num = S.panels.indexOf(pn) + 1 + '  '; // the same number marks the panel on the chromosome map
    let label = num + locusText(); const maxW = w - 30;
    if (ctx.measureText(label).width > maxW) label = num + S.contigs[S.view.refId].name + ':' + fmtInt(Math.round(viewCenter()) + 1);
    while (label.length > 2 && ctx.measureText(label).width > maxW) label = label.slice(0, -2);
    ctx.fillText(label, x + w / 2 - 6, PANEL_HDR / 2);
    ctx.font = '13px ' + SANS; ctx.fillStyle = COL.css.muted; ctx.fillText('×', x + w - 10, PANEL_HDR / 2);
    if (pn !== S.panels[0]) { ctx.fillStyle = COL.css.fg; ctx.globalAlpha = 0.3; ctx.fillRect(x - PANEL_GAP / 2 - 0.5, 0, 1, H); ctx.globalAlpha = 1; }
    ctx.restore();
  }
  usePanel(S.panels.includes(prev) ? prev : S.active);
  ctx.textBaseline = 'alphabetic';
  ctx.restore();
}

function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(raw))); for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p; return 10 * p; }

function drawRuler() {
  if (!S.contigs) return;
  const bpp = S.view.bpPerPx, step = niceStep(bpp * 110);
  ctx.fillStyle = COL.css.muted; ctx.strokeStyle = COL.css.line; ctx.lineWidth = 1;
  ctx.font = '11px ' + MONO; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
  const first = Math.ceil(S.view.start / step) * step;
  ctx.beginPath();
  for (let b = first; b < viewEnd(); b += step) {
    const x = Math.round((b - S.view.start) / bpp) + 0.5;
    ctx.moveTo(x, RULER_H - 7); ctx.lineTo(x, RULER_H);
    const lbl = fmtInt(b + 1), tw = ctx.measureText(lbl).width / 2;
    ctx.fillText(lbl, Math.min(W - tw - 2, Math.max(tw + 2, x)), RULER_H - 10);
  }
  ctx.moveTo(0, RULER_H + 0.5); ctx.lineTo(W, RULER_H + 0.5);
  ctx.stroke();
  // sort position
  if (S.sortPos != null && P.sortBy !== 'start') {
    const x0 = (S.sortPos - S.view.start) / bpp, x1 = (S.sortPos + 1 - S.view.start) / bpp;
    ctx.strokeStyle = COL.css.accent; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(Math.round(x0) + 0.5, RULER_H); ctx.lineTo(Math.round(x0) + 0.5, H);
    if (x1 - x0 > 3) { ctx.moveTo(Math.round(x1) - 0.5, RULER_H); ctx.lineTo(Math.round(x1) - 0.5, H); }
    ctx.stroke(); ctx.setLineDash([]);
  }
}

// Region being selected on the ruler: shaded band with its length.
function drawRubber() {
  const r = S.rubber; if (!r || !r.moved) return;
  const x0 = Math.min(r.x0, r.x1), x1 = Math.max(r.x0, r.x1);
  ctx.save();
  ctx.fillStyle = COL.css.accent; ctx.globalAlpha = 0.14; ctx.fillRect(x0, 0, x1 - x0, H);
  ctx.globalAlpha = 1; ctx.strokeStyle = COL.css.accent; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(Math.round(x0) + 0.5, 0); ctx.lineTo(Math.round(x0) + 0.5, H); ctx.moveTo(Math.round(x1) - 0.5, 0); ctx.lineTo(Math.round(x1) - 0.5, H); ctx.stroke();
  const a = Math.floor(S.view.start + x0 * S.view.bpPerPx), b = Math.ceil(S.view.start + x1 * S.view.bpPerPx);
  const label = `${fmtInt(Math.max(1, a + 1))}–${fmtInt(b)} · ${fmtBp(b - a)}`;
  ctx.font = '600 11px ' + SANS; const tw = ctx.measureText(label).width + 12;
  const lx = Math.max(2, Math.min(W - tw - 2, (x0 + x1) / 2 - tw / 2));
  ctx.fillStyle = COL.css.accent; ctx.fillRect(lx, covTop() + 2, tw, 18);
  ctx.fillStyle = COL.css.bg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 6, covTop() + 11.5);
  ctx.textBaseline = 'alphabetic';
  ctx.restore();
}

function drawRefTrack() {
  const d = S.data; if (!d) return;
  const bpp = S.view.bpPerPx, ppb = 1 / bpp, y = RULER_H + 2;
  if (ppb < 1.2) return;
  const b0 = Math.max(d.start, Math.floor(S.view.start)), b1 = Math.min(d.end, Math.ceil(viewEnd()));
  ctx.textAlign = 'center'; ctx.font = '600 11px ' + MONO;
  for (let b = b0; b < b1; b++) {
    const c = d.ref.at(b); if (!c) continue;
    const x = (b - S.view.start) * ppb;
    if (ppb >= 8) { ctx.fillStyle = COL.baseCss[c] || COL.css.muted; ctx.fillText(String.fromCharCode(c), x + ppb / 2, y + 10); }
    else { ctx.fillStyle = COL.baseCss[c] || COL.css.muted; ctx.fillRect(x, y + 2, Math.max(1, ppb - (ppb > 3 ? 1 : 0)), REF_H - 6); }
  }
}

// First position in each summary bin where the bar splits by base (flaggedPos), or -1; worked out per
// bin when first drawn and kept with the coverage while the threshold and the loaded reference stay.
function binFlag(cov, d, sm, k) {
  const key = P.coverage.alleleThreshold + '|' + d.ref.segs.length;
  if (!cov._flags || cov._flags.key !== key) { cov._flags = { key, a: new Int32Array(sm.max5.length).fill(-2) }; }
  const a = cov._flags.a;
  if (a[k] === -2) {
    a[k] = -1;
    if (sm.max5[k] >= 2) { const p0 = (sm.b0 + k) * sm.bin, p1 = Math.min(cov.end, p0 + sm.bin); for (let p = Math.max(p0, cov.start); p < p1; p++) if (flaggedPos(cov, d, p)) { a[k] = p; break; } }
  }
  return a[k];
}
function drawCoverage(T, g) {
  const sh = T.shown, d = S.data; if (!sh || !d || g.covH <= 0) return;
  const top = g.covTop, h = g.covH, bpp = S.view.bpPerPx, ppb = 1 / bpp;
  const cov = sh.cov;
  const b0 = Math.max(d.start, Math.floor(S.view.start)), b1 = Math.min(d.end, Math.ceil(viewEnd()));
  // wide views draw from the per-bin summary (made once per load), not base by base every frame
  const sm = cov.depthOnly || bpp >= COV_SUM_BIN || b1 - b0 > 200000 ? cov.summary() : null;
  const useBins = sm && (cov.depthOnly || bpp >= sm.bin);
  let maxD = 1;
  if (sm) maxD = Math.max(1, sm.maxIn(b0, b1, true));
  else cov.forEach(b0, b1, (pos, blk, o) => { const t = blk[o] + blk[o + 1] + blk[o + 2] + blk[o + 3] + blk[o + 4] + blk[o + 5]; if (t > maxD) maxD = t; });
  const scale = Math.max(1, h - 10) / maxD, base = top + h;
  const drawStack = (x, w, pos) => {
    const c = cov.counts(pos, CNT2); let y = base;
    for (const [k, ch] of [[0, 65], [1, 67], [2, 71], [3, 84]]) { const hh = c[k] * scale; if (hh > 0) { ctx.fillStyle = COL.baseCss[ch]; ctx.fillRect(x, y - hh, w, hh); y -= hh; } }
  };
  if (ppb >= 1 && !cov.depthOnly) {
    cov.forEach(b0, b1, (pos, blk, o) => {
      const x = (pos - S.view.start) * ppb, w = Math.max(1, ppb - (ppb > 4 ? 1 : 0));
      if (flaggedPos(cov, d, pos)) drawStack(x, w, pos);
      else { const t = blk[o] + blk[o + 1] + blk[o + 2] + blk[o + 3] + blk[o + 4]; if (t) { ctx.fillStyle = COL.css.cov; ctx.fillRect(x, base - t * scale, w, t * scale); } }
    });
  } else if (useBins) {
    // plain bars are gathered into one path; bars split by base are drawn on top
    const m = sm.max5, flags = !cov.depthOnly, split = [];
    ctx.fillStyle = COL.css.cov; ctx.beginPath();
    for (let px = 0; px < W; px++) {
      const s0 = S.view.start + px * bpp, e0 = Math.max(S.view.start + (px + 1) * bpp, s0 + 1);
      const [i0, i1] = sm.range(Math.floor(s0), Math.ceil(e0));
      let mx = 0, fpos = -1;
      for (let k = i0; k < i1; k++) { if (m[k] > mx) mx = m[k]; if (flags && fpos < 0 && m[k]) fpos = binFlag(cov, d, sm, k); }
      if (fpos >= 0) split.push(px, fpos); else if (mx) ctx.rect(px, base - mx * scale, 1, mx * scale);
    }
    ctx.fill();
    for (let i = 0; i < split.length; i += 2) drawStack(split[i], 1, split[i + 1]);
  } else {
    for (let px = 0; px < W; px++) {
      const s0 = Math.floor(S.view.start + px * bpp), e0 = Math.max(Math.floor(S.view.start + (px + 1) * bpp), s0 + 1);
      if (!cov.hasData(s0, e0)) continue; // empty stretches of a wide window cost nothing
      let mx = 0, fpos = -1;
      cov.forEach(s0, e0, (pos, blk, o) => { const t = blk[o] + blk[o + 1] + blk[o + 2] + blk[o + 3] + blk[o + 4]; if (t > mx) mx = t; if (fpos < 0 && t && flaggedPos(cov, d, pos)) fpos = pos; });
      if (fpos >= 0) drawStack(px, 1, fpos); else if (mx) { ctx.fillStyle = COL.css.cov; ctx.fillRect(px, base - mx * scale, 1, mx * scale); }
    }
  }
  ctx.fillStyle = COL.css.muted; ctx.font = '10.5px ' + MONO; ctx.textAlign = 'left';
  const sc = cov.estimate === 'relative' ? t('cov.relative') : (cov.estimate ? '≈ ' : '') + '0–' + fmtInt(Math.round(maxD)) + '×';
  ctx.fillText(g.covAlone ? T.name + '  ' + sc : sc, 6, top + 10);
  T._covLblW = 6 + ctx.measureText(g.covAlone ? T.name + '  ' + sc : sc).width + 6; // the handle that moves the coverage
  ctx.strokeStyle = COL.css.line; ctx.beginPath(); ctx.moveTo(0, base + 3.5); ctx.lineTo(W, base + 3.5); ctx.stroke();
  // the position the coverage card is about
  if (cardState && cardState.cov && cardState.T === T && cardState.pn === CUR) {
    // a thin closed box around the column, inside the track (the gray of the lines between mates)
    const x0 = (cardState.pos - S.view.start) * ppb, w = Math.max(3, ppb);
    ctx.strokeStyle = COL.css.muted; ctx.lineWidth = 1; ctx.strokeRect(Math.round(x0 - (w - ppb) / 2) - 0.5, Math.round(top) + 1.5, Math.round(w) + 1, Math.round(h) + 1);
  }
}

// Track header (every sample): file name, samples, close button; a line above it.
function drawTrackHeader(T, i, g) {
  ctx.save();
  if (!g.lbl) { if (g.sepCov) { ctx.strokeStyle = COL.css.fg; ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(0, Math.round(g.covTop - 3) + 0.5); ctx.lineTo(W, Math.round(g.covTop - 3) + 0.5); ctx.stroke(); } ctx.restore(); return; }
  const sep = y => { ctx.strokeStyle = COL.css.fg; ctx.globalAlpha = 0.35; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(W, Math.round(y) + 0.5); ctx.stroke(); ctx.globalAlpha = 1; };
  if (g.sepCov) sep(g.covTop - 3);
  if (g.sepReads) sep(g.readsTop - 3);
  ctx.beginPath(); ctx.rect(0, g.readsTop, W, g.bottom - g.readsTop); ctx.clip();
  ctx.font = '600 10.5px ' + SANS; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  const y = g.readsTop + LABEL_H / 2, last = CUR === S.panels[S.panels.length - 1];
  let label = T.name + (T.bam.samples.length ? '  ·  ' + T.bam.samples.join(', ') : '');
  // toggles before ×: show or hide this sample's coverage and reads (on: ✓, off: ○ and pale)
  T._tog = null; let togW = 0;
  if (last) {
    ctx.font = '10.5px ' + SANS; let x = W - 26; T._tog = [];
    for (const [k, off] of [['reads', T.hideReads], ['cov', T.hideCov]]) {
      const s = (off ? '○ ' : '✓ ') + t('lbl.' + k), w = ctx.measureText(s).width;
      x -= w + 8; T._tog.push({ k, x0: x - 3, x1: x + w + 3, s, off });
    }
    togW = W - 26 - x + 8;
    ctx.font = '600 10.5px ' + SANS;
  }
  const maxW = W - (last ? 44 + togW : 16);
  while (label.length > 4 && ctx.measureText(label).width > maxW) label = label.slice(0, -2);
  const lw = ctx.measureText(label).width;
  T._lblW = lw + 12; // the name is the handle that moves the sample up or down
  ctx.fillStyle = COL.css.panel; ctx.globalAlpha = 0.88; ctx.fillRect(2, g.readsTop + 1, lw + 10, LABEL_H - 1); ctx.globalAlpha = 1;
  ctx.fillStyle = COL.css.fg; ctx.fillText(label, 7, y + 0.5);
  if (T._tog) for (const b of T._tog) {
    ctx.fillStyle = COL.css.panel; ctx.globalAlpha = 0.88; ctx.fillRect(b.x0, g.readsTop + 1, b.x1 - b.x0, LABEL_H - 1); ctx.globalAlpha = 1;
    ctx.font = '10.5px ' + SANS; ctx.textAlign = 'left'; ctx.fillStyle = b.off ? COL.css.muted : COL.css.fg; ctx.fillText(b.s, b.x0 + 3, y + 0.5);
  }
  if (last) { // × closes the sample
    ctx.fillStyle = COL.css.panel; ctx.globalAlpha = 0.88; ctx.fillRect(W - 22, g.readsTop + 1, 18, LABEL_H - 1); ctx.globalAlpha = 1;
    ctx.fillStyle = COL.css.muted; ctx.font = '13px ' + SANS; ctx.textAlign = 'center'; ctx.fillText('×', W - 13, y + 0.5);
  }
  ctx.restore();
}
function drawReadsOverlay(T, g) {
  const sh = T.shown, rt = g.readsTop;
  if (g.noReads) return;
  if (T.msg) { ctx.save(); ctx.font = '12px ' + SANS; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = T.msg.error ? COL.css.accent : COL.css.muted; ctx.fillText(T.msg.text, 8, rt + (g.lbl ? LABEL_H + 6 : 6)); ctx.restore(); }
  if (!sh) return;
  ctx.save(); ctx.beginPath(); ctx.rect(0, rt, W, g.bottom - rt); ctx.clip();
  const rh = P.readHeight, gg = groupGap(), bpp = S.view.bpPerPx, ppb = 1 / bpp, d = T.data, scroll = T.scroll, Hh = g.bottom;
  // group labels
  if (gg) sh.groups.forEach((g, gi) => {
    const y = rt + g.start * rh + gi * gg - scroll + gg;
    ctx.strokeStyle = COL.css.line; ctx.beginPath(); ctx.moveTo(0, Math.round(y - gg + 3) + 0.5); ctx.lineTo(W, Math.round(y - gg + 3) + 0.5); ctx.stroke();
    ctx.font = '600 11px ' + SANS; ctx.textAlign = 'left'; ctx.fillStyle = COL.css.fg;
    ctx.fillText(g.key + '  ·  ' + fmtInt(g.count), 8, y - 6);
  });
  // mismatch letters and insertion lengths when zoomed in
  if (ppb >= 7 && rh >= 9) {
    ctx.font = '600 ' + Math.min(12, rh - 1) + 'px ' + MONO; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const vs = S.view.start, ve = viewEnd();
    sh.groups.forEach((g, gi) => {
      const firstRow = Math.max(0, Math.floor((scroll - gi * gg) / rh) - g.start - 1);
      const lastRow = Math.min(g.rows.length - 1, Math.ceil((scroll + Hh - rt - gi * gg) / rh) - g.start + 1);
      for (let ri = firstRow; ri <= lastRow; ri++) {
        const y = rt + gg + (g.start + ri) * rh + gi * gg - scroll + (rh - (rh >= 5 ? 1 : 0)) / 2;
        for (const rec of g.rows[ri].flatMap(readsOf)) {
          if (rec.end < vs || rec.pos > ve) continue;
          if (P.showSoftClips) for (const m of clipMismatches(rec)) { ctx.globalAlpha = qualAlpha(m.q); ctx.fillStyle = '#fff'; ctx.fillText(String.fromCharCode(m.b), (m.pos - vs + 0.5) * ppb, y + 0.5); }
          for (const f of feats(rec)) {
            if (f.t === 0) { ctx.globalAlpha = qualAlpha(f.q); ctx.fillStyle = '#fff'; ctx.fillText(String.fromCharCode(f.b), (f.pos - vs + 0.5) * ppb, y + 0.5); }
            else if (f.t === 1 && ppb >= 10) { ctx.globalAlpha = 1; ctx.fillStyle = COL.css.fg; ctx.font = '600 9px ' + MONO; ctx.fillText(String(f.len), (f.pos - vs) * ppb, y - rh / 2 - 1); ctx.font = '600 ' + Math.min(12, rh - 1) + 'px ' + MONO; }
          }
        }
      }
    });
    ctx.globalAlpha = 1; ctx.textBaseline = 'alphabetic';
  }
  // where reads were left out by downsampling (IGV draws the same marks)
  if (d.sampled && d.sampled.length) {
    ctx.fillStyle = COL.css.fg; ctx.globalAlpha = 0.55;
    for (const [a, b] of d.sampled) {
      if (b < S.view.start || a > viewEnd()) continue;
      const x0 = (a - S.view.start) * ppb, x1 = (b - S.view.start) * ppb;
      ctx.fillRect(x0 + (x1 - x0 > 3 ? 0.5 : 0), rt + 0, Math.max(1, x1 - x0 - (x1 - x0 > 3 ? 1 : 0)), 3);
    }
    ctx.globalAlpha = 1;
  }
  // the insertion an insertion card is about
  if (cardState && cardState.ins && cardState.T === T && cardState.pn === CUR) {
    const cs = cardState, x = (cs.ins.pos - S.view.start) * ppb;
    ctx.strokeStyle = COL.css.fg; ctx.lineWidth = 1;
    sh.groups.forEach((g, gi) => {
      const firstRow = Math.max(0, Math.floor((scroll - gi * gg) / rh) - g.start - 1);
      const lastRow = Math.min(g.rows.length - 1, Math.ceil((scroll + Hh - rt - gi * gg) / rh) - g.start + 1);
      for (let ri = firstRow; ri <= lastRow; ri++) for (const r of g.rows[ri].flatMap(readsOf)) if (r === cs.rec) {
        const y = rt + gg + (g.start + ri) * rh + gi * gg - scroll;
        ctx.strokeRect(Math.round(x) - 3.5, Math.round(y) - 2.5, 7, Math.max(2, rh - (rh >= 5 ? 1 : 0)) + 4);
      }
    });
  }
  // the base the read card is about: in the clicked read, and in its mate when the card shows both
  if (cardState && cardState.rec && cardState.T === T && cardState.pn === CUR) {
    const cs = cardState, vs = S.view.start, x0 = (cs.pos - vs) * ppb, w = Math.max(3, ppb);
    if (cs.pos >= vs - 1 && cs.pos <= viewEnd() + 1) {
      ctx.strokeStyle = COL.css.fg; ctx.lineWidth = 1;
      sh.groups.forEach((g, gi) => {
        const firstRow = Math.max(0, Math.floor((scroll - gi * gg) / rh) - g.start - 1);
        const lastRow = Math.min(g.rows.length - 1, Math.ceil((scroll + Hh - rt - gi * gg) / rh) - g.start + 1);
        for (let ri = firstRow; ri <= lastRow; ri++) {
          const y = rt + gg + (g.start + ri) * rh + gi * gg - scroll;
          for (const r of g.rows[ri].flatMap(readsOf)) {
            if (r.name !== cs.rec.name || !(r === cs.rec || (P.cardPair && covers(r, cs.pos) && !(r.flag & 0x900)))) continue;
            ctx.strokeRect(Math.round(x0 - (w - ppb) / 2) - 0.5, Math.round(y) - 1.5, Math.round(w) + 1, Math.max(2, rh - (rh >= 5 ? 1 : 0)) + 2);
          }
        }
      });
      ctx.lineWidth = 1;
    }
  }
  // the selected read and its mate (and other alignments of the same read), in every panel
  if (S.hl && S.hl.id === T.id) {
    const vs = S.view.start, ve = viewEnd();
    ctx.strokeStyle = COL.css.accent; ctx.lineWidth = 2;
    sh.groups.forEach((g, gi) => {
      const firstRow = Math.max(0, Math.floor((scroll - gi * gg) / rh) - g.start - 1);
      const lastRow = Math.min(g.rows.length - 1, Math.ceil((scroll + Hh - rt - gi * gg) / rh) - g.start + 1);
      for (let ri = firstRow; ri <= lastRow; ri++) {
        const y = rt + gg + (g.start + ri) * rh + gi * gg - scroll;
        for (const rec of g.rows[ri].flatMap(readsOf)) {
          if (rec.name !== S.hl.name || rec.end < vs || rec.pos > ve) continue;
          const [e0, e1] = readExtent(rec, P.showSoftClips), x0 = (e0 - vs) * ppb, x1 = (e1 - vs) * ppb;
          ctx.strokeRect(x0 - 1, y - 1, x1 - x0 + 2, Math.max(2, rh - (rh >= 5 ? 1 : 0)) + 2);
        }
      }
    });
    ctx.lineWidth = 1;
  }
  ctx.restore();
}

function drawMessage() {
  const el = $('msg');
  // the active panel's message first, then any other panel's (with its locus when there are several)
  const pn = [S.active, ...S.panels].find(p => p.msg) || null;
  if (S.panels.some(p => p.loading)) { el.hidden = false; el.className = 'msg'; el.innerHTML = '<span class="spin"></span>' + esc(t('loading')); return; }
  if (!S.contigs) { el.hidden = true; return; }
  if (pn) {
    el.hidden = false; el.className = 'msg' + (pn.msg.error ? ' err' : '');
    el.textContent = (S.panels.length > 1 ? panelLocus(pn) + ': ' : '') + pn.msg.text;
    if (pn.msg.action) { const b = document.createElement('button'); b.className = 'btn'; b.textContent = pn.msg.action; b.onclick = () => { if (!S.panels.includes(pn)) return; usePanel(pn); if (pn.msg.kind === 'reads') S.forceReads = true; else S.forceLoad = true; S.msg = null; ensureData(); }; el.append(' ', b); }
    return;
  }
  el.hidden = true;
}

function updateStatus() {
  const st = S.stats;
  let sh = null; st.reads = 0;
  forEachPanel(() => S.tracks.forEach(T => {
    if (T.data) st.reads += T.data.total;
    if (T.shown) { sh = sh || { sampled: false, n: 0 }; sh.sampled = sh.sampled || T.shown.sampled; sh.n += T.shown.reads.length; }
  }));
  let s = '';
  // median of recent frames: one slow frame (first draw, a busy moment) does not stick in the status
  const med = frameTimes.length ? [...frameTimes].sort((a, b) => a - b)[frameTimes.length >> 1] : 0;
  if (sh) s = t('status', { reads: fmtInt(st.reads), sampled: sh.sampled ? t('status.sampled', { n: fmtInt(sh.n) }) : '', load: Math.round(st.loadMs), build: Math.round(st.buildMs), frame: med.toFixed(1) });
  if (sh && med > 40 && st.parts) s += ' (' + Object.entries(st.parts).map(([k, v]) => t('part.' + k) + ' ' + Math.round(v)).join(', ') + ')';
  if (S.refFromMD && sh) s += ' · ' + t('ref.fromMd');
  const el = $('status'); el.textContent = s;
  el.title = 'WebGL: ' + (GL_RENDERER || '—') + (GL_SOFTWARE ? ' · ' + t('gl.software') : '');
}

// ======================= Locus =======================
// Locus of the current panel, as typed in the field.
function locusText() {
  const s = Math.max(0, Math.round(S.view.start)), e = Math.min(refLen(), Math.round(viewEnd()));
  return `${S.contigs[S.view.refId].name}:${fmtInt(s + 1)}-${fmtInt(e)}`;
}
function panelLocus(pn) { const prev = CUR; usePanel(pn); const s = locusText(); usePanel(prev); return s; }
// The field lists every panel's locus, as IGV does; typing several loci opens one panel for each.
// The contig list next to the locus field: chromosomes first, other contigs (alts, unplaced) after.
let contigSelFor = null;
function updateContigSel() {
  const el = $('contigSel');
  if (!S.contigs) { el.hidden = true; contigSelFor = null; return; }
  if (contigSelFor !== S.contigs) {
    contigSelFor = S.contigs;
    const main = /^(chr)?([0-9]{1,2}|x|y|m|mt|w|z)$/i, opt = (c, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = c.name; return o; };
    const a = [], b = [];
    S.contigs.forEach((c, i) => (main.test(c.name) ? a : b).push(opt(c, i)));
    el.replaceChildren(...a);
    if (b.length) { const g = document.createElement('optgroup'); g.label = t('contig.other'); g.append(...b.slice(0, 5000)); el.append(g); }
    el.hidden = false;
  }
  if (S.active) el.value = String(S.active.view.refId);
}
$('contigSel').onchange = e => {
  const id = +e.target.value; if (!S.contigs || !S.contigs[id]) return;
  e.target.blur(); navPush(); hideCard(); setPanels([{ id, s: 0, e: S.contigs[id].len }]);
};
function syncLocus() {
  updateContigSel();
  if (!S.contigs || document.activeElement === $('locus')) return;
  $('locus').value = S.panels.map(panelLocus).join('  ');
  const prev = CUR; usePanel(S.active);
  $('span').textContent = fmtBp(Math.min(refLen(), viewEnd()) - Math.max(0, S.view.start));
  usePanel(prev);
}
// A gene, transcript or feature name in the open annotation tracks: the span of everything named so
// (all transcripts of a gene) on the contig of the first match. Names are indexed per track on the
// first search (GTF / GFF3: gene_name, gene_id, transcript_id, transcript_name, Name, ID; versions
// ignored; BED: the name column).
function trackNames(a) {
  if (a.names) return a.names;
  const m = new Map(), key = v => String(v).toUpperCase().replace(/\.\d+$/, '');
  for (const [chr, c] of a.ix.byChr || []) for (const f of c.list) {
    const ks = new Set([f.name]);
    if (f.attrs) for (const k of ['gene_name', 'gene_id', 'transcript_id', 'transcript_name', 'Name', 'ID', 'gene']) if (f.attrs[k]) ks.add(f.attrs[k]);
    for (const k of ks) { if (!k) continue; const kk = key(k); if (!m.has(kk)) m.set(kk, []); m.get(kk).push([chr, f.start, f.end]); }
  }
  return (a.names = m);
}
function findInTracks(q) {
  const k = String(q).toUpperCase().replace(/\.\d+$/, '');
  for (const a of ANN.tracks) {
    if (!a.ix || !a.ix.byChr) continue;
    const hits = trackNames(a).get(k); if (!hits || !hits.length) continue;
    const id = contigId(hits[0][0]); if (id < 0) continue;
    const on = hits.filter(h => h[0] === hits[0][0]);
    return { id, s: Math.min(...on.map(h => h[1])), e: Math.max(...on.map(h => h[2])) };
  }
  return null;
}
async function findInBigBeds(q) {
  for (const a of ANN.tracks) {
    if (!a.bigbed || !a.bigbed.extra.length) continue;
    let hits = []; try { hits = await a.bigbed.findName(q); } catch (e) { continue; }
    if (!hits.length) continue;
    const id = contigId(hits[0].chr); if (id < 0) continue;
    const on = hits.filter(h => h.chr === hits[0].chr), s = Math.min(...on.map(h => h.start)), e = Math.max(...on.map(h => h.end));
    const pad = Math.max(50, Math.round((e - s) * 0.05));
    return { id, s: Math.max(0, s - pad), e: Math.min(S.contigs[id].len, e + pad) };
  }
  return null;
}
function parseLocus(str) {
  if (typeof str !== 'string' || str.length > 300) return null;
  str = str.trim().replace(/[  \s]/g, '').replace(/[–—]/g, '-');
  const m = str.match(/^([^:]+?)(?::([\d,.]+)(?:-([\d,.]+))?)?$/);
  if (!m) return null;
  const id = contigId(m[1]);
  if (id < 0) {
    // not a contig: a gene symbol or a MANE transcript id (ENST…, NM_…)
    if (!m[2] && GENES.ready) {
      const tx = findGene(m[1])[0];
      if (tx && !genesActive()) return { error: t('locus.genesGrch38') };
      const gid = tx ? contigId(tx.chr) : -1;
      if (gid >= 0) { const pad = Math.max(50, Math.round((tx.end - tx.start) * 0.05)); return { id: gid, s: Math.max(0, tx.start - pad), e: Math.min(S.contigs[gid].len, tx.end + pad), gene: tx }; }
    }
    // not in MANE: a name in an open annotation track (GTF / GFF3 gene or transcript, BED name)
    if (!m[2]) { const f = findInTracks(m[1]); if (f) { const pad = Math.max(50, Math.round((f.e - f.s) * 0.05)); return { id: f.id, s: Math.max(0, f.s - pad), e: Math.min(S.contigs[f.id].len, f.e + pad) }; } }
    return { error: t(GENES.ready ? 'locus.noContigGene' : 'locus.noContig', { name: m[1] }) };
  }
  const num = x => parseInt(x.replace(/[,.]/g, ''), 10);
  const L = S.contigs[id].len;
  if (!m[2]) return { id, s: 0, e: L };
  // positions are 1-based in the text; out-of-range values are clamped to the contig
  const clamp = v => Math.max(0, Math.min(L, v));
  const a = num(m[2]) - 1;
  if (!Number.isSafeInteger(a)) return null;
  if (!m[3]) { const c = clamp(a); return { id, s: c - 50, e: c + 51, center: c }; }
  const b = num(m[3]);
  if (!Number.isSafeInteger(b)) return null;
  // "500-100" means the same region as "100-500"
  const s = clamp(Math.min(a, b - 1)), e = clamp(Math.max(a + 1, b));
  return { id, s, e: Math.max(e, s + 1) };
}

// One locus, or several separated by spaces (one panel each). Returns a list, { error } or null.
function parseLoci(str) {
  const one = parseLocus(str);
  if (one && !one.error) return [one];
  const toks = String(str).trim().split(/[\s;]+/).filter(Boolean);
  if (toks.length < 2) return one;
  const list = [];
  for (const x of toks) { const l = parseLocus(x); if (!l || l.error) return l; list.push(l); }
  return list;
}

// ======================= Input =======================
let drag = null;
// Genome gestures only start on the canvas itself: panels, cards and messages on top of
// the stage keep their own clicks, scrolling and text selection.
const onCanvas = e => e.target === ov;
// The ruler band (coordinates + reference bases): drag selects a region to zoom into, as in IGV;
// a plain click centers the view there.
const inRuler = y => y >= panelHdr() && y < geneTop();
const inGenes = y => geneH() > 0 && y >= geneTop() && y < geneTop() + GENE_H;
const clampX = x => Math.max(0, Math.min(W, x));
function setActive(pn) { if (S.active !== pn) { S.active = pn; syncLocus(); draw(); } }
// Hints for the parts of the canvas that do something on click: the browser's own tooltip, which
// shows only after the pointer rests for a moment, never while moving; none over the reads.
// ---- Moving tracks up and down: an annotation track by its name line, a sample by its name label
// (not by ×, nor by the coverage / reads switches). The item is dropped between the others; nothing is
// reloaded.
function moveHandle(L) {
  if (stackItems().length < 2) return null;
  const lastPn = CUR === S.panels[S.panels.length - 1];
  const a = annAt(L.y);
  if (a) return a.lbl && !(lastPn && L.x > W - 24) ? a : null;
  const ti = trackAtY(L.y); if (ti < 0) return null;
  const g = trackGeom(ti), T = S.tracks[ti];
  if (inCovY(g, L.y)) return L.y < g.covTop + 14 && L.x < (T._covLblW || 60) ? covItem(T) : null; // the coverage, by its label
  if (!g.lbl || L.y < g.readsTop || L.y >= g.readsTop + LABEL_H || L.x > (T._lblW || 0)) return null;
  return T;
}
function dropIndex(y) {
  const L = stackLayout(), top = covTop() - (S.vscroll || 0); let k = 0;
  for (const o of L.items) { const y0 = top + L.y.get(o), h = L.h.get(o); if (y > y0 + h / 2) k++; }
  return k;
}
function moveTrack(item, k) {
  const L = stackLayout(), ord = S.order, tgt = L.items[k];
  if (tgt === item || L.items[k - 1] === item) return; // dropped where it was
  ord.splice(ord.indexOf(item), 1);
  if (tgt) ord.splice(ord.indexOf(tgt), 0, item); else ord.splice(ord.indexOf(L.items[L.items.length - 1]) + 1, 0, item);
  clampVScroll(); draw();
}
function drawMoveMark() {
  const m = S.moving; if (!m || !m.on) return;
  const L = stackLayout(), top = covTop() - (S.vscroll || 0), k = dropIndex(m.y);
  if (!L.y.has(m.item)) return;
  const y0 = top + L.y.get(m.item), h = L.h.get(m.item);
  ctx.save(); ctx.fillStyle = COL.css.accent; ctx.globalAlpha = 0.08; ctx.fillRect(0, y0, W, h); ctx.globalAlpha = 1;
  const y = k < L.items.length ? top + L.y.get(L.items[k]) : top + L.total;
  ctx.fillRect(0, Math.max(covTop(), Math.min(H - 3, y - 1.5)), W, 3); ctx.restore();
}
function zoneOf(L) {
  if (L.y < panelHdr()) return '';
  if (moveHandle(L)) return 'tip.moveTrack';
  if (inRuler(L.y)) return 'tip.ruler';
  if (inGenes(L.y)) return 'tip.genes';
  { const a = annAt(L.y); if (a) return a.lbl && L.x > W - 24 && CUR === S.panels[S.panels.length - 1] ? 'tip.closeTrack' : a.kind === 'signal' ? 'tip.signal' : 'tip.ann'; }
  const ti = trackAtY(L.y); if (ti < 0) return '';
  const g = trackGeom(ti);
  if (inCovY(g, L.y)) { const sh = S.tracks[ti].shown; return sh && sh.cov.estimate ? 'tip.covEst' : 'tip.cov'; }
  if (g.lbl && L.y >= g.readsTop && L.y < g.readsTop + LABEL_H && CUR === S.panels[S.panels.length - 1]) {
    if (L.x > W - 24) return 'tip.closeSample';
    const b = S.tracks[ti] && S.tracks[ti]._tog && S.tracks[ti]._tog.find(b => L.x >= b.x0 && L.x < b.x1);
    if (b) return 'tip.tog.' + b.k;
  }
  return '';
}
let zoneKey = '';
function zoneTip(k) { if (k === zoneKey) return; zoneKey = k; ov.title = k ? t(k) : ''; }
let ideoDrag = false;
stage.addEventListener('pointerdown', e => {
  if (e.button !== 0 || !S.contigs || !onCanvas(e)) return;
  if (e.offsetY < ideoH()) { stage.setPointerCapture(e.pointerId); ideoDrag = true; navPush(); ideoGo(e.offsetX); return; } // the chromosome map
  const L = local(e), pn = L.pn;
  setActive(pn);
  if (L.y < panelHdr()) { if (L.x > W - 22) closePanel(pn); return; } // a panel's header: × closes it
  stage.setPointerCapture(e.pointerId);
  if (inRuler(L.y)) { S.rubber = { x0: clampX(L.x), x1: clampX(L.x), moved: false }; draw(); return; }
  { const item = moveHandle(L); if (item) { drag = { pn, x: e.clientX, y: e.clientY, move: item, moved: false }; return; } }
  const ti = trackAtY(L.y), T = S.tracks[ti];
  drag = { pn, x: e.clientX, y: e.clientY, sx: S.view.start, T, ti, sc: T ? T.scroll : 0, vs: S.vscroll || 0, moved: false, inReads: !!T && inReadsY(trackGeom(ti), L.y) };
});
stage.addEventListener('pointermove', e => {
  if (ideoDrag) { ideoGo(e.offsetX); return; }
  const rp = S.panels.find(p => p.rubber);
  if (rp) {
    usePanel(rp);
    S.rubber.x1 = clampX(e.offsetX - rp.x0);
    if (Math.abs(S.rubber.x1 - S.rubber.x0) > 3) S.rubber.moved = true;
    draw(); return;
  }
  if (!drag) { if (!S.contigs || !onCanvas(e)) { stage.style.cursor = ''; return; } if (e.offsetY < ideoH()) { stage.style.cursor = 'pointer'; zoneTip('tip.ideo'); return; } const L = local(e); stage.style.cursor = inRuler(L.y) ? 'crosshair' : L.y < panelHdr() && L.x > W - 22 ? 'pointer' : moveHandle(L) ? 'grab' : ''; zoneTip(zoneOf(L)); return; }
  if (!S.panels.includes(drag.pn)) { drag = null; return; }
  usePanel(drag.pn);
  if (drag.move) { // moving a track: follows the pointer, dropped on release
    if (!drag.moved && Math.abs(e.clientY - drag.y) > 4) { drag.moved = true; stage.style.cursor = 'grabbing'; }
    if (drag.moved) { S.moving = { item: drag.move, y: local(e).y, on: true }; draw(); }
    return;
  }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) { if (!drag.moved) stage.style.cursor = 'grabbing'; drag.moved = true; }
  if (!drag.moved) return;
  S.view.start = drag.sx - dx * S.view.bpPerPx; clampView();
  if (drag.inReads && S.tracks[drag.ti] === drag.T) { drag.T.scroll = drag.sc - dy; clampTrackScroll(drag.T, drag.ti); }
  else if (!drag.inReads) { S.vscroll = drag.vs - dy; clampVScroll(); } // over a coverage track or a header: the whole stack moves
  requestLoad(); draw(); syncLocus();
});
stage.addEventListener('pointercancel', () => { ideoDrag = false; });
stage.addEventListener('pointercancel', () => { for (const p of S.panels) p.rubber = null; drag = null; S.moving = null; stage.style.cursor = ''; draw(); });
stage.addEventListener('pointerup', e => {
  if (ideoDrag) { ideoDrag = false; return; }
  const rp = S.panels.find(p => p.rubber);
  if (rp) {
    usePanel(rp);
    const r = S.rubber; S.rubber = null;
    const a = S.view.start + Math.min(r.x0, r.x1) * S.view.bpPerPx, b = S.view.start + Math.max(r.x0, r.x1) * S.view.bpPerPx;
    if (r.moved) goto(S.view.refId, Math.floor(a), Math.ceil(b));
    else { const c = S.view.start + r.x0 * S.view.bpPerPx, span = W * S.view.bpPerPx; goto(S.view.refId, c - span / 2, c + span / 2); }
    return;
  }
  if (!drag) return;
  const d = drag; drag = null; stage.style.cursor = '';
  if (d.move && d.moved) { const m = S.moving; S.moving = null; if (m && S.panels.includes(d.pn)) { usePanel(d.pn); moveTrack(d.move, dropIndex(m.y)); } else draw(); return; }
  if (!S.panels.includes(d.pn)) return;
  usePanel(d.pn);
  if (!d.moved) onClick(e.offsetX - d.pn.x0, e.offsetY, e.offsetX);
});
stage.addEventListener('dblclick', e => { if (!S.contigs || !onCanvas(e)) return; const L = local(e); if (L.y >= panelHdr()) zoomAt(L.x, 0.5); });
stage.addEventListener('wheel', e => {
  if (!S.contigs || !onCanvas(e)) return;
  closeMenu();
  e.preventDefault();
  const L = local(e);
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, dx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
  if (e.ctrlKey || e.metaKey) { zoomAt(L.x, Math.exp(dy * 0.01)); return; }
  if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) { pan(e.shiftKey ? dy : dx); return; }
  // over the reads: the sample's own rows, and once they reach their end, the whole stack of samples;
  // over coverage or a header: the stack
  const ti = trackAtY(L.y), T = S.tracks[ti];
  if (!T || !inReadsY(trackGeom(ti), L.y)) { vscrollBy(dy); return; }
  const before = T.scroll; T.scroll += dy; clampTrackScroll(T, ti);
  const rest = dy - (T.scroll - before);
  if (Math.abs(rest) >= 1) vscrollBy(rest);
  draw();
}, { passive: false });

function hitTest(x, y) {
  const ti = trackAtY(y), T = S.tracks[ti]; if (!T || !T.shown) return null;
  const sh = T.shown, tg = trackGeom(ti);
  const rt = tg.readsTop, rh = P.readHeight, gg = groupGap();
  if (tg.noReads || y < rt || y > tg.bottom) return null;
  for (let gi = 0; gi < sh.groups.length; gi++) {
    const g = sh.groups[gi];
    const gy = rt + gg + g.start * rh + gi * gg - T.scroll;
    const ri = Math.floor((y - gy) / rh);
    if (ri < 0 || ri >= g.rows.length) continue;
    const bp = S.view.start + x * S.view.bpPerPx, slop = 2 * S.view.bpPerPx;
    const row = g.rows[ri];
    let lo = 0, hi = row.length - 1, best = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (row[m].pos <= bp + slop) { best = m; lo = m + 1; } else hi = m - 1; }
    for (let k = best; k != null && k >= 0 && k >= best - 3; k--) {
      if (row[k].end + slop <= bp) continue;
      const rs = readsOf(row[k]);
      const ext = r => readExtent(r, P.showSoftClips);
      const hit = rs.find(r => { const [a, b] = ext(r); return a - slop <= bp && b + slop > bp; })
        || rs.reduce((a, r) => { const [ra, rb] = ext(r), [aa, ab] = ext(a); return Math.min(Math.abs(ra - bp), Math.abs(rb - bp)) < Math.min(Math.abs(aa - bp), Math.abs(ab - bp)) ? r : a; });
      return { T, rec: hit, row: g.start + ri, gi };
    }
  }
  return null;
}

// Show or hide a sample's coverage or reads. Only the drawing changes: the reads stay loaded (the
// coverage is counted from them), so turning them back on is instant.
function toggleSamplePart(T, k) {
  if (k === 'cov') T.hideCov = !T.hideCov; else T.hideReads = !T.hideReads;
  hideCard(); S.selected = null; clampVScroll(); draw();
}
// x: inside the current panel; gx: on the whole view (where the card goes).
function onClick(x, y, gx) {
  { const a = annAt(y); if (a) { annClick(a, x, y, gx); return; } }
  if (inGenes(y)) { const h = geneHit(x, y); if (h) { S.selected = null; S.hl = null; showGeneCard(h, Math.floor(S.view.start + x * S.view.bpPerPx), gx, y); } else hideCard(); draw(); return; }
  const ti = trackAtY(y);
  if (ti >= 0) { const g = trackGeom(ti), T = S.tracks[ti]; if (g.lbl && y >= g.readsTop && y < g.readsTop + LABEL_H && CUR === S.panels[S.panels.length - 1]) {
    if (x > W - 24) { closeTrack(T); return; }
    const b = T._tog && T._tog.find(b => x >= b.x0 && x < b.x1);
    if (b) { toggleSamplePart(T, b.k); return; }
  } }
  if (ti >= 0) { const g = trackGeom(ti); if (inCovY(g, y)) { S.selected = null; S.hl = null; showCoverageCard(S.tracks[ti], Math.floor(S.view.start + x * S.view.bpPerPx), gx, y); draw(); return; } }
  const h = hitTest(x, y);
  if (!h) { S.selected = null; S.hl = null; hideCard(); draw(); return; }
  S.selected = Object.assign(h, { pn: CUR }); S.hl = { name: h.rec.name, id: h.T.id };
  // a click on an insertion mark (within a few pixels of it) shows the inserted bases
  const ins = insertionAt(h.rec, x);
  if (ins) showInsCard(h.rec, h.T, ins, gx, y); else showCard(h.rec, h.T, x, gx, y);
  draw();
}

const FLAG_BITS = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
// ---- Read details, laid out like IGV's popup: "key = value" lines in blocks ----
function readBaseAt(rec, qi) { const b = rec.seq[qi >> 1]; return '=ACMGRSVTWYHKDBN'.charCodeAt(qi & 1 ? b & 15 : b >> 4); }
function rgSamples(bam) {
  if (bam._rg) return bam._rg;
  const m = new Map();
  for (const line of bam.headerText.split('\n')) if (line.startsWith('@RG')) { const id = line.match(/\tID:([^\t]+)/), sm = line.match(/\tSM:([^\t]+)/); if (id) m.set(id[1], sm ? sm[1] : ''); }
  return (bam._rg = m);
}
// Contig name as shown: the reference's name for contigs matched to it, the BAM's otherwise.
function contigName(bamRef, T) { const v = T.back[bamRef]; return v >= 0 ? S.contigs[v].name : T.bam.refs[bamRef].name; }
// The loaded mate of a read: in the current panel's window, or else in another panel's.
function findMate(rec, T) {
  if (!(rec.flag & 1)) return null;
  const want = rec.flag & 64 ? 128 : 64, look = () => T.data ? T.data.reads.find(r => r !== rec && r.name === rec.name && (r.flag & want) && !(r.flag & 0x900)) || null : null;
  let m = look();
  if (!m) forEachPanel(() => { if (!m) m = look(); });
  return m;
}
// Pair orientation as IGV writes it: strand + read number of the left read, then of the right one.
function pairOrientation2(rec) {
  if (!(rec.flag & 1) || rec.flag & 8 || rec.mateRef !== rec.refID) return '';
  const me = (rec.flag & 16 ? 'R' : 'F') + (rec.flag & 64 ? '1' : '2'), mate = (rec.flag & 32 ? 'R' : 'F') + (rec.flag & 64 ? '2' : '1');
  return rec.pos <= rec.matePos ? me + mate : mate + me;
}
// Lines of one alignment: ['kv', key, value] | ['sep'] | ['txt', text].
function alignmentLines(rec, T) {
  const L = [], kv = (k, v) => L.push(['kv', k, v]), tags = recTags(rec), f = rec.flag;
  const strand = r => (r.flag & 16 ? '(-)' : '(+)');
  kv(t('card.readName'), rec.name);
  if (tags.RG !== undefined) { const sm = rgSamples(T.bam).get(String(tags.RG)); if (sm) kv(t('card.sample'), sm); kv(t('card.rg'), tags.RG); }
  kv(t('card.readLen'), rec.lseq + 'bp');
  kv(t('card.flags'), f);
  L.push(['sep']);
  kv(t('card.mapping'), (f & 256 ? t('card.secondary') : f & 2048 ? t('card.supplementary') : t('card.primary')) + ' @ MAPQ ' + rec.mapq);
  if (f & 1024) kv(t('card.dup'), t('card.yes'));
  if (f & 512) kv(t('card.qcfail'), t('card.yes'));
  kv(t('card.refSpan'), `${contigName(rec.refID, T)}:${fmtInt(rec.pos + 1)}-${fmtInt(rec.end)} ${strand(rec)} = ${rec.end - rec.pos}bp`);
  kv(t('card.cigar'), cigarString(rec));
  const [sl, sr] = clipLens(rec), [hl, hr] = hardClipLens(rec), clip = [];
  if (sl || hl) clip.push(t('card.left') + ' ' + [sl ? sl + ' ' + t('card.soft') : '', hl ? hl + ' ' + t('card.hard') : ''].filter(Boolean).join(', '));
  if (sr || hr) clip.push(t('card.right') + ' ' + [sr ? sr + ' ' + t('card.soft') : '', hr ? hr + ' ' + t('card.hard') : ''].filter(Boolean).join(', '));
  kv(t('card.clipping'), clip.length ? clip.join('; ') : t('card.none'));
  if (f & 1) {
    L.push(['sep']);
    const mapped = !(f & 8) && rec.mateRef >= 0;
    kv(t('card.mateMapped'), mapped ? t('card.yes') : t('card.no'));
    if (mapped) kv(t('card.mateStart'), `${contigName(rec.mateRef, T)}:${fmtInt(rec.matePos + 1)} ${f & 32 ? '(-)' : '(+)'}`);
    kv(t('card.insert'), rec.tlen);
    L.push(['txt', f & 64 ? t('card.first') : f & 128 ? t('card.second') : '']);
    const po = pairOrientation2(rec); if (po) kv(t('card.pairOr'), po);
  }
  L.push(['sep']);
  const hidden = [];
  for (const k of Object.keys(tags)) { if (k === 'RG') { hidden.push(k); continue; } kv(k, Array.isArray(tags[k]) ? tags[k].join(',') : tags[k]); }
  if (hidden.length) L.push(['txt', t('card.hidden') + ': ' + hidden.join(', ')]);
  return L;
}
// The clicked base: Location and "Base = A @ QV 14", as IGV shows them under the clicked read.
// Does a read have a base or a deletion at a position (soft clips count when they are shown)?
function covers(rec, pos) { if (queryAt(rec, pos)) return true; if (!P.showSoftClips) return false; const [a, b] = readExtent(rec, true); return pos >= a && pos < b; }
function baseLines(rec, pos) {
  const L = [['kv', t('card.location'), `${S.contigs[S.view.refId].name}:${fmtInt(pos + 1)}`]];
  const [cl, cr] = clipLens(rec);
  let qi = null, note = '';
  const at = queryAt(rec, pos);
  if (at && at.del) { L.push(['kv', t('card.base'), t('card.deletion')]); return L; }
  if (at) qi = at.qi;
  else if (P.showSoftClips && pos < rec.pos && pos >= rec.pos - cl) { qi = pos - (rec.pos - cl); note = ' (' + t('card.softclip') + ')'; }
  else if (P.showSoftClips && pos >= rec.end && pos < rec.end + cr) { qi = rec.lseq - cr + (pos - rec.end); note = ' (' + t('card.softclip') + ')'; }
  if (qi != null && rec.lseq) { const q = rec.qual[qi]; L.push(['kv', t('card.base'), String.fromCharCode(readBaseAt(rec, qi)) + (q === 255 ? '' : ' @ QV ' + q) + note]); }
  return L;
}
function linesHtml(lines, cls) {
  return lines.map(l => l[0] === 'sep' ? '<div class="sep"></div>' : l[0] === 'txt' ? (l[1] ? `<div class="ln">${esc(l[1])}</div>` : '')
    : `<div class="ln${cls ? ' ' + cls : ''}">${esc(l[1])} = ${esc(String(l[2]))}</div>`).join('');
}
function linesText(lines) { return lines.map(l => l[0] === 'sep' ? '----------------------' : l[0] === 'txt' ? l[1] : `${l[1]} = ${l[2]}`).filter(x => x !== '').join('\n'); }

let cardState = null;
function showCard(rec, T, x, gx, y) { cardState = { rec, T, x: gx, y, pos: Math.floor(S.view.start + x * S.view.bpPerPx), pn: CUR }; renderCard(true); }
function renderCard(place) {
  if (!S.panels.includes(cardState.pn)) { hideCard(); return; }
  usePanel(cardState.pn);
  const { rec, T, x, y, pos } = cardState, c = $('card');
  const paired = !!(rec.flag & 1) && !(rec.flag & 0x900);
  const mate = paired && P.cardPair ? findMate(rec, T) : null;
  const cols = [];
  if (P.cardPair && paired) {
    const mateRec = mate;
    const left = !mateRec || rec.pos <= mateRec.pos ? rec : mateRec, right = left === rec ? mateRec : rec;
    for (const [r, title] of [[left, t('card.leftAln')], [right, t('card.rightAln')]]) {
      if (!r) { cols.push({ title, lines: [['txt', (rec.flag & 8) ? t('card.mateUnmapped2') : mateSampledOut(rec, T) ? t('card.mateSampled') : t('card.mateNotLoaded')]], base: null }); continue; }
      // the clicked position in both reads: overlapping mates show one letter on screen, both here
      cols.push({ title, lines: alignmentLines(r, T), base: r === rec || covers(r, pos) ? baseLines(r, pos) : null });
    }
  } else cols.push({ title: '', lines: alignmentLines(rec, T), base: baseLines(rec, pos) });
  const seg = paired ? `<div class="seg" role="group" aria-label="${esc(t('card.show'))}"><button class="btn${P.cardPair ? '' : ' on'}" data-pair="0" aria-pressed="${!P.cardPair}">${esc(t('card.showRead'))}</button><button class="btn${P.cardPair ? ' on' : ''}" data-pair="1" aria-pressed="${P.cardPair}">${esc(t('card.showPair'))}</button></div>` : '';
  const goMate = paired && rec.mateRef >= 0 && !(rec.flag & 8);
  c.classList.toggle('wide', cols.length > 1);
  c.classList.remove('narrow');
  // top row: Read / Read and mate on the left, × on the right
  const head = '<div class="card-head">' + seg + '<button class="btn card-x" id="closeCard" aria-label="' + esc(t('btn.close')) + '" title="' + esc(t('btn.close')) + '">×</button></div>';
  c.innerHTML = head + `<div class="cols" style="--n:${cols.length}">` + cols.map(col =>
    `<div class="col">${col.title ? `<h3>${esc(col.title)}</h3>` : ''}${linesHtml(col.lines)}${col.base ? '<div class="loc">' + linesHtml(col.base, 'b') + '</div>' : ''}</div>`).join('') + '</div>' +
    `<div class="card-actions">${goMate ? `<button class="btn" id="toMate">${esc(t('card.toMate'))}</button><button class="btn" id="mateSplit">${esc(t('card.mateSplit'))}</button>` : ''}<button class="btn" id="copyRead">${esc(t('card.copy'))}</button></div>`;
  c.hidden = false;
  if (place) placeCard(x, y);
  else if (!cardPos) { // keep it on screen after a width change (unless the user put it somewhere)
    const r = stage.getBoundingClientRect(), cw = c.offsetWidth;
    c.style.left = Math.max(8, Math.min(r.width - cw - 8, parseFloat(c.style.left) || 8)) + 'px';
  }
  tips(c, { '[data-pair="0"]': 'tip.showRead', '[data-pair="1"]': 'tip.showPair', '#toMate': 'tip.toMate', '#mateSplit': 'tip.mateSplit', '#copyRead': 'tip.copyCard' });
  c.querySelectorAll('[data-pair]').forEach(b => b.onclick = () => { P.cardPair = b.dataset.pair === '1'; saveProfile(); renderCard(false); });
  $('closeCard').onclick = () => { S.selected = null; hideCard(); draw(); };
  $('copyRead').onclick = () => {
    const txt = cols.map(col => (col.title ? col.title + '\n' : '') + linesText(col.lines) + (col.base ? '\n' + linesText(col.base) : '')).join('\n\n');
    navigator.clipboard.writeText(txt).then(() => toast(t('copied')), () => toast(t('copyFail')));
  };
  if (goMate) $('mateSplit').onclick = () => { if (!S.panels.includes(cardState.pn)) return; usePanel(cardState.pn); hideCard(); openMatePanel(rec, T); draw(); };
  if (goMate) $('toMate').onclick = () => {
    if (!S.panels.includes(cardState.pn)) return;
    usePanel(cardState.pn); hideCard(); S.selected = null;
    const v = T.back[rec.mateRef];
    if (v < 0) { toast(t('sample.mateNoContig', { name: T.bam.refs[rec.mateRef].name })); draw(); return; }
    navPush();
    // a mate left out by downsampling: reload this panel keeping it
    if (!findMate(rec, T)) { keepRead(CUR, T, rec.name); S.hl = CUR.focusName = { name: rec.name, id: T.id }; S.data = null; for (const X of S.tracks) X.data = null; }
    goto(v, rec.matePos - 150, rec.matePos + 300);
  };
}
function tips(root, map) { for (const [sel, k] of Object.entries(map)) { const el = root.querySelector(sel); if (el) el.title = t(k); } }
// the mate lies in the loaded window, in a stretch where downsampling left reads out
function mateSampledOut(rec, T) {
  const d = S.data, v = T.back[rec.mateRef];
  if (!d || v !== d.refId || rec.matePos < d.start || rec.matePos >= d.end || !T.data) return false;
  return T.data.sampled.some(([a, b]) => rec.matePos >= a && rec.matePos < b);
}
function hideCard() { $('card').hidden = true; cardState = null; }
// ---- Coverage at a position, as IGV shows it: counts of A, C, G, T, N by strand, deletions and
// insertions. Counted from every read at that position (read again from the file, so downsampling
// does not change the numbers); the load-time filters (duplicates, MAPQ ...) apply as in the view.
async function showCoverageCard(T, pos, gx, y) {
  const pn = CUR, refId = S.view.refId, br = T.map[refId], name = S.contigs[refId].name;
  if (br < 0 || pos < 0 || pos >= refLen()) return;
  const refc = S.data ? S.data.ref.at(pos) : 0, where = name + ':' + fmtInt(pos + 1);
  const c = $('card'), tok = {};
  // one top row: the position, Copy, ×
  const head = copy => '<div class="card-head"><span class="card-title">' + esc(where) + '</span>' + (copy ? '<button class="btn card-btn" id="copyCov">' + esc(t('card.copy')) + '</button>' : '') +
    '<button class="btn card-x" id="closeCard" aria-label="' + esc(t('btn.close')) + '" title="' + esc(t('btn.close')) + '">×</button></div>';
  cardState = { pn, cov: tok, T, pos };
  c.classList.remove('wide'); c.classList.add('narrow');
  c.innerHTML = head(false) + `<div class="ln"><span class="spin"></span>${esc(t('loading'))}</div>`;
  c.hidden = false; placeCard(gx, y); draw();
  $('closeCard').onclick = () => { hideCard(); draw(); };
  let res;
  try { res = await trackFetch(T, br, pos, pos + 1, { filters: P.filters, downsample: null }, {}); }
  catch (e) { if (cardState && cardState.cov === tok) c.querySelector('.ln:last-child').textContent = errText(e); return; }
  if (!cardState || cardState.cov !== tok) return; // closed or replaced meanwhile
  // per base: [forward, reverse, quality sum, quality count]
  const N = { 65: [0, 0, 0, 0], 67: [0, 0, 0, 0], 71: [0, 0, 0, 0], 84: [0, 0, 0, 0], 78: [0, 0, 0, 0] }, del = [0, 0], ins = [0, 0];
  for (const r of res.reads) {
    const s = r.flag & 16 ? 1 : 0;
    // an insertion right after this base
    let rp = r.pos; for (const cg of r.cigar) { const op = cg & 15, n = cg >>> 4; if (op === 1 && rp === pos + 1) { ins[s]++; break; } if (op === 0 || op === 2 || op === 3 || op === 7 || op === 8) rp += n; if (rp > pos + 1) break; }
    const at = queryAt(r, pos); if (!at) continue;
    if (at.del) { del[s]++; continue; }
    if (!r.lseq) continue;
    let b = readBaseAt(r, at.qi); if (!N[b]) b = 78;
    N[b][s]++; const q = r.qual[at.qi]; if (q !== 255) { N[b][2] += q; N[b][3]++; }
  }
  const total = Object.values(N).reduce((a, v) => a + v[0] + v[1], 0);
  const pct = n => total ? Math.round(n / total * 100) + '%' : '0%';
  const L = [['kv', t('cov.total'), fmtInt(total)]];
  for (const [code, ch] of [[65, 'A'], [67, 'C'], [71, 'G'], [84, 'T'], [78, 'N']]) {
    const [f, rv, qs, qn] = N[code], n = f + rv;
    if (n || code !== 78) L.push(['kv', ch + (code === refc ? ' (' + t('cov.ref') + ')' : ''), `${fmtInt(n)} (${pct(n)}, ${fmtInt(f)}+, ${fmtInt(rv)}−)` + (qn ? ` mQV ${Math.round(qs / qn)}` : '')]);
  }
  L.push(['kv', 'DEL', `${fmtInt(del[0] + del[1])} (${fmtInt(del[0])}+, ${fmtInt(del[1])}−)`], ['kv', 'INS', `${fmtInt(ins[0] + ins[1])} (${fmtInt(ins[0])}+, ${fmtInt(ins[1])}−)`]);
  c.innerHTML = head(true) + linesHtml(L);
  // what the numbers mean, on the lines themselves (mQV is CGV's own, not IGV's)
  for (const el of c.querySelectorAll('.ln')) { const k = el.textContent; el.title = t(/mQV/.test(k) ? 'tip.mqvLine' : /^DEL/.test(k) ? 'tip.del' : /^INS/.test(k) ? 'tip.ins' : /^Total|^Всего/.test(k) ? 'tip.total' : 'tip.baseLine'); }
  tips(c, { '#copyCov': 'tip.copyCard' });
  $('closeCard').onclick = () => { hideCard(); draw(); };
  $('copyCov').onclick = () => navigator.clipboard.writeText(name + ':' + (pos + 1) + '\n' + linesText(L)).then(() => toast(t('copied')), () => toast(t('copyFail')));
}
// ---- Insertions: the mark sits between two reference bases; clicking it shows the inserted bases.
function insertionAt(rec, x) {
  const vs = S.view.start, ppb = 1 / S.view.bpPerPx, tol = Math.max(4, Math.min(8, ppb / 2));
  let best = null, bd = Infinity;
  for (const f of feats(rec)) if (f.t === 1) { const d = Math.abs((f.pos - vs) * ppb - x); if (d <= tol && d < bd) { best = f; bd = d; } }
  return best;
}
function showInsCard(rec, T, f, gx, y) {
  const c = $('card'), name = S.contigs[S.view.refId].name;
  const seq = rec.lseq ? seqOf(rec, f.q0, f.q0 + f.len) : '';
  const qs = []; if (rec.lseq) for (let i = f.q0; i < f.q0 + f.len; i++) if (rec.qual[i] !== 255) qs.push(rec.qual[i]);
  // between the base before (f.pos) and the base after (f.pos + 1), 1-based
  const where = `${name}:${fmtInt(f.pos)}^${fmtInt(f.pos + 1)}`;
  const L = [['kv', t('ins.len'), f.len + ' bp'], ['kv', t('ins.seq'), seq || '—']];
  if (qs.length) L.push(['kv', t('ins.qual'), qs.length <= 40 ? qs.join(', ') : 'mean ' + Math.round(qs.reduce((a, b) => a + b, 0) / qs.length)]);
  L.push(['kv', t('card.readName'), rec.name]);
  cardState = { pn: CUR, ins: f, rec, T, pos: f.pos };
  c.classList.remove('wide'); c.classList.add('narrow');
  c.innerHTML = '<div class="card-head"><span class="card-title">' + esc(where) + '</span><button class="btn card-btn" id="copyIns">' + esc(t('card.copy')) + '</button><button class="btn card-x" id="closeCard" aria-label="' + esc(t('btn.close')) + '" title="' + esc(t('btn.close')) + '">×</button></div>' +
    `<div class="ln b">${esc(t('ins.title'))}</div>${linesHtml(L)}`;
  c.hidden = false; placeCard(gx, y);
  tips(c, { '#copyIns': 'tip.copyIns' });
  $('closeCard').onclick = () => { hideCard(); draw(); };
  const nm = rec.name + (rec.flag & 1 ? (rec.flag & 64 ? '/1' : rec.flag & 128 ? '/2' : '') : '');
  $('copyIns').onclick = () => { if (!seq) return; navigator.clipboard.writeText(`>${nm}_insertion_${name}:${f.pos}^${f.pos + 1}\n${seq}\n`).then(() => toast(t('copied.seq', { n: fmtInt(seq.length) })), () => toast(t('copyFail'))); };
}
// The card opens next to the click, or where it was dragged to last (kept until the page is closed,
// never stored). It is dragged by its top row.
let cardPos = null;
function placeCard(x, y) {
  const c = $('card'), r = stage.getBoundingClientRect(), cw = c.offsetWidth, ch = c.offsetHeight;
  // where the user dragged it, as it is, even partly off screen
  if (cardPos) { c.style.left = cardPos.left + 'px'; c.style.top = cardPos.top + 'px'; return; }
  c.style.left = Math.max(8, Math.min(r.width - cw - 8, x + 14)) + 'px';
  c.style.top = Math.max(8, Math.min(r.height - ch - 8, y + 14)) + 'px';
}
{
  const c = $('card'); let d = null;
  c.addEventListener('pointerdown', e => {
    // the header's free space drags the card; its text (the position) can be selected and copied
    if (e.button !== 0 || !e.target.closest('.card-head') || e.target.closest('button, .card-title')) return;
    d = { x: e.clientX, y: e.clientY, left: parseFloat(c.style.left) || 0, top: parseFloat(c.style.top) || 0 };
    c.setPointerCapture(e.pointerId); c.classList.add('dragging'); e.preventDefault();
  });
  c.addEventListener('pointermove', e => {
    if (!d) return;
    const r = stage.getBoundingClientRect();
    // free placement; only enough of the top row stays inside to grab it again
    const left = Math.max(60 - c.offsetWidth, Math.min(r.width - 60, d.left + e.clientX - d.x)), top = Math.max(0, Math.min(r.height - 30, d.top + e.clientY - d.y));
    c.style.left = left + 'px'; c.style.top = top + 'px'; cardPos = { left, top };
  });
  const end = () => { d = null; c.classList.remove('dragging'); };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
}

document.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (!S.contigs) return;
  usePanel(S.active); // keys act on the active panel
  if (e.key === 'ArrowLeft') pan(-W * 0.15);
  else if (e.key === 'ArrowRight') pan(W * 0.15);
  else if (e.key === 'PageDown' || e.key === 'PageUp') vscrollBy((e.key === 'PageDown' ? 1 : -1) * (H - covTop()) * 0.9);
  else if (e.key === 'ArrowUp') { for (const T of S.tracks) T.scroll -= 60; clampScroll(); draw(); }
  else if (e.key === 'ArrowDown') { for (const T of S.tracks) T.scroll += 60; clampScroll(); draw(); }
  else if (e.key === '+' || e.key === '=') zoomAll(0.5);
  else if (e.key === '-' || e.key === '_') zoomAll(2);
  else if (e.key === 's' || e.key === 'ы') sortHere(); // 'ы' / 'р': same keys on a Russian layout
  else if (e.key === 'h' || e.key === 'р') { P.hideToolbar = !P.hideToolbar; applyChrome(); saveProfile(); }
  else if (e.key === 'Escape') { hideCard(); closePanels(); closeMenu(); $('toast').hidden = true; S.selected = null; S.hl = null; for (const p of S.panels) p.rubber = null; draw(); }
  else return;
  e.preventDefault();
});

function sortHere() {
  S.sortPos = Math.floor(viewCenter());
  if (P.sortBy === 'start') { P.sortBy = 'base'; syncPanel(); saveProfile(); }
  rebuild(); draw();
}

// ======================= Scrollbar of the sample stack =======================
const vbar = $('vbar'), vthumb = vbar.firstElementChild;
function vbarGeom() { const avail = H - covTop(), total = tracksHeight(), th = Math.max(24, avail * avail / total); return { avail, total, th }; }
function updateVBar() {
  const { avail, total, th } = vbarGeom(), on = S.tracks.length > 1 && total > avail + 1;
  vbar.hidden = !on;
  if (on !== vbarOn) { vbarOn = on; layoutPanels(false); usePanel(S.active); syncLocus(); draw(); }
  if (!on) return;
  vbar.style.top = covTop() + 'px'; vbar.style.height = avail + 'px';
  vthumb.style.height = th + 'px'; vthumb.style.top = (avail - th) * (S.vscroll || 0) / (total - avail) + 'px';
}
let vdrag = null;
vthumb.addEventListener('pointerdown', e => { e.stopPropagation(); vthumb.setPointerCapture(e.pointerId); vdrag = { y: e.clientY, v: S.vscroll || 0 }; });
vthumb.addEventListener('pointermove', e => {
  if (!vdrag) return;
  const { avail, total, th } = vbarGeom();
  S.vscroll = vdrag.v + (e.clientY - vdrag.y) * (total - avail) / Math.max(1, avail - th); clampVScroll(); draw();
});
vthumb.addEventListener('pointerup', () => { vdrag = null; });
// a click on the bar beside the thumb moves a page that way
vbar.addEventListener('pointerdown', e => { if (e.target !== vbar) return; const r = vthumb.getBoundingClientRect(); vscrollBy((e.clientY < r.top ? -1 : 1) * (H - covTop()) * 0.9); });

// ======================= Size =======================
function resize() {
  const r = stage.getBoundingClientRect();
  DPR = Math.min(window.devicePixelRatio || 1, 3);
  FULL_W = Math.max(1, r.width); H = Math.max(1, r.height);
  for (const c of [glCanvas, ov]) { c.width = Math.round(FULL_W * DPR); c.height = Math.round(H * DPR); }
  layoutPanels(false); usePanel(S.active); // each panel keeps its center and scale
  clampScroll(); draw(); syncLocus();
}
new ResizeObserver(resize).observe(stage);

// ======================= Opening data =======================
// Adds a sample as a new track. Its contigs are matched to the current coordinate system — the
// reference, or the first sample's header when no reference is loaded (name variants, then unique
// length); the very first sample without a reference gives the coordinates itself.
// The same file (or link) opened again is not added twice: every track loads its window, so a
// duplicate doubles the work for nothing.
function sourceKey(src) { return src.blob ? `${src.name}|${src.blob.size}|${src.blob.lastModified || 0}` : src.url || src.name; }
async function openBam(bamSrc, baiSrc, opts) {
  opts = opts || {};
  const key = sourceKey(bamSrc);
  if (S.tracks.some(x => x.key === key)) { toast(t('sample.already', { name: bamSrc.name })); return true; }
  S.loading = true; S.msg = null; draw();
  try {
    const bam = /\.cram$/i.test(bamSrc instanceof UrlSource ? urlPath(bamSrc.url) : bamSrc.name)
      ? await new CramFile(bamSrc, baiSrc).open() : await new BamFile(bamSrc, baiSrc).open();
    const back = new Int32Array(bam.refs.length).fill(-1);
    let map, note = '', noteSticky = false;
    const own = !S.fasta && !S.tracks.length; // first sample with no reference: its header is the genome
    if (!own) {
      const link = matchContigs(bam.refs, S.contigs);
      // a large contig with the same name but another length: the sample is from another genome build
      const big = link.conflicts.filter(c => Math.max(c[1], c[3]) > 1e6);
      if (big.length) {
        S.loading = false; draw();
        const eg = big.slice(0, 2).map(c => t('sample.lenPair', { bam: c[0], bl: fmtInt(c[1]), ref: c[2], rl: fmtInt(c[3]) })).join('; ');
        toast(t('sample.build', { name: bamSrc.name, eg }), true);
        return false;
      }
      if (!link.matched.length) {
        S.loading = false; draw();
        const list = (arr, n) => arr.slice(0, n).map(x => `${x.name} (${fmtInt(x.len)} ${t('unit.bp')})`).join(', ') + (arr.length > n ? ` … +${fmtInt(arr.length - n)}` : '');
        toast(t('sample.mismatch', { name: bamSrc.name, bam: list(bam.refs, 3), ref: list(S.contigs, 3) }), true);
        return false;
      }
      const viewIdx = new Map(S.contigs.map((c, i) => [c.name, i])), bamIdx = new Map(bam.refs.map((r, i) => [r.name, i]));
      map = new Int32Array(S.contigs.length).fill(-1);
      for (const [b, f] of link.matched) { map[viewIdx.get(f)] = bamIdx.get(b); back[bamIdx.get(b)] = viewIdx.get(f); }
      const byLen = link.matched.filter(m => m[2] === 'length');
      if (byLen.length) note += t('sample.byLength', { pairs: byLen.slice(0, 3).map(m => m[0] + ' = ' + m[1]).join(', ') + (byLen.length > 3 ? ' …' : '') }) + ' ';
      if (link.conflicts.length) noteSticky = true;
      if (link.conflicts.length) note += t('sample.lenDiff', { names: link.conflicts.slice(0, 3).map(c => t('sample.lenPair', { bam: c[0], bl: fmtInt(c[1]), ref: c[2], rl: fmtInt(c[3]) })).join('; ') }) + ' ';
      if (link.unmatched.length) note += t('sample.partial', { n: fmtInt(link.unmatched.length), names: link.unmatched.slice(0, 3).join(', ') + (link.unmatched.length > 3 ? ' …' : '') });
    } else {
      S.contigs = bam.refs.map(r => ({ name: r.name, len: r.len })); S._ck = null;
      map = Int32Array.from(bam.refs, (r, i) => i); back.forEach((v, i) => { back[i] = i; });
    }
    usePanel(S.active);
    const keepView = !own && S.viewSet && S.panels.every(pn => map[pn.view.refId] >= 0);
    if (!opts.demo) for (const x of S.tracks.filter(x => x.demo)) closeTrack(x); // own data replaces the demo sample
    const T = makeTrack({ id: ++S.trackSeq, key, bam, name: bamSrc.name, demo: !!opts.demo, map, back, remote: bamSrc instanceof UrlSource });
    // CRAM keeps reads as differences from the reference: its bases come from the loaded reference
    if (bam.isCram) bam.refProvider = async (id, a, b) => { const v = T.back[id]; return v >= 0 && S.fasta ? S.fasta.fetch(S.contigs[v].name, a, b) : null; };
    await attachWorker(T);
    usePanel(S.active);
    if (!SHOW.bam) toggleType('bam'); // reads were switched off: a new sample switches them back on
    S.tracks.push(T); renderTypeChips();
    S.sortPos = S.tracks.length > 1 ? S.sortPos : null; S.selected = null; hideCard();
    updateFileLabel();
    $('examples').hidden = !S.tracks.some(x => x.demo);
    S.loading = false;
    if (note) toast(note.trim(), noteSticky);
    const loc = opts.locus ? parseLocus(opts.locus) : null;
    // every track of a panel loads the same window: each panel loads again with the new track
    forEachPanel(() => { S.loadToken++; S.data = null; });
    if (loc && !loc.error) { resetPanels(); goto(loc.id, loc.s, loc.e); }
    else if (keepView) { requestLoad(); draw(); }
    else { resetPanels(); const i = Math.max(0, map.findIndex(x => x >= 0)); goto(i, 0, Math.min(S.contigs[i].len, 10000)); }
    S.viewSet = true;
    return true;
  } catch (e) {
    usePanel(S.active);
    S.loading = false;
    if (S.tracks.length) toast(t('sample.failed', { name: bamSrc.name, msg: errText(e) }), true);
    else { S.msg = { text: errText(e), error: true }; }
    draw();
    return false;
  }
}
function closeTrack(T) {
  const i = S.tracks.indexOf(T); if (i < 0) return;
  S.tracks.splice(i, 1); forEachPanel(pn => { freeVao(T); pn.ts.delete(T.id); }); renderTypeChips();
  if (T.worker) T.worker.postMessage({ op: 'close', key: T.id });
  if (T.helpers) for (const w of T.helpers.keys()) w.postMessage({ op: 'close', key: T.id });
  if (S.selected && S.selected.T === T) { S.selected = null; hideCard(); }
  $('examples').hidden = !S.tracks.some(x => x.demo);
  updateFileLabel(); clampScroll(); rebuild(); draw();
}
function closeAllTracks() { SHOW.bam = true; setTimeout(renderTypeChips); for (const T of S.tracks) { forEachPanel(pn => { freeVao(T); pn.ts.delete(T.id); }); if (T.worker) T.worker.postMessage({ op: 'close', key: T.id }); if (T.helpers) for (const w of T.helpers.keys()) w.postMessage({ op: 'close', key: T.id }); } S.tracks = []; S.selected = null; S.hl = null; hideCard(); }
function updateFileLabel() {
  const parts = [];
  if (S.fasta) parts.push(S.fasta.name);
  if (S.tracks.length === 1) { const T = S.tracks[0]; parts.push(T.name + (T.bam.samples.length ? ' · ' + T.bam.samples.join(', ') : '')); }
  else if (S.tracks.length > 1) parts.push(t('tracks.n', { n: S.tracks.length }));
  $('fileName').textContent = parts.join('  ·  ');
  $('fileName').title = S.tracks.map(T => T.name).join('\n');
}

function b64ToBlob(b64) { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u]); }
async function openDemo() {
  if (typeof DEMO === 'undefined') return;
  const ok = await openReference({ fa: new FileSource(b64ToBlob(DEMO.fa), 'demo.fa'), fai: new FileSource(b64ToBlob(DEMO.fai), 'demo.fa.fai') }, { quiet: true, noGoto: true });
  if (ok) openBam(new FileSource(b64ToBlob(DEMO.bam), 'demo.bam'), new FileSource(b64ToBlob(DEMO.bai), 'demo.bam.bai'), { demo: true, locus: 'demo:11,941-12,060' });
}

// Pairs each alignment file with its index by name: sample.bam ↔ sample.bam.bai or sample.bai,
// sample.cram ↔ sample.cram.crai or sample.crai (case ignored). A single file with a single index of
// the right kind and any name is a pair too.
const IDX_EXT = { '.bam': '.bai', '.cram': '.crai' };
const alnExt = name => { const n = name.toLowerCase(); return n.endsWith('.bam') ? '.bam' : n.endsWith('.cram') ? '.cram' : null; };
function pairBams(files) {
  const L = f => f.name.toLowerCase();
  const bams = files.filter(f => alnExt(f.name));
  const idx = new Map(files.filter(f => /\.(bai|crai)$/.test(L(f))).map(f => [L(f), f]));
  const pairs = [], missing = [];
  for (const bam of bams) {
    const n = L(bam), ext = alnExt(n), ie = IDX_EXT[ext];
    const bai = idx.get(n + ie) || idx.get(n.slice(0, -ext.length) + ie);
    if (bai) pairs.push([bam, bai]); else missing.push(bam);
  }
  if (bams.length === 1 && missing.length === 1) {
    const ie = IDX_EXT[alnExt(bams[0].name)], only = [...idx.values()].filter(f => L(f).endsWith(ie));
    if (only.length === 1) { pairs.push([bams[0], only[0]]); missing.length = 0; }
  }
  return { bams, pairs, missing };
}
// Files chosen or dropped: any number of samples (each with its index) and optionally a reference.
// A folder with several samples first lists them, so a whole run directory is not opened at once.
// ---- The index next to a chosen file (File System Access: Chrome, Edge) ----
// A web page reads only the files the user picks. Where the browser can grant a folder, choosing just
// the .bam or .cram is enough: CGV asks once to read its folder and takes the index from there.
// Granted folders are read-only and kept for this session only (never stored), so later files from
// the same folder open without asking again.
const FSA = typeof showOpenFilePicker === 'function' && typeof showDirectoryPicker === 'function';
const grantedDirs = [];
// Is this the folder the file came from? Same name, size and modification time.
async function dirHolds(dir, f) {
  try { const g = await (await dir.getFileHandle(f.name)).getFile(); return g.size === f.size && g.lastModified === f.lastModified; } catch (e) { return false; }
}
// The index of an alignment file in a granted folder, by the same names as pairBams.
async function indexInDirs(f) {
  const n = f.name.toLowerCase(), ext = alnExt(n); if (!ext) return null;
  const want = [n + IDX_EXT[ext], n.slice(0, -ext.length) + IDX_EXT[ext]];
  for (const dir of grantedDirs) {
    if (!(await dirHolds(dir, f))) continue;
    for await (const [name, h] of dir.entries()) if (h.kind === 'file' && want.includes(name.toLowerCase())) return h.getFile();
  }
  return null;
}
// Asks for the folder of the files left without an index; the picker opens in that folder.
function askFolder(missing, files, fromFolder) {
  const el = $('toast'), withHandle = missing.find(f => f._h);
  el.innerHTML = `<span>${esc(t('files.askFolder', { names: missing.map(f => f.name).join(', ') }))}</span> <button class="btn primary" id="allowDir">${esc(t('files.allowFolder'))}</button><button class="toast-x" aria-label="${esc(t('btn.close'))}">×</button>`;
  el.hidden = false; clearTimeout(toastTimer);
  $('allowDir').onclick = async ev => {
    ev.stopPropagation(); el.hidden = true;
    let dir;
    try { dir = await showDirectoryPicker({ id: 'lgv-data', mode: 'read', startIn: withHandle ? withHandle._h : lastPick || 'documents' }); }
    catch (e) { return; } // closed without choosing
    if (!(await dirHolds(dir, missing[0]))) { toast(t('files.dirWrong', { name: missing[0].name }), true); return; }
    grantedDirs.push(dir); setDataPlace(dir);
    openLocalFiles(files, fromFolder);
  };
}
async function openLocalFiles(fileList, fromFolder) {
  let files = [...fileList]; const L = f => f.name.toLowerCase();
  $('toast').hidden = true; // a message about an earlier choice no longer applies
  // annotation tracks (BED, bedGraph, VCF, GTF, GFF3) open on their own; the rest goes on as before
  const trk = files.filter(f => isTrackFile(f.name));
  if (trk.length) { files = files.filter(f => !trk.includes(f)); closePanels(); openTracks(trk.map(f => new FileSource(f))); if (!files.length) return; }
  if (FSA) { // indexes from folders this session can already read
    for (const f of pairBams(files).missing) { const idx = await indexInDirs(f); if (idx) files.push(idx); }
    const left = pairBams(files).missing;
    if (left.length && left.some(f => f._h)) { askFolder(left, files, fromFolder); return; }
  }
  const { bams, pairs, missing } = pairBams(files);
  const ref = pickRefFiles(files);
  if (!bams.length) {
    if (ref) { openReference(ref); return; }
    toast(t(files.some(f => /\.(bai|crai)$/.test(L(f))) ? 'files.needBam' : 'files.needPair'));
    return;
  }
  if (fromFolder && bams.length > 1) { showFolderList(files, pairs, missing); return; }
  if (!pairs.length) {
    const csi = files.some(f => L(f).endsWith('.csi'));
    toast(csi ? t('files.csi') : t('files.noIndex', { names: missing.map(f => f.name).join(', ') }), true);
    return;
  }
  closePanels();
  const notes = [];
  if (missing.length) notes.push(t('files.noIndexSome', { names: missing.map(f => f.name).join(', ') }));
  // a reference chosen together with the samples is loaded first; the samples are then matched to it
  (ref ? openReference(ref, { noGoto: true }) : Promise.resolve(true)).then(async ok => {
    if (!ok) return;
    for (const [bam, bai] of pairs) await openBam(new FileSource(bam), new FileSource(bai));
    if (notes.length) toast(notes.join(' '), true); // after the reference's own message
  });
}
// A folder with several samples: a checklist in the Open panel.
function showFolderList(files, pairs, missing) {
  const box = $('folderList');
  const rows = pairs.map(([bam], i) => `<label class="chk"><input type="checkbox" data-i="${i}"${i < 4 ? ' checked' : ''}> ${esc(bam.name)}</label>`).join('') +
    missing.map(f => `<div class="hint">${esc(f.name)} — ${esc(t('folder.noIndex'))}</div>`).join('');
  box.innerHTML = `<p class="hint">${esc(t('folder.found', { n: pairs.length + missing.length }))}</p>${rows}` +
    (pairs.length ? `<div class="row-actions"><button class="btn primary" id="folderOpen">${esc(t('folder.open'))}</button></div>` : '');
  box.hidden = false;
  $('openPanel').hidden = false; $('openBtn').setAttribute('aria-expanded', 'true');
  if (!pairs.length) return;
  $('folderOpen').onclick = () => {
    const chosen = [...box.querySelectorAll('input[data-i]:checked')].map(x => pairs[+x.dataset.i]);
    if (!chosen.length) { toast(t('folder.none')); return; }
    box.hidden = true; box.innerHTML = '';
    const ref = pickRefFiles(files);
    openLocalFiles([...chosen.flat(), ...(ref ? files.filter(f => /\.(fa|fasta|fna)(\.gz)?$|\.fai$|\.gzi$/i.test(f.name)) : [])]);
  };
}
// Files of a dropped folder (and its subfolders, a few levels deep).
async function droppedFiles(dt) {
  // handles must be asked for during the drop event itself; they let CGV find an index next to a file
  const hp = [...dt.items].map(it => it.kind === 'file' && it.getAsFileSystemHandle ? it.getAsFileSystemHandle().catch(() => null) : null);
  const entries = [...dt.items].map(it => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
  if (!entries.some(e => e.isDirectory)) {
    const files = [...dt.files], hs = await Promise.all(hp);
    hs.forEach(h => { if (!h) return; setDataPlace(h); if (h.kind === 'directory') grantedDirs.push(h); else { const f = files.find(x => x.name === h.name); if (f) f._h = h; } });
    return { files, folder: false };
  }
  const out = [];
  const walk = async (e, depth) => {
    if (e.isFile) { out.push(await new Promise((res, rej) => e.file(res, rej))); return; }
    if (depth > 3) return;
    const reader = e.createReader();
    for (;;) { const batch = await new Promise((res, rej) => reader.readEntries(res, rej)); if (!batch.length) break; for (const c of batch) await walk(c, depth + 1); }
  };
  for (const e of entries) await walk(e, 0);
  return { files: out, folder: true };
}

// Links: one per line (or separated by spaces). The index is looked for next to each BAM:
// sample.bam.bai, then sample.bai. The index field applies when there is one link.
function openUrls() {
  const typed = $('urlBam').value.split(/\s+/).map(x => x.trim()).filter(Boolean);
  // paths on this page's server ('/d/…') become full links; a server's page reads nothing else
  const links = typed.map(u => HOST || u.startsWith('/') ? linkUrl(u) : u).filter(Boolean);
  $('toast').hidden = true;
  if (typed.length > links.length) toast(t(HOST ? 'launch.badHost' : 'launch.bad', { n: typed.length - links.length }), true);
  if (!links.length) { if (!typed.length) toast(t('url.need')); return; }
  const auth = $('urlAuth').value.trim();
  const headers = auth ? { Authorization: /^bearer\s/i.test(auth) ? auth : 'Bearer ' + auth } : {};
  const trk = links.filter(u => isTrackFile(urlPath(u))), bams = links.filter(u => !trk.includes(u));
  closePanels();
  if (trk.length) openTracks(trk.map(u => new UrlSource(u, headers)));
  const given = bams.length === 1 ? linkOrSame($('urlBai').value.trim()) : '';
  (async () => {
    for (const u of bams) {
      const cram = /\.cram$/i.test(urlPath(u)), ext = cram ? '.cram' : '.bam', ie = IDX_EXT[ext];
      const cands = given ? [given] : [addSuffix(u, ie), swapExt(u, ext, ie)].filter((x, i, a) => x && a.indexOf(x) === i);
      await openBam(new UrlSource(u, headers), cands.map(x => new UrlSource(x, headers)));
    }
  })();
}
function urlPath(u) { try { return new URL(u).pathname; } catch (e) { return u.split(/[?#]/)[0]; } }
function swapExt(url, from, to) {
  try { const x = new URL(url); if (!x.pathname.toLowerCase().endsWith(from)) return null; x.pathname = x.pathname.slice(0, -from.length) + to; return x.toString(); }
  catch (e) { return url.toLowerCase().endsWith(from) ? url.slice(0, -from.length) + to : null; }
}
function addSuffix(url, sfx) { try { const x = new URL(url); x.pathname += sfx; return x.toString(); } catch (e) { return url + sfx; } }


// ======================= Reference =======================
// Public assemblies hosted by the IGV team on S3 (CORS enabled); same list igv.js uses.
// A page served by an LGV server offers the server's references instead (server mode).
const REF_PRESETS = HOST ? HOST.presets : {
  hg38: { label: 'GRCh38 / hg38', fa: 'https://igv-genepattern-org.s3.amazonaws.com/genomes/seq/hg38/hg38.fa' },
  hg19: { label: 'GRCh37 / hg19', fa: 'https://igv-genepattern-org.s3.amazonaws.com/genomes/seq/hg19/hg19.fasta' },
  chm13: { label: 'T2T-CHM13 v2.0', fa: 'https://s3.amazonaws.com/igv.org.genomes/chm13v2.0/chm13v2.0.fa' },
};
// a preset by name: own entries only (a name like 'constructor' is not a preset)
const presetOf = k => typeof k === 'string' && Object.prototype.hasOwnProperty.call(REF_PRESETS, k) ? REF_PRESETS[k] : null;
// the first reference a server offers stands in for GRCh38 as the default at start
const DEFAULT_REF = HOST ? Object.keys(HOST.presets)[0] || '' : 'hg38';
// sources of a preset: its own .fai / .gzi when it names them, else next to the FASTA
function refSources(pr) {
  const gz = /\.gz$/i.test(urlPath(pr.fa));
  return { fa: new UrlSource(pr.fa), fai: new UrlSource(pr.fai || addSuffix(pr.fa, '.fai')), gzi: gz ? new UrlSource(pr.gzi || addSuffix(pr.fa, '.gzi')) : null };
}
function pickRefFiles(files) {
  const L = f => f.name.toLowerCase();
  const fa = [...files].find(f => /\.(fa|fasta|fna)(\.gz)?$/.test(L(f)));
  if (!fa) return null;
  const fai = [...files].find(f => L(f).endsWith('.fai')) || null;
  const gzi = [...files].find(f => L(f).endsWith('.gzi')) || null;
  return { fa: new FileSource(fa), fai: fai ? new FileSource(fai) : null, gzi: gzi ? new FileSource(gzi) : null, size: fa.size };
}
// ref = { fa, fai?, gzi?, size? } — sources. Without a .fai (or a .fa.gz without .gzi)
// the FASTA is indexed here in one pass, with progress.
let refBusy = false;
// Loading a reference switches the genome: samples opened against the previous one are closed.
async function openReference(ref, opts) {
  opts = opts || {};
  if (refBusy) return false;
  refBusy = true;
  const name = ref.fa.name, gz = /\.gz$/i.test(name);
  try {
    let fasta = null;
    if (ref.fai && (!gz || ref.gzi)) {
      try { fasta = await new IndexedFasta(ref.fa, ref.fai, ref.gzi).open(); }
      catch (e) { if (!(ref.fa instanceof UrlSource) || !['notfound', 'http', 'auth', 'network'].includes(e.code) || e.vars.name === name) throw e; fasta = null; }
    }
    if (!fasta) {
      const fmt = n => n >= 1 << 30 ? (n / (1 << 30)).toFixed(1) + ' GB' : (n / (1 << 20)).toFixed(0) + ' MB';
      toast(t('ref.indexing', { name, done: '0%' }), true);
      fasta = await new IndexedFasta(ref.fa).openUnindexed(ref.size, (done, total) =>
        toast(t('ref.indexing', { name, done: total ? Math.min(100, Math.round(done / total * 100)) + '%' : fmt(done) }), true));
    }
    if (opts.ifIdle && (S.tracks.length || S.fasta)) return 'busy'; // opened at start, but the user was quicker
    const closed = S.tracks.length > 0;
    resetPanels();
    S.loadToken++;
    S.fasta = fasta; S.contigs = [...fasta.idx].map(([n, e]) => ({ name: n, len: e.len })); S._ck = null;
    closeAllTracks();
    S.data = null; S.sortPos = null; S.msg = null; S.loading = false;
    hideCard(); updateRefInfo(); updateFileLabel(); $('examples').hidden = true; closePanels();
    if (!opts.quiet) {
      let note = fasta.built ? t('ref.indexed', { name, n: fmtInt(fasta.idx.size) }) : t('ref.loaded', { name });
      if (closed) note += ' ' + t('ref.closedSamples');
      toast(note, note.length > 90);
    }
    // a new genome means a new coordinate system: the old view no longer applies
    S.view.refId = 0; S.view.start = 0; S.viewSet = false; NAV.back = []; NAV.fwd = []; updateNavBtns();
    if (!opts.noGoto) { goto(0, 0, Math.min(S.contigs[0].len, 1000)); S.viewSet = true; }
    applyGeneSets(); // Ensembl gene tracks follow the genome (GRCh38 only)
    rememberRef(ref);
    return true;
  } catch (e) { toast(t('ref.failed', { msg: errText(e) })); return false; }
  finally { refBusy = false; }
}
// ---- The last reference (this browser): which genome and from where, to open it at start ----
// A public preset or a link opens by itself. A link carrying a key (a signed link: X-Amz-Signature,
// sig, token…) is not kept: it holds a password and expires anyway. A file from disk cannot open by
// itself (a page may not open files on its own): LGV names it and offers to choose it again, the
// picker opening in its folder. Kept apart from the display profile, so it is not copied with it.
const LASTREF_KEY = 'lgv.lastRef';
const SECRET_Q = /[?&](x-amz-[a-z-]+|signature|sig|token|access_token|api_?key|key|auth|expires|se|sp|sv)=/i;
// server mode keeps nothing: its links carry tokens in the path (/d/<token>/…), and its references are few
function getLastRef() { if (HOST) return null; try { const v = JSON.parse(localStorage.getItem(LASTREF_KEY) || 'null'); return v && typeof v === 'object' && typeof v.kind === 'string' ? v : null; } catch (e) { return null; } }
function rememberRef(ref) {
  if (HOST) return;
  let v = null;
  if (ref.fa instanceof UrlSource) {
    const u = ref.fa.url, pre = Object.keys(REF_PRESETS).find(k => REF_PRESETS[k].fa === u);
    if (pre) v = { kind: 'preset', key: pre };
    else if (okLink(u) && !SECRET_Q.test(u) && !Object.keys(ref.fa.headers || {}).length && !(isPageOrigin(u) && HOST_DATA_PATHS.some(p => new URL(u).pathname.startsWith(p)))) v = { kind: 'url', url: u }; // an LGV server's data path holds a token
  } else if (ref.fa && ref.fa.blob) v = { kind: 'file', name: String(ref.fa.name).slice(0, 300) };
  try { if (v) localStorage.setItem(LASTREF_KEY, JSON.stringify(v)); else localStorage.removeItem(LASTREF_KEY); } catch (e) { /* storage unavailable */ }
}
// Choose the last reference file again (a click: the browser asks the user to pick it).
async function reopenRefFile() {
  if (FSA) { const files = await pickFiles(() => $('pickRef').click(), true); if (!files) return; const r = pickRefFiles(files); if (!r) { toast(t('ref.failed', { msg: t('err.faEmpty') })); return; } openReference(r); }
  else $('pickRef').click();
}
function updateRefInfo() {
  const el = $('refInfo'); if (!el) return;
  el.textContent = S.fasta ? t('ref.current', { name: S.fasta.name }) : t('ref.none');
  // no reference yet and the last one was a file: offer it here too
  const v = !S.fasta && getLastRef();
  if (v && v.kind === 'file') { const b = document.createElement('button'); b.className = 'btn'; b.textContent = t('start.lastFileBtn') + ': ' + v.name; b.onclick = reopenRefFile; el.append(' ', b); }
}
$('pickRef').onchange = e => { const r = pickRefFiles(e.target.files); e.target.value = ''; if (!r) { toast(t('ref.failed', { msg: t('err.faEmpty') })); return; } openReference(r); };
$('refPreset').onchange = e => { const p = presetOf(e.target.value); if (p) $('refUrl').value = p.fa; };
$('loadRef').onclick = () => {
  let u = $('refUrl').value.trim(); if (!u) return;
  const pre = Object.values(REF_PRESETS).find(p => p.fa === u);
  if (pre) { openReference(refSources(pre)); return; }
  u = linkOrSame(u); if (!u) { toast(t(HOST ? 'launch.badHost' : 'launch.bad', { n: 1 }), true); return; }
  const gz = /\.gz(\?|$)/i.test(u);
  openReference({ fa: new UrlSource(u), fai: new UrlSource(addSuffix(u, '.fai')), gzi: gz ? new UrlSource(addSuffix(u, '.gzi')) : null });
};

// ======================= Language =======================
function buildLanguageSelect() {
  const sel = $('language');
  sel.innerHTML = LANGS.map(([code, name]) => `<option value="${code}">${esc(name)}</option>`).join('');
}
function applyLanguage() {
  LANG = STRINGS[P.language] ? P.language : 'en';
  applyI18n(); updateRefInfo(); syncPanel(); syncLocus();
  if (S.data) rebuild(); draw();
  if (S.selected) { hideCard(); S.selected = null; }
}

// ======================= Context menu (right click on the reads) =======================
// Pair view, coloring and sorting live here, as in IGV; sorting uses the clicked position.
// x: inside the current panel; gx, y: on the whole view. hit: the read under the pointer, if any.
let menuState = null;
function openMenu(x, gx, y, hit) {
  const m = $('ctx'), pos = Math.max(0, Math.floor(S.view.start + x * S.view.bpPerPx));
  const item = (act, val, on, label, kind) => `<button class="mi" role="${kind}" aria-checked="${on}" data-act="${act}" data-val="${val}"><span class="mk" aria-hidden="true">${on ? (kind === 'menuitemcheckbox' ? '✓' : '●') : ''}</span>${esc(label)}</button>`;
  const r0 = hit && hit.rec, mateOk = r0 && (r0.flag & 1) && !(r0.flag & 8) && r0.mateRef >= 0;
  menuState = { pn: CUR, hit: hit || null };
  const act = (a, label, off) => `<button class="mi" role="menuitem" data-act="${a}" data-val=""${off ? ' disabled' : ''}><span class="mk" aria-hidden="true"></span>${esc(label)}</button>`;
  let copy = '';
  if (r0) {
    const [cl, cr] = clipLens(r0), noSeq = !r0.lseq, mate = (r0.flag & 1) ? findMate(r0, hit.T) : null;
    copy = act('copySeq', t('menu.copySeq'), noSeq) + act('copyRc', t('menu.copyRc'), noSeq) + act('copyLeft', t('menu.copyLeft'), noSeq || !cl) + act('copyRight', t('menu.copyRight'), noSeq || !cr) +
      act('copyPair', t(mate || !(r0.flag & 1) ? 'menu.copyPair' : 'menu.copyPairNo'), noSeq || !mate || !mate.lseq) + '<div class="msep"></div>';
  }
  m.innerHTML =
    (mateOk ? act('mateSplit', t('menu.mateSplit')) + '<div class="msep"></div>' : '') + copy +
    item('pairs', '', !!P.viewPairs, t('menu.pairs'), 'menuitemcheckbox') +
    item('clips', '', !!P.showSoftClips, t('menu.clips'), 'menuitemcheckbox') +
    `<div class="ms">${esc(t('menu.colorBy'))}</div>` +
    ['none', 'strand', 'fpStrand', 'pair', 'tag'].map(v => item('color', v, P.colorBy === v, t('color.' + v), 'menuitemradio')).join('') +
    `<div class="mt"><label for="ctxTag">${esc(t('view.colorTag'))}</label><input id="ctxTag" type="text" maxlength="2" spellcheck="false" autocomplete="off" value="${esc(P.colorTag)}"></div>` +
    `<div class="ms">${esc(t('menu.sortBy', { pos: fmtInt(pos + 1) }))}</div>` +
    ['start', 'base', 'mapq', 'strand', 'insert'].map(v => item('sort', v, P.sortBy === v && (v === 'start' || S.sortPos === pos), t('sort.' + v), 'menuitemradio')).join('');
  m.dataset.pos = pos; m.hidden = false;
  const r = stage.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.width - w - 8, gx + 2)) + 'px';
  m.style.top = Math.max(8, Math.min(r.height - h - 8, y + 2)) + 'px';
  const tag = $('ctxTag');
  tag.oninput = () => { const v = tag.value.trim(); if (v.length === 2) { P.colorTag = v; saveProfile(); if (P.colorBy === 'tag') { rebuild(); draw(); } } };
  tag.onkeydown = e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); closeMenu(); } };
  (m.querySelector('[aria-checked="true"]') || m.querySelector('.mi')).focus({ preventScroll: true });
}
function closeMenu() { $('ctx').hidden = true; }
// Read sequences as stored in the file: on the reference's forward strand, as IGV copies them.
function seqOf(rec, from, to) { let s = ''; for (let i = from; i < to; i++) s += String.fromCharCode(readBaseAt(rec, i)); return s; }
// Reverse complement (IUPAC codes kept; anything else stays as it is)
const RC = { A: 'T', C: 'G', G: 'C', T: 'A', U: 'A', N: 'N', R: 'Y', Y: 'R', S: 'S', W: 'W', K: 'M', M: 'K', B: 'V', V: 'B', D: 'H', H: 'D' };
function revComp(sq) { let o = ''; for (let i = sq.length - 1; i >= 0; i--) { const c = sq[i], u = c.toUpperCase(), r = RC[u]; o += r ? (c === u ? r : r.toLowerCase()) : c; } return o; }
function copyReadSeq(rec, T, act) {
  const [cl, cr] = clipLens(rec);
  let txt = '';
  // FASTA with the read name; /1 or /2 for paired reads, _left_clip / _right_clip for clips
  const nm = r => r.name + (r.flag & 1 ? (r.flag & 64 ? '/1' : r.flag & 128 ? '/2' : '') : '');
  if (act === 'copySeq') txt = `>${nm(rec)}\n${seqOf(rec, 0, rec.lseq)}\n`;
  else if (act === 'copyRc') txt = `>${nm(rec)}_revcomp\n${revComp(seqOf(rec, 0, rec.lseq))}\n`;
  else if (act === 'copyLeft') txt = `>${nm(rec)}_left_clip\n${seqOf(rec, 0, cl)}\n`;
  else if (act === 'copyRight') txt = `>${nm(rec)}_right_clip\n${seqOf(rec, rec.lseq - cr, rec.lseq)}\n`;
  else if (act === 'copyPair') {
    const mate = findMate(rec, T); if (!mate) return;
    const [r1, r2] = rec.flag & 64 ? [rec, mate] : [mate, rec];
    txt = `>${r1.name}/1\n${seqOf(r1, 0, r1.lseq)}\n>${r2.name}/2\n${seqOf(r2, 0, r2.lseq)}\n`;
  }
  if (!txt) return;
  navigator.clipboard.writeText(txt).then(() => toast(t('copied.seq', { n: fmtInt(txt.replace(/^>.*$/gm, '').replace(/\s/g, '').length) })), () => toast(t('copyFail')));
}
$('ctx').addEventListener('click', e => {
  const sb = e.target.closest('[data-sig]');
  if (sb) { const a = menuState && menuState.sig; closeMenu(); if (a && ANN.tracks.includes(a)) signalMenuAct(a, sb.dataset.sig, sb.dataset.val); return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, val = b.dataset.val, pos = +$('ctx').dataset.pos; let reloadNeeded = false;
  if (!menuState || !S.panels.includes(menuState.pn)) { closeMenu(); return; }
  usePanel(menuState.pn);
  if (act === 'mateSplit') { const h = menuState.hit; closeMenu(); hideCard(); if (h) openMatePanel(h.rec, h.T); draw(); return; }
  if (act.startsWith('copy')) { const h = menuState.hit; closeMenu(); if (h) copyReadSeq(h.rec, h.T, act); return; }
  if (act === 'pairs') P.viewPairs = !P.viewPairs;
  else if (act === 'clips') { P.showSoftClips = !P.showSoftClips; reloadNeeded = true; }
  else if (act === 'color') P.colorBy = val;
  else if (act === 'sort') { P.sortBy = val; S.sortPos = val === 'start' ? null : pos; }
  saveProfile(); syncPanel(); closeMenu(); hideCard(); S.selected = null;
  if (reloadNeeded) reloadData(); else { rebuild(); draw(); }
});
$('ctx').addEventListener('keydown', e => {
  const items = [...$('ctx').querySelectorAll('.mi')], i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = items.length; items[((i < 0 ? -1 : i) + (e.key === 'ArrowDown' ? 1 : -1) + n) % n].focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
});
stage.addEventListener('contextmenu', e => {
  if (!onCanvas(e)) return;
  e.preventDefault();
  if (!S.contigs) return;
  const L = local(e); if (L.y < panelHdr()) return;
  { const a = annAt(L.y); if (a && a.kind === 'signal') { setActive(L.pn); hideCard(); openSignalMenu(a, e.offsetX, L.y); return; } } // a signal track: how to draw it
  if (!S.tracks.length) return;
  setActive(L.pn);
  hideCard(); openMenu(L.x, e.offsetX, L.y, hitTest(L.x, L.y));
});
document.addEventListener('pointerdown', e => { if (!$('ctx').hidden && !$('ctx').contains(e.target)) closeMenu(); }, true);

// ======================= Panels and settings =======================
function closePanels() { $('aboutPanel').hidden = true; $('panel').hidden = true; $('openPanel').hidden = true; $('viewBtn').setAttribute('aria-expanded', 'false'); $('openBtn').setAttribute('aria-expanded', 'false'); }
function togglePanel(id, btn) { const el = $(id), was = el.hidden; closePanels(); el.hidden = !was; btn.setAttribute('aria-expanded', String(was)); if (id === 'panel' && was) syncPanel(); }
$('viewBtn').onclick = () => togglePanel('panel', $('viewBtn'));
$('openBtn').onclick = () => togglePanel('openPanel', $('openBtn'));
document.querySelectorAll('[data-close]').forEach(b => b.onclick = closePanels);
$('pickFiles').onchange = e => { if (e.target.files.length) openLocalFiles(e.target.files); e.target.value = ''; };
// Chrome, Edge: the browser's own file picker with handles, so the folder can be asked for when needed
// Chrome, Edge: the browser's own pickers, which open where the last file or folder was chosen in
// this session (the place is kept in memory only; the browser's own memory of it does not work for a
// page opened from disk), and give handles, so the folder can be asked for when an index is missing.
let lastPick = null, refPick = null;
const pickerAt = (o, at) => ((at = at || lastPick) ? Object.assign(o, { startIn: at }) : o);
// The places of the last data and reference files are kept in this browser (IndexedDB) between
// sessions, so the pickers open there. A place only says where a picker opens: it gives no access to
// any file (that needs the user's choice or permission every time).
const PLACE_DB = 'lgv-places';
function placeDb() { return new Promise((res, rej) => { const r = indexedDB.open(PLACE_DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('p'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function savePlace(k, h) { try { if (!h) return; const db = await placeDb(); db.transaction('p', 'readwrite').objectStore('p').put(h, k); } catch (e) { /* storage unavailable: this session only */ } }
async function loadPlace(k) { try { const db = await placeDb(); return await new Promise(res => { const q = db.transaction('p').objectStore('p').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); } catch (e) { return null; } }
function setDataPlace(h) { lastPick = h; savePlace('data', h); }
if (FSA) { loadPlace('data').then(h => { if (h && !lastPick) lastPick = h; }); loadPlace('ref').then(h => { if (h && !refPick) refPick = h; }); }
async function pickFiles(fallback, forRef) {
  let hs;
  try { hs = await showOpenFilePicker(pickerAt({ multiple: true, id: forRef ? 'lgv-ref' : 'lgv-data' }, forRef ? refPick || lastPick : lastPick)); }
  catch (err) { if (err.name !== 'AbortError') fallback(); return null; } // not allowed here (an embedded page): the plain picker
  if (forRef) { refPick = hs[0]; savePlace('ref', hs[0]); } else setDataPlace(hs[0]);
  return Promise.all(hs.map(async h => { const f = await h.getFile(); f._h = h; return f; }));
}
// Files LGV can open in a folder handle and its subfolders (a few levels), each with its handle.
// Only names are looked at for everything else, and the walk stops after a fixed number of
// entries, so choosing a large folder (Documents, a whole disk) cannot keep the page busy.
const DATA_EXT = /\.(bam|bai|cram|crai|csi|fa|fasta|fna|fai|gzi|bed|bedgraph|bg|vcf|gtf|gff|gff3|narrowpeak|broadpeak)(\.gz)?$|\.(gz|gzi|tdf|bw|bigwig)$/i;
async function dirFiles(dir, depth, budget) {
  budget = budget || { n: 20000 };
  const out = [];
  for await (const [name, h] of dir.entries()) {
    if (--budget.n < 0) break;
    if (h.kind === 'file') { if (DATA_EXT.test(name)) { const f = await h.getFile(); f._h = h; out.push(f); } }
    else if (depth < 3 && !name.startsWith('.')) out.push(...await dirFiles(h, depth + 1, budget));
  }
  return out;
}
const fsaLabel = (id, run) => document.querySelectorAll(`label[for="${id}"]`).forEach(lb => lb.addEventListener('click', e => { if (!FSA) return; e.preventDefault(); run(); }));
fsaLabel('pickFiles', async () => { const files = await pickFiles(() => $('pickFiles').click()); if (files) openLocalFiles(files); });
fsaLabel('pickRef', async () => {
  const files = await pickFiles(() => $('pickRef').click(), true); if (!files) return;
  const r = pickRefFiles(files); if (!r) { toast(t('ref.failed', { msg: t('err.faEmpty') })); return; } openReference(r);
});
fsaLabel('pickFolder', async () => {
  let dir;
  try { dir = await showDirectoryPicker(pickerAt({ id: 'lgv-data', mode: 'read' })); }
  catch (err) { if (err.name !== 'AbortError') $('pickFolder').click(); return; }
  setDataPlace(dir); grantedDirs.push(dir);
  openLocalFiles(await dirFiles(dir, 0), true);
});
$('pickFolder').onchange = e => { if (e.target.files.length) openLocalFiles(e.target.files, true); e.target.value = ''; };
$('openUrl').onclick = openUrls;
$('openDemo').onclick = () => { openDemo(); closePanels(); };
stage.addEventListener('dragover', e => { e.preventDefault(); stage.classList.add('drop'); });
stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
stage.addEventListener('drop', async e => {
  e.preventDefault(); stage.classList.remove('drop');
  try { const { files, folder } = await droppedFiles(e.dataTransfer); if (files.length) openLocalFiles(files, folder); }
  catch (err) { if (e.dataTransfer.files.length) openLocalFiles(e.dataTransfer.files); }
});

// Go to the typed locus: Enter in the field or the Go button.
async function goLocus() {
  if (!S.contigs) return;
  const el = $('locus'); let l = parseLoci(el.value);
  if (!l) { toast(t('locus.bad')); return; }
  // a single name not found so far: the name indexes of open bigBed tracks (read from the file)
  if (l.error && !/\s/.test(el.value.trim())) { const f = await findInBigBeds(el.value.trim()); if (f) l = [f]; }
  if (l.error) { toast(l.error); return; }
  if (l.length > maxPanels()) toast(t('split.full', { n: maxPanels() }));
  el.blur(); navPush(); setPanels(l);
}
// ---- Back and forward, like a browser: the places jumped to (typed loci and genes, examples, go to
// mate, mate in split screen, whole gene, chromosome map). Panning and zooming are not steps.
const NAV = { back: [], fwd: [] };
function navState() { return S.panels.map(pn => ({ id: pn.view.refId, s: Math.round(pn.view.start), e: Math.round(pn.view.start + pn.w * pn.view.bpPerPx) })); }
function navPush() { if (!S.contigs) return; NAV.back.push(navState()); if (NAV.back.length > 200) NAV.back.shift(); NAV.fwd = []; updateNavBtns(); }
function navGo(dir) {
  const from = dir < 0 ? NAV.back : NAV.fwd, to = dir < 0 ? NAV.fwd : NAV.back;
  if (!from.length || !S.contigs) return;
  const st = from.pop().filter(x => x.id < S.contigs.length); if (!st.length) { updateNavBtns(); return; }
  to.push(navState()); hideCard(); setPanels(st); updateNavBtns();
}
function updateNavBtns() { $('navBack').disabled = !NAV.back.length; $('navFwd').disabled = !NAV.fwd.length; }
// Zoom buttons and keys act on every panel at once, each around its own center.
function zoomAll(f) { if (!S.contigs) return; forEachPanel(() => zoomAt(W / 2, f)); usePanel(S.active); syncLocus(); }
$('zoomIn').onclick = () => zoomAll(0.5); $('zoomOut').onclick = () => zoomAll(2);
$('navBack').onclick = () => navGo(-1); $('navFwd').onclick = () => navGo(1);
updateNavBtns();
$('locus').addEventListener('keydown', e => { if (e.key === 'Enter') goLocus(); });
$('goBtn').onclick = goLocus;
$('examples').onchange = e => { const v = e.target.value; e.target.value = ''; if (!v || !S.contigs) return; const l = parseLocus(v); if (l && !l.error) { navPush(); setPanels([l]); } };

// profile controls: id → [profile path, type, what to recompute]
const CONTROLS = [
  ['readHeight', 'readHeight', 'num', 'draw'],
  ['colorBy', 'colorBy', 'str', 'rebuild'], ['colorTag', 'colorTag', 'str', 'rebuild'],
  ['groupBy', 'groupBy', 'str', 'rebuild'], ['groupTag', 'groupTag', 'str', 'rebuild'],
  ['sortBy', 'sortBy', 'str', 'rebuild'],
  ['mqLow', 'mapqAlpha.low', 'num', 'rebuild'], ['mqHigh', 'mapqAlpha.high', 'num', 'rebuild'], ['mqTransp', 'mapqAlpha.transparency', 'num', 'rebuild'],
  ['bqShade', 'baseQualityShading', 'bool', 'rebuild'], ['softClips', 'showSoftClips', 'bool', 'reload'],
  ['minMapq', 'filters.minMapq', 'num', 'reload'], ['hideDup', 'filters.hideDuplicates', 'bool', 'reload'],
  ['hideSec', 'filters.hideSecondary', 'bool', 'reload'], ['hideSupp', 'filters.hideSupplementary', 'bool', 'reload'], ['hideQc', 'filters.hideQcFail', 'bool', 'reload'],
  ['readWin', 'readWindowKb', 'num', 'reload'], ['dsOn', 'downsample.enabled', 'bool', 'reload'], ['dsMax', 'downsample.maxReads', 'num', 'reload'], ['dsWin', 'downsample.window', 'num', 'reload'],
  ['covHeight', 'coverage.height', 'num', 'draw'], ['trackMinH', 'trackMinHeight', 'num', 'draw'], ['alleleThr', 'coverage.alleleThreshold', 'num', 'rebuild'],
  ['hideToolbar', 'hideToolbar', 'bool', 'chrome'], ['showGenes', 'showGenes', 'bool', 'draw'], ['geneCanon', 'geneSets.canonical', 'bool', 'genesets'], ['geneAll', 'geneSets.all', 'bool', 'genesets'], ['startRef', 'startReference', 'str', 'none'], ['language', 'language', 'str', 'lang'],
];
const getPath = (o, p) => p.split('.').reduce((a, k) => a[k], o);
const setPath = (o, p, v) => { const ks = p.split('.'), last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };
function syncPanel() {
  for (const [id, path, type] of CONTROLS) { const el = $(id); if (!el) continue; const v = getPath(P, path); if (type === 'bool') el.checked = v; else el.value = v; }
  $('readHeightOut').textContent = (+P.readHeight).toFixed(1) + ' px';
  $('mqTranspOut').textContent = Math.round(P.mapqAlpha.transparency * 100) + '%';
  $('alleleThrOut').textContent = Math.round(P.coverage.alleleThreshold * 100) + '%';
  $('covHeightOut').textContent = P.coverage.height + ' px';
  $('trackMinHOut').textContent = P.trackMinHeight + ' px';
  $('groupTagRow').hidden = P.groupBy !== 'tag';
  $('profileJson').value = JSON.stringify(P, null, 2);
}
let rebuildTimer = 0;
for (const [id, path, type, effect] of CONTROLS) {
  const el = $(id); if (!el) continue;
  el.addEventListener(type === 'bool' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
    let v = type === 'bool' ? el.checked : type === 'num' ? parseFloat(el.value) : el.value.trim();
    if (type === 'num' && !isFinite(v)) return;
    setPath(P, path, v); saveProfile(); syncPanel();
    if (effect === 'draw') { clampScroll(); draw(); }
    else if (effect === 'chrome') applyChrome();
    else if (effect === 'genesets') applyGeneSets();
    else if (effect === 'lang') applyLanguage();
    else if (effect === 'reload') { clearTimeout(rebuildTimer); rebuildTimer = setTimeout(reloadData, 250); }
    else { clearTimeout(rebuildTimer); rebuildTimer = setTimeout(() => { usePanel(S.active); if (id === 'sortBy' && S.sortPos == null) S.sortPos = Math.floor(viewCenter()); rebuild(); draw(); }, 30); }
  });
}
$('copyProfile').onclick = () => navigator.clipboard.writeText(JSON.stringify(P, null, 2)).then(() => toast(t('profile.copied')), () => { $('profileJson').select(); toast(t('copyFail')); });
$('applyProfile').onclick = () => {
  try { P = mergeProfile(DEFAULT_PROFILE, JSON.parse($('profileJson').value)); saveProfile(); applyLanguage(); syncPanel(); applyChrome(); rebuild(); draw(); toast(t('profile.applied')); }
  catch (e) { toast(t('profile.bad', { msg: e.message })); }
};
$('resetProfile').onclick = () => { P = clone(DEFAULT_PROFILE); saveProfile(); applyLanguage(); syncPanel(); applyChrome(); rebuild(); draw(); toast(t('profile.reset')); };
$('showToolbar').onclick = () => { P.hideToolbar = false; saveProfile(); applyChrome(); };
function applyChrome() { document.body.classList.toggle('bare', P.hideToolbar); $('showToolbar').hidden = !P.hideToolbar; requestAnimationFrame(resize); }

// Messages at the bottom: closed by a click (× or anywhere on it) or Escape. Short ones go by
// themselves; important ones (sticky) stay until closed.
let toastTimer = 0;
// a click closes a message, but not one that selects its text (to copy it) or follows its link
$('toast').onpointerenter = () => clearTimeout(toastTimer); // stays while the pointer is on it
$('toast').onclick = e => { if (e.target.closest('a') || String(getSelection && getSelection()).trim()) return; $('toast').hidden = true; };
// A message with one action button (e.g. choose the last reference file again).
function toastAction(msg, label, run) {
  const el = $('toast');
  el.innerHTML = `<span>${esc(msg)} <button class="btn" id="toastAct">${esc(label)}</button></span><button class="toast-x" aria-label="${esc(t('btn.close'))}">×</button>`;
  $('toastAct').onclick = e => { e.stopPropagation(); el.hidden = true; run(); };
  el.hidden = false; clearTimeout(toastTimer);
}
function toast(msg, sticky) {
  const el = $('toast');
  el.innerHTML = `<span>${esc(msg)}</span><button class="toast-x" aria-label="${esc(t('btn.close'))}">×</button>`;
  el.hidden = false; clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => el.hidden = true, msg.length > 90 ? 9000 : 3500);
}

// ======================= Theme =======================
function onTheme() { readColors(); if (S.data) rebuild(); draw(); }
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onTheme);
new MutationObserver(onTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

// ======================= Start =======================
const SANS = getComputedStyle(document.documentElement).getPropertyValue('--sans') || 'system-ui, sans-serif';
const MONO = getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'ui-monospace, monospace';
LANG = STRINGS[P.language] ? P.language : 'en';
buildLanguageSelect(); applyI18n(); readColors(); syncPanel(); applyChrome(); updateRefInfo();
if (!GL_OK) { $('msg').hidden = false; $('msg').className = 'msg err'; $('msg').textContent = t('nowebgl'); }
else { warmUpGL(); if (GL_SOFTWARE) setTimeout(() => toast(t('gl.software')), 1500); }

// ======================= Genes =======================
// Transcripts of the current panel drawn in two rows: line = intron (arrows give the strand),
// thin boxes = UTR, thick boxes = coding exons, the symbol under the transcript where it fits.
function drawGenes(pn) {
  pn.geneHits = [];
  if (!geneH()) return;
  const y0 = geneTop(), vs = S.view.start, ve = viewEnd(), bpp = S.view.bpPerPx;
  const txs = genesIn(S.contigs[S.view.refId].name, Math.floor(vs), Math.ceil(ve));
  ctx.save(); ctx.beginPath(); ctx.rect(0, y0, W, GENE_H); ctx.clip();
  ctx.font = '600 9.5px ' + SANS; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  const ends = [-Infinity, -Infinity], px = p => (p - vs) / bpp;
  for (const tx of txs) {
    const x0 = px(tx.start), x1 = px(tx.end), a = Math.max(x0, 0), b = Math.min(x1, W);
    const label = tx.sym + (tx.clinical ? ' (Plus Clinical)' : ''), lw = ctx.measureText(label).width;
    const cx = Math.max(lw / 2 + 2, Math.min(W - lw / 2 - 2, (a + b) / 2));
    const e0 = Math.min(a, cx - lw / 2), e1 = Math.max(b, cx + lw / 2);
    let row = ends.findIndex(e => e + 6 <= e0), withLabel = true;
    if (row < 0) { row = ends[0] <= ends[1] ? 0 : 1; withLabel = false; }
    ends[row] = Math.max(ends[row], withLabel ? e1 : b);
    const top = y0 + row * GENE_ROW, mid = top + 5, col = tx.clinical ? COL.css.geneClin : COL.css.gene;
    ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(a, mid + 0.5); ctx.lineTo(b, mid + 0.5); ctx.stroke();
    if (b - a > 30) { // strand arrows on the line
      ctx.beginPath();
      for (let x = a + 10; x < b - 6; x += 22) { const d = tx.strand > 0 ? 2 : -2; ctx.moveTo(x - d, mid - 1.5); ctx.lineTo(x + d, mid + 0.5); ctx.lineTo(x - d, mid + 2.5); }
      ctx.stroke();
    }
    for (let i = 0; i < tx.exons.length; i += 2) {
      const s = tx.exons[i], e = tx.exons[i + 1]; if (e < vs || s > ve) continue;
      const ex0 = px(s), ex1 = px(e);
      ctx.fillRect(ex0, mid - 2, Math.max(1, ex1 - ex0), 5); // UTR height
      const c0 = Math.max(s, tx.cdsStart), c1 = Math.min(e, tx.cdsEnd);
      if (c1 > c0) ctx.fillRect(px(c0), mid - 4, Math.max(1, px(c1) - px(c0)), 9);
      // exon number (in the transcript's direction) inside the exon when there is room
      if (ex1 - ex0 >= 26) {
        const n = tx.strand > 0 ? i / 2 + 1 : tx.exons.length / 2 - i / 2, xa = Math.max(ex0, 0), xb = Math.min(ex1, W);
        if (xb - xa >= 26) { ctx.save(); ctx.font = '600 8px ' + SANS; ctx.fillStyle = COL.css.panel; ctx.textBaseline = 'middle'; ctx.fillText(t('gene.exShort', { n }), (xa + xb) / 2, mid + 0.5); ctx.restore(); }
      }
    }
    if (withLabel) ctx.fillText(label, cx, top + GENE_ROW - 0.5);
    pn.geneHits.push({ tx, row, x0: Math.min(a, withLabel ? e0 : a), x1: Math.max(b, withLabel ? e1 : b) });
  }
  ctx.strokeStyle = COL.css.line; ctx.beginPath(); ctx.moveTo(0, y0 + GENE_H - 1.5); ctx.lineTo(W, y0 + GENE_H - 1.5); ctx.stroke();
  ctx.restore();
}
function geneHit(x, y) {
  const row = Math.floor((y - geneTop()) / GENE_ROW), hits = CUR.geneHits || [];
  return (hits.find(h => h.row === row && x >= h.x0 - 2 && x <= h.x1 + 2) || hits.find(h => x >= h.x0 - 2 && x <= h.x1 + 2) || {}).tx || null;
}
// Details of a transcript, and where the clicked position falls in it (exon / intron number).
function showGeneCard(tx, pos, gx, y) {
  const c = $('card'), name = S.contigs[S.view.refId].name, part = txPart(tx, pos);
  c.classList.remove('narrow');
  cardState = { pn: CUR, gene: tx };
  const L = [['kv', t('gene.symbol'), tx.sym + (tx.hgnc ? ' (' + tx.hgnc + ')' : '')], ['txt', tx.name], ['sep'],
    ['kv', t('gene.set'), tx.clinical ? 'MANE Plus Clinical' : 'MANE Select'], ['kv', 'Ensembl', tx.enst], ['kv', 'RefSeq', tx.nm],
    ['kv', t('gene.loc'), `${name}:${fmtInt(tx.start + 1)}-${fmtInt(tx.end)} (${tx.strand > 0 ? '+' : '−'})`],
    ['kv', t('gene.exons'), tx.exons.length / 2]];
  if (tx.cdsEnd > tx.cdsStart) L.push(['kv', t('gene.cds'), `${fmtInt(tx.cdsStart + 1)}-${fmtInt(tx.cdsEnd)}`]);
  const B = [['kv', t('card.location'), `${name}:${fmtInt(pos + 1)}`]];
  if (part) B.push(['kv', t('gene.where'), part.exon ? t('gene.exonN', { n: part.exon, of: part.of }) + (part.coding ? '' : ' (UTR)') : t('gene.intronN', { n: part.intron, of: part.of })]);
  c.classList.remove('wide');
  c.innerHTML = '<div class="card-head"><button class="btn card-x" id="closeCard" aria-label="' + esc(t('btn.close')) + '" title="' + esc(t('btn.close')) + '">×</button></div>' + `<div class="cols" style="--n:1"><div class="col">${linesHtml(L)}<div class="loc">${linesHtml(B, 'b')}</div></div></div>` +
    `<div class="card-actions"><button class="btn" id="geneZoom">${esc(t('gene.zoom'))}</button><button class="btn" id="copyGene">${esc(t('card.copy'))}</button></div>`;
  c.hidden = false;
  placeCard(gx, y);
  const pn = CUR;
  $('closeCard').onclick = () => { hideCard(); };
  $('copyGene').onclick = () => navigator.clipboard.writeText(linesText(L) + '\n' + linesText(B)).then(() => toast(t('copied')), () => toast(t('copyFail')));
  $('geneZoom').onclick = () => { if (!S.panels.includes(pn)) return; usePanel(pn); hideCard(); navPush(); const pad = Math.max(50, Math.round((tx.end - tx.start) * 0.05)); goto(contigId(tx.chr), tx.start - pad, tx.end + pad); };
}
// Gene names offered while typing in the locus field (for the word being typed).
function updateGeneSuggest() {
  const dl = $('geneList'); if (!dl) return;
  const v = $('locus').value, word = v.slice(v.lastIndexOf(' ') + 1);
  const list = /[:\-]/.test(word) ? [] : geneSuggest(word, 12);
  dl.replaceChildren(...list.map(sym => { const o = document.createElement('option'); o.value = v.slice(0, v.length - word.length) + sym; return o; }));
}
$('locus').addEventListener('input', updateGeneSuggest);

// ======================= Annotation tracks (BED, bedGraph, VCF, GTF, GFF3) =======================
// Fixed bands under the gene track, shared by all panels; each named by a small label (× closes it).
// Data come from src/tracks.js; click a feature for its details.
const ANN = { tracks: [], seq: 0 };
const ANN_ROW = 16, ANN_HDR = 12, VCF_SITE = 9, VCF_GT = 9, VCF_GT_MAX = 8, BG_H = 24;
// each track: a 12 px name line (with × on the right), then its features
function annHeight(a) {
  if (a.kind === 'signal') return sigHeight(a);
  if (a.kind === 'bedgraph') return ANN_HDR + BG_H;
  if (a.kind === 'vcf') return ANN_HDR + VCF_SITE + 2 + Math.min(VCF_GT_MAX, a.ix.samples.length) * VCF_GT;
  return ANN_HDR + 2 * ANN_ROW;
}
// ---- Track types switched on and off for all samples at once (this session only) ----
// Switching samples (BAM / CRAM) off stops reading reads, so a whole chromosome opens at once with
// the other tracks; the samples are kept aside and come back as they were.
const SHOW = { bam: true, vcf: true, bed: true, gff: true, bedgraph: true, tdf: true, bigwig: true, bigbed: true, genes: true };
const TYPE_LABEL = { bam: 'BAM', vcf: 'VCF', bed: 'BED', gff: 'GFF', bedgraph: 'bedGraph', tdf: 'TDF', bigwig: 'bigWig', bigbed: 'bigBed' };
const typeOf = a => a.type ? a.type : a.kind === 'signal' ? (/\.tdf$/i.test(a.name) ? 'tdf' : 'bigwig') : (a.kind === 'gtf' || a.kind === 'gff') ? 'gff' : a.kind;
function annVis() { return ANN.tracks.filter(a => SHOW[typeOf(a)] !== false); }
function toggleType(k) {
  SHOW[k] = !SHOW[k];
  if (k === 'bam') {
    // off: the reads of all samples are hidden and not read (coverage only, as for a wide window); on:
    // they are read again
    S.selected = null; S.hl = null; hideCard(); clampVScroll(); reloadData();
  } else if (cardState && cardState.ann && typeOf(cardState.ann) === k) hideCard();
  renderTypeChips(); clampScroll(); draw();
}
function renderTypeChips() {
  const box = $('typeChips'); if (!box) return;
  const n = { bam: S.tracks.length };
  for (const a of ANN.tracks) n[typeOf(a)] = (n[typeOf(a)] || 0) + 1;
  const kinds = Object.keys(TYPE_LABEL).filter(k => n[k]);
  box.replaceChildren(...(ANN.tracks.length ? kinds : []).map(k => {
    const b = document.createElement('button');
    b.className = 'btn chip' + (SHOW[k] ? ' on' : ''); b.setAttribute('aria-pressed', String(SHOW[k]));
    b.textContent = (SHOW[k] ? '✓ ' : '') + TYPE_LABEL[k] + (n[k] > 1 ? ' ' + n[k] : '');
    b.title = t(SHOW[k] ? 'tip.typeOff' : 'tip.typeOn', { type: TYPE_LABEL[k] });
    b.onclick = () => toggleType(k);
    return b;
  }));
}
function annTopOf(a) { const L = stackLayout(); return covTop() + (L.y.get(a) || 0) - (S.vscroll || 0); }
function annAt(y) {
  if (y < covTop()) return null; // under the fixed ruler
  for (const a of annVis()) { const y0 = annTopOf(a), h = annHeight(a); if (y >= y0 && y < y0 + h + 2) return Object.assign(a, { y0, lbl: y < y0 + ANN_HDR }); }
  return null;
}
async function openTracks(srcs) {
  for (const src of srcs) {
    const key = sourceKey(src);
    if (ANN.tracks.some(a => a.key === key)) { toast(t('sample.already', { name: src.name })); continue; }
    try {
      if (signalKind(src.name)) { ANN.tracks.push(await openSignalTrack(src, key)); continue; } // TDF, bigWig: read by region
      if (isBigBed(src.name)) { ANN.tracks.push(await openBigBedTrack(src, key)); continue; } // bigBed: read by region
      const ix = await loadTrack(src);
      ANN.tracks.push({ id: ++ANN.seq, key, name: src.name, kind: ix.kind, ix, src });
      // most lines unreadable: the file is probably not what its name says; show the first such line
      if (ix.skipped > ix.count && ix.firstBad) toast(t('track.mostBad', { name: src.name, n: fmtInt(ix.skipped), all: fmtInt(ix.skipped + ix.count), line: fmtInt(ix.firstBad.n), text: ix.firstBad.text.replace(/\t/g, ' ⇥ '), format: t('track.fmt.' + ix.kind) }), true);
      else if (ix.skipped) toast(t('track.skipped', { name: src.name, n: fmtInt(ix.skipped), ok: fmtInt(ix.count) }), true);
    } catch (e) { toast(t('track.failed', { name: src.name, msg: errText(e) }), true); }
  }
  renderTypeChips(); clampScroll(); draw();
}
// ---- Ensembl gene tracks: bigBed files published next to LGV (tools/make-genes.js), read by region,
// GRCh38 only. On LGV's own site they come from the same site; elsewhere (a saved LGV.html) from it by
// link. Only parts of these public files are requested; nothing about the user's data is sent.
const GENE_SITE = 'https://avlavrov.github.io/LGV/genes/';
const GENE_SETS = { canonical: { file: 'ensembl.canonical.grch38.bb', label: 'gene.canonical' }, all: { file: 'ensembl.all.grch38.bb', label: 'gene.all' } };
function geneSetUrl(k) { if (HOST) return HOST.geneBase ? HOST.geneBase + GENE_SETS[k].file : null; const here = typeof location !== 'undefined' && location.protocol === 'https:' && location.hostname === 'avlavrov.github.io'; return (here ? new URL('genes/', location.href).href : GENE_SITE) + GENE_SETS[k].file; }
async function applyGeneSets() {
  for (const k of Object.keys(GENE_SETS)) {
    const want = !!P.geneSets[k] && genesActive() && !!geneSetUrl(k), have = ANN.tracks.find(a => a.geneSet === k);
    if (want && !have) {
      try { ANN.tracks.push(await openBigBedTrack(new UrlSource(geneSetUrl(k)), 'geneset:' + k, { geneSet: k, type: 'genes', name: t(GENE_SETS[k].label) })); }
      catch (e) { toast(t('track.failed', { name: t(GENE_SETS[k].label), msg: errText(e) }), true); }
    } else if (!want && have) closeAnn(have);
  }
  renderTypeChips(); clampScroll(); draw();
}
// A bigBed as a BED track: features come by region (BigBedIndex), the view redraws when they arrive.
async function openBigBedTrack(src, key, extra) {
  const f = await openBigBed(src), ix = new BigBedIndex(f);
  const a = Object.assign({ id: ++ANN.seq, key, name: src.name, kind: 'bed', type: 'bigbed', ix, src, bigbed: f }, extra || {});
  ix.onData = e => { if (e && !a.err) { a.err = e; toast(t('track.failed', { name: a.name, msg: errText(e) }), true); } draw(); };
  return a;
}
function closeAnn(a) { ANN.tracks = ANN.tracks.filter(x => x !== a); renderTypeChips(); if (a.ix && a.ix.loader) a.ix.onData = null; if (cardState && cardState.ann === a) hideCard(); clampScroll(); draw(); }
const GT_COL = ['', '#c3c8cf', '#2a5fd6', '#14a3b8'];
function drawAnnTracks(pn) {
  if (!annVis().length || !S.contigs) return;
  const name = S.contigs[S.view.refId].name, vs = S.view.start, ve = viewEnd(), bpp = S.view.bpPerPx, px = p => (p - vs) / bpp;
  const last = CUR === S.panels[S.panels.length - 1];
  pn.annHits = pn.annHits || new Map();
  for (const a of annVis()) {
    const h = annHeight(a), hits = [], y0 = annTopOf(a);
    if (y0 > H || y0 + h < covTop()) { pn.annHits.set(a.id, []); continue; } // scrolled out of sight
    ctx.save(); ctx.beginPath(); ctx.rect(0, y0, W, h); ctx.clip();
    const fy = y0 + ANN_HDR, fh = h - ANN_HDR, list = a.kind === 'signal' ? null : a.ix.query(name, Math.floor(vs), Math.ceil(ve));
    let extra = '';
    if (a.bigbed && a.ix.tooMuch) extra = t('sig.tooMuch');
    if (a.kind === 'signal') extra = drawSignal(a, fy, fh);
    else if (a.kind === 'bedgraph') {
      // one bar per pixel column: the largest value under it; scale from the visible values
      let mx = 0; for (const f of list) mx = Math.max(mx, Math.abs(f.value));
      const neg = a.ix.min < 0, base = neg ? fy + fh / 2 : fy + fh - 1, sc = mx ? (neg ? fh / 2 - 1 : fh - 2) / mx : 0;
      ctx.fillStyle = COL.css.gene;
      for (const f of list) { const x0 = Math.max(0, px(f.start)), x1 = Math.min(W, px(f.end)), v = f.value * sc; ctx.fillRect(x0, v >= 0 ? base - v : base, Math.max(1, x1 - x0), Math.abs(v)); hits.push({ f, x0, x1, row: -1 }); }
      extra = mx ? (neg ? '±' : '0–') + (+mx.toPrecision(3)) : '';
    } else if (a.kind === 'vcf') {
      const ns = Math.min(VCF_GT_MAX, a.ix.samples.length), st = fy;
      for (const f of list) {
        const x0 = px(f.start), w = Math.max(2, px(f.end) - x0);
        const pass = f.filter === 'PASS' || f.filter === '.';
        ctx.fillStyle = pass ? '#c0392b' : COL.css.muted; ctx.fillRect(x0, st, w, VCF_SITE);
        for (let i = 0; i < ns; i++) { const g = vcfGenotype(f, i); const y = st + VCF_SITE + 2 + i * VCF_GT; if (g) { ctx.fillStyle = GT_COL[g]; ctx.fillRect(x0, y, w, VCF_GT - 1); } else { ctx.strokeStyle = COL.css.muted; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y + 0.5, Math.max(1, w - 1), VCF_GT - 2); } }
        hits.push({ f, x0: x0 - 1, x1: x0 + w + 1, row: -1 });
      }
      if (ns) { ctx.font = '8px ' + SANS; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        for (let i = 0; i < ns; i++) { const lbl = a.ix.samples[i]; const y = st + VCF_SITE + 2 + i * VCF_GT + (VCF_GT - 1) / 2; const tw = ctx.measureText(lbl).width; ctx.globalAlpha = 0.8; ctx.fillStyle = COL.css.panel; ctx.fillRect(2, y - 4, tw + 6, 8); ctx.globalAlpha = 1; ctx.fillStyle = COL.css.muted; ctx.fillText(lbl, 5, y + 0.5); } }
    } else drawFeatRows(list, fy, hits, f => f.rgb ? `rgb(${f.rgb.join(' ')})` : COL.css.gene);
    // name line: file name (and the scale of a bedGraph, the number of VCF samples), × on the right
    ctx.font = '600 9.5px ' + SANS; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = COL.css.muted;
    if (a.kind === 'vcf' && a.ix.samples.length > VCF_GT_MAX) extra = t('track.nSamples', { n: fmtInt(a.ix.samples.length), shown: VCF_GT_MAX });
    let label = a.name + (extra ? '  ·  ' + extra : '');
    while (label.length > 4 && ctx.measureText(label).width > W - 30) label = label.slice(0, -2);
    ctx.fillText(label, 6, y0 + ANN_HDR / 2 + 0.5);
    if (last) { ctx.font = '12px ' + SANS; ctx.textAlign = 'center'; ctx.fillText('×', W - 12, y0 + ANN_HDR / 2 + 0.5); }
    ctx.strokeStyle = COL.css.line; ctx.beginPath(); ctx.moveTo(0, y0 + h + 0.5); ctx.lineTo(W, y0 + h + 0.5); ctx.stroke();
    ctx.restore();
    pn.annHits.set(a.id, hits);
  }
}
// Features in two rows (like the gene track): blocks as exons, thick part as coding, name below.
function drawFeatRows(list, y0, hits, colorOf) {
  const vs = S.view.start, ve = viewEnd(), bpp = S.view.bpPerPx, px = p => (p - vs) / bpp, ends = [-Infinity, -Infinity];
  ctx.font = '600 9.5px ' + SANS; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  for (const f of list) {
    const x0 = px(f.start), x1 = px(f.end), a = Math.max(x0, 0), b = Math.min(x1, W);
    const label = f.label || f.name || '', lw = label ? ctx.measureText(label).width : 0;
    const cx = Math.max(lw / 2 + 2, Math.min(W - lw / 2 - 2, (a + b) / 2));
    const e0 = Math.min(a, cx - lw / 2), e1 = Math.max(b, cx + lw / 2);
    let row = ends.findIndex(e => e + 6 <= e0), withLabel = !!label;
    if (row < 0) { row = ends[0] <= ends[1] ? 0 : 1; withLabel = false; }
    ends[row] = Math.max(ends[row], withLabel ? e1 : b);
    const top = y0 + row * ANN_ROW, mid = top + 5, col = colorOf(f);
    ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = 1;
    const ex = f.exons || Int32Array.of(f.start, f.end);
    if (ex.length > 2) { ctx.beginPath(); ctx.moveTo(a, mid + 0.5); ctx.lineTo(b, mid + 0.5); ctx.stroke();
      if (f.strand && b - a > 30) { ctx.beginPath(); for (let x = a + 10; x < b - 6; x += 22) { const d = f.strand > 0 ? 2 : -2; ctx.moveTo(x - d, mid - 1.5); ctx.lineTo(x + d, mid + 0.5); ctx.lineTo(x - d, mid + 2.5); } ctx.stroke(); } }
    const cs = f.cdsStart ?? f.start, ce = f.cdsEnd ?? f.end;
    for (let i = 0; i < ex.length; i += 2) {
      const s = ex[i], e = ex[i + 1]; if (e < vs || s > ve) continue;
      const ex0 = px(s), ex1 = px(e);
      ctx.fillRect(ex0, mid - 2, Math.max(1, ex1 - ex0), 5);
      const c0 = Math.max(s, cs), c1 = Math.min(e, ce);
      if (c1 > c0) ctx.fillRect(px(c0), mid - 4, Math.max(1, px(c1) - px(c0)), 9);
    }
    if (f.strand && ex.length === 2 && b - a > 14) { ctx.fillStyle = COL.css.panel; ctx.beginPath(); const tip = f.strand > 0 ? b : a, d = f.strand > 0 ? -4 : 4; ctx.moveTo(tip + d, mid - 4); ctx.lineTo(tip, mid - 4); ctx.lineTo(tip, mid + 0.5); ctx.fill(); ctx.beginPath(); ctx.moveTo(tip + d, mid + 5); ctx.lineTo(tip, mid + 5); ctx.lineTo(tip, mid + 0.5); ctx.fill(); ctx.fillStyle = col; }
    if (withLabel) ctx.fillText(label, cx, top + ANN_ROW - 0.5);
    hits.push({ f, row, x0: Math.min(a, withLabel ? e0 : a), x1: Math.max(b, withLabel ? e1 : b) });
  }
}
function annClick(a, x, y, gx) {
  if (a.lbl && x > W - 24 && CUR === S.panels[S.panels.length - 1]) { closeAnn(a); return; }
  if (a.kind === 'signal') { sigClick(a, x, y, gx); return; }
  const hits = (CUR.annHits && CUR.annHits.get(a.id)) || [];
  const row = a.kind === 'bed' || a.kind === 'gtf' || a.kind === 'gff' ? Math.floor((y - a.y0 - ANN_HDR) / ANN_ROW) : -1;
  const h = hits.find(k => (k.row === row || k.row === -1) && x >= k.x0 - 2 && x <= k.x1 + 2) || hits.find(k => x >= k.x0 - 2 && x <= k.x1 + 2);
  S.selected = null; S.hl = null;
  if (!h) { hideCard(); draw(); return; }
  showAnnCard(a, h.f, gx, y); draw();
}
function showAnnCard(a, f, gx, y) {
  const c = $('card'), name = S.contigs[S.view.refId].name;
  const st = f.strand > 0 ? ' (+)' : f.strand < 0 ? ' (−)' : '';
  const L = [];
  if (a.kind === 'vcf') {
    L.push(['kv', 'ID', f.id || '.'], ['kv', 'REF', f.ref], ['kv', 'ALT', f.alt], ['kv', 'QUAL', f.qual], ['kv', 'FILTER', f.filter], ['sep']);
    for (const [k, v] of vcfInfo(f)) L.push(v === '' ? ['txt', k] : ['kv', k, v]);
    if (f.gts && a.ix.samples.length) {
      L.push(['sep']);
      const fmt = f.format.split(':'), n = Math.min(a.ix.samples.length, 30);
      for (let i = 0; i < n; i++) { const v = (f.gts[i] || '').split(':'); L.push(['kv', a.ix.samples[i], fmt.map((k, j) => k + '=' + (v[j] ?? '.')).join(' ')]); }
      if (a.ix.samples.length > n) L.push(['txt', t('track.moreSamples', { n: fmtInt(a.ix.samples.length - n) })]);
    }
  } else {
    if (f.name) L.push(['kv', t('track.name'), f.name]);
    if (f.type) L.push(['kv', t('track.type'), f.type]);
    if (f.value !== undefined) L.push(['kv', t('track.value'), String(f.value)]);
    if (f.score !== undefined) L.push(['kv', t('track.score'), String(f.score)]);
    if (f.exons && f.exons.length > 2) L.push(['kv', t('track.blocks'), f.exons.length / 2]);
    if (f.cdsStart !== undefined && f.cdsEnd > f.cdsStart && (f.cdsStart !== f.start || f.cdsEnd !== f.end)) L.push(['kv', t('track.thick'), `${fmtInt(f.cdsStart + 1)}-${fmtInt(f.cdsEnd)}`]);
    if (f.attrs) { L.push(['sep']); let n = 0; for (const [k, v] of Object.entries(f.attrs)) { if (++n > 40) break; L.push(['kv', k, String(v).slice(0, 300)]); } }
  }
  const where = `${name}:${fmtInt(f.start + 1)}` + (f.end - f.start > 1 ? `-${fmtInt(f.end)}` : '') + st;
  cardState = { pn: CUR, ann: a };
  c.classList.remove('wide'); c.classList.add('narrow');
  c.innerHTML = '<div class="card-head"><span class="card-title">' + esc(where) + '</span><button class="btn card-btn" id="copyAnn">' + esc(t('card.copy')) + '</button><button class="btn card-x" id="closeCard" aria-label="' + esc(t('btn.close')) + '" title="' + esc(t('btn.close')) + '">×</button></div>' +
    `<div class="ln">${esc(a.name)}</div>${linesHtml(L)}`;
  c.hidden = false; placeCard(gx, y);
  tips(c, { '#copyAnn': 'tip.copyCard' });
  $('closeCard').onclick = () => { hideCard(); draw(); };
  $('copyAnn').onclick = () => navigator.clipboard.writeText(where + '\n' + linesText(L)).then(() => toast(t('copied')), () => toast(t('copyFail')));
}

// ======================= Chromosome map =======================
// The chromosome of every panel, side by side across the top when panels show different ones, with
// a red box where each panel is (numbered like the panel headers; the active panel's box filled).
// GRCh38 has its bands and centromere; other genomes get a plain bar. A click or drag moves the
// active panel there.
const IDEO = { segs: [] };
const STAIN = { gneg: 0.02, gpos25: 0.28, gpos50: 0.48, gpos75: 0.68, gpos100: 0.86, gvar: 0.36, stalk: 0.3 };
function drawIdeogram() {
  IDEO.segs = [];
  if (!ideoH()) return;
  const chroms = []; for (const pn of S.panels) if (!chroms.includes(pn.view.refId)) chroms.push(pn.view.refId);
  const k = chroms.length, gap = 14, segW = (FULL_W - gap * (k - 1)) / k;
  const bg = hexToRgb(COL.css.bg), fg = hexToRgb(COL.css.fg), mix = d => `rgb(${bg.map((c, i) => Math.round(c + (fg[i] - c) * d)).join(' ')})`;
  ctx.save();
  ctx.fillStyle = COL.css.bg; ctx.fillRect(0, 0, FULL_W, IDEO_H);
  chroms.forEach((rid, j) => {
    const x = j * (segW + gap), name = S.contigs[rid].name, len = S.contigs[rid].len;
    ctx.font = '600 11px ' + SANS; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = COL.css.fg;
    const lw = Math.min(ctx.measureText(name).width + 10, segW * 0.35);
    ctx.save(); ctx.beginPath(); ctx.rect(x, 0, lw - 4, IDEO_H); ctx.clip(); ctx.fillText(name, x + 4, 19); ctx.restore();
    const bx = x + lw, bw = Math.max(8, segW - lw - 6), by = 13, bh = 12;
    const bands = genesActive() ? cytoIn(name) : null;
    ctx.save();
    ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, bh / 2); ctx.clip();
    ctx.fillStyle = mix(STAIN.gneg); ctx.fillRect(bx, by, bw, bh);
    if (bands) for (const b of bands) {
      const x0 = bx + b.s / len * bw, x1 = bx + b.e / len * bw;
      if (b.stain === 'acen') { ctx.fillStyle = '#c4544e'; ctx.fillRect(x0, by + 3, Math.max(0.5, x1 - x0), bh - 6); ctx.fillStyle = COL.css.bg; ctx.fillRect(x0, by, x1 - x0, 3); ctx.fillRect(x0, by + bh - 3, x1 - x0, 3); continue; }
      if (b.stain === 'gneg') continue;
      ctx.fillStyle = mix(STAIN[b.stain] ?? 0.4); ctx.fillRect(x0, by, Math.max(0.5, x1 - x0), bh);
    }
    // band names inside the bands wide enough for them, light on dark bands
    if (bands) {
      ctx.font = '8px ' + SANS; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      let free = bx;
      for (const b of bands) {
        if (b.stain === 'acen') continue;
        const x0 = bx + b.s / len * bw, x1 = bx + b.e / len * bw, tw = ctx.measureText(b.name).width;
        if (x1 - x0 < tw + 3 || x0 < free) continue;
        ctx.fillStyle = (STAIN[b.stain] ?? 0.4) > 0.45 ? COL.css.bg : COL.css.muted;
        ctx.fillText(b.name, (x0 + x1) / 2, by + bh / 2 + 0.5); free = x1;
      }
    }
    ctx.restore();
    ctx.strokeStyle = mix(0.55); ctx.lineWidth = 1; ctx.beginPath(); ctx.roundRect(bx + 0.5, by + 0.5, bw - 1, bh - 1, bh / 2); ctx.stroke();
    // where the panels are
    S.panels.forEach((pn, i) => {
      if (pn.view.refId !== rid) return;
      const s = Math.max(0, pn.view.start), e = Math.min(len, pn.view.start + pn.w * pn.view.bpPerPx);
      let m0 = bx + s / len * bw, m1 = bx + e / len * bw;
      if (m1 - m0 < 3) { const c = (m0 + m1) / 2; m0 = c - 1.5; m1 = c + 1.5; }
      ctx.strokeStyle = '#e0312b'; ctx.lineWidth = 2; ctx.strokeRect(m0, by - 2, m1 - m0, bh + 4);
      if (pn === S.active) { ctx.fillStyle = 'rgb(224 49 43 / .28)'; ctx.fillRect(m0, by - 2, m1 - m0, bh + 4); }
      if (S.panels.length > 1) { ctx.font = '700 9px ' + SANS; ctx.textAlign = 'center'; ctx.fillStyle = '#e0312b'; ctx.fillText(String(i + 1), (m0 + m1) / 2, 6); }
    });
    IDEO.segs.push({ rid, x, w: segW, bx, bw, len });
  });
  ctx.strokeStyle = COL.css.line; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, IDEO_H - 0.5); ctx.lineTo(FULL_W, IDEO_H - 0.5); ctx.stroke();
  ctx.restore();
}
// A click or drag on the map: the active panel moves there (to that chromosome if it is another one).
function ideoGo(x) {
  const seg = IDEO.segs.find(g => x >= g.x && x < g.x + g.w + 14) || IDEO.segs[IDEO.segs.length - 1]; if (!seg) return;
  usePanel(S.active);
  const pos = Math.max(0, Math.min(seg.len, (x - seg.bx) / seg.bw * seg.len)), span = W * S.view.bpPerPx;
  goto(seg.rid, pos - span / 2, pos + span / 2);
}

// ======================= Startup =======================
// The bundled genes load in the background; the chosen reference (GRCh38 by default) opens.
async function startup() {
  const cyto = $('cgv-cyto'); if (cyto) parseCyto(cyto.textContent);
  const mane = $('cgv-mane');
  if (mane && mane.textContent.trim()) loadGenes(mane.textContent.trim()).then(() => { S._g38 = null; draw(); }).catch(e => console.error(e));
  if (HOST_READ) hostNotice();
  const L = launchParams();
  if (L) { openLaunch(L); return; }
  let what = P.startReference, pr = null;
  if (what === 'last') {
    const v = getLastRef();
    if (v && v.kind === 'file') { // after the graphics warning, if there is one, so it is not covered
      const ask = () => { if (!S.fasta) toastAction(t('start.lastFile', { name: v.name }), t('start.lastFileBtn'), reopenRefFile); };
      if (GL_SOFTWARE) setTimeout(ask, 1800); else ask();
      return;
    }
    if (v && v.kind === 'url' && okLink(v.url)) pr = { fa: v.url, label: urlPath(v.url).split('/').pop() || v.url };
    else what = v && v.kind === 'preset' && presetOf(v.key) ? v.key : DEFAULT_REF;
  }
  if (what === 'demo') { openDemo(); return; }
  pr = pr || presetOf(what); if (!pr) return;
  $('refUrl').value = pr.fa;
  const ok = await openReference(refSources(pr), { quiet: true, noGoto: true, ifIdle: true });
  if (ok === 'busy') return; // the user opened something first
  if (!ok) { toast(t('start.refFailed', { name: pr.label }), true); openDemo(); return; }
  toast(t('start.ref', { name: pr.label }));
  const i = Math.max(0, contigId('chr1'));
  // waits for the genes (a moment) so the first view can open on a gene
  for (let k = 0; k < 20 && !GENES.ready; k++) await new Promise(r => setTimeout(r, 100));
  const l = what === 'hg38' ? parseLocus(START_GENE) : null;
  if (S.tracks.length) return;
  if (l && !l.error) goto(l.id, l.s, l.e); else goto(i, 0, Math.min(S.contigs[i].len, 100000));
  S.viewSet = true;
}
const START_GENE = 'BRCA1';

// ======================= Opening from a link =======================
// LGV.html#ref=hg38&file=https://…/sample.bam&locus=CFTR — so another system (a LIMS, a report, a
// table of variants) can open a sample at a place. Parameters after # stay in the browser (they are
// not sent to the server hosting LGV); after ? works too.
//   ref    hg38 | hg19 | chm13 | demo, or a link to a FASTA (.fai next to it; .gzi for .fa.gz)
//   file   a BAM / CRAM / annotation track link; may repeat
//   index  the index of the BAM / CRAM files, in the same order (else looked for next to each file)
//   locus  loci or genes; several separated by spaces open side by side
// Only https links (and http on this computer) are read. Access tokens are never taken from a link.
// Paths on the page's own server ('/d/…') are read too (resolved against the page); a page served by
// an LGV server (server mode) reads only its own server.
const webLink = u => { try { const x = new URL(u); return x.protocol === 'https:' || (x.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(x.hostname)); } catch (e) { return false; } };
// → the link to read (a path made absolute), or null when it may not be read
function linkUrl(u) {
  if (typeof u !== 'string') return null;
  if (HOST && !onDataPath(u, location.href, HOST.dataPaths)) return null; // server mode: the server's data paths only
  if (u.startsWith('/')) { const x = ownPath(u, location.href); return x && webLink(x) ? x : null; }
  if (HOST) return isPageOrigin(u) && webLink(u) ? new URL(u).href : null;
  return webLink(u) ? u : null;
}
const okLink = u => !!linkUrl(u);
// a typed link: an own path or (server mode) any link is checked; otherwise taken as typed, as before
const linkOrSame = u => !u ? '' : HOST || u.startsWith('/') ? linkUrl(u) : u;
function launchParams() {
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.replace(/^#/, ''));
  const get = k => [...q.getAll(k), ...h.getAll(k)].map(v => v.trim()).filter(Boolean);
  const L = { ref: get('ref')[0] || '', files: get('file').slice(0, 50), index: get('index').slice(0, 50), locus: get('locus').join(' ').slice(0, 2000) };
  if (!L.ref && !L.files.length && !L.locus) return null;
  const bad = [...L.files, ...L.index, ...(presetOf(L.ref) || L.ref === 'demo' || !L.ref ? [] : [L.ref])].filter(u => !okLink(u));
  L.files = L.files.map(linkUrl).filter(Boolean); L.index = L.index.map(linkUrl).filter(Boolean);
  if (L.ref && !presetOf(L.ref) && L.ref !== 'demo') L.ref = linkUrl(L.ref) || '';
  if (bad.length) L.bad = bad;
  return L;
}
async function openLaunch(L) {
  if (L.bad) toast(t(HOST ? 'launch.badHost' : 'launch.bad', { n: L.bad.length }), true);
  if (L.ref === 'demo') { await openDemo(); }
  else {
    // server mode, no ref given: the last server reference opened here, else the server's first
    const dflt = HOST ? DEFAULT_REF : P.startReference;
    const pr = presetOf(L.ref || dflt) || (L.ref && okLink(L.ref) ? { fa: L.ref, label: urlPath(L.ref).split('/').pop() } : null);
    if (pr) {
      $('refUrl').value = pr.fa;
      const ok = await openReference(refSources(pr), { quiet: true, noGoto: true });
      if (!ok) toast(t('start.refFailedLink', { name: pr.label || pr.fa }), true);
    }
  }
  for (let k = 0; k < 20 && !GENES.ready; k++) await new Promise(r => setTimeout(r, 100));
  const tracks = L.files.filter(u => isTrackFile(urlPath(u))), bams = L.files.filter(u => !tracks.includes(u));
  if (tracks.length) await openTracks(tracks.map(u => new UrlSource(u)));
  for (let i = 0; i < bams.length; i++) {
    const u = bams[i], cram = /\.cram$/i.test(urlPath(u)), ext = cram ? '.cram' : '.bam', ie = IDX_EXT[ext];
    const cands = L.index[i] ? [L.index[i]] : [addSuffix(u, ie), swapExt(u, ext, ie)].filter((x, j, a) => x && a.indexOf(x) === j);
    await openBam(new UrlSource(u), cands.map(x => new UrlSource(x)));
  }
  if (!S.contigs) return;
  const l = L.locus ? parseLoci(L.locus) : null;
  if (l && !l.error) setPanels(l);
  else { if (l && l.error) toast(l.error); if (!S.viewSet) { const i = Math.max(0, contigId('chr1')); goto(i, 0, Math.min(S.contigs[i].len, 100000)); } }
  S.viewSet = true;
}
// The link to what is on screen: the reference, samples and tracks opened by link, every panel's locus.
// Files from this computer cannot be in a link; neither can access tokens.
function viewLink() {
  const p = new URLSearchParams(), skipped = [];
  if (S.fasta) {
    const u = S.fasta.src && S.fasta.src.url, pre = Object.entries(REF_PRESETS).find(([, v]) => v.fa === u);
    if (pre) p.append('ref', pre[0]); else if (u) p.append('ref', u); else skipped.push(S.fasta.name);
  }
  for (const T of S.tracks) {
    if (T.demo) { p.set('ref', 'demo'); continue; }
    if (T.bam.src instanceof UrlSource && !Object.keys(T.bam.src.headers || {}).length) { p.append('file', T.bam.src.url); if (T.bam.baiSrc instanceof UrlSource) p.append('index', T.bam.baiSrc.url); }
    else skipped.push(T.name);
  }
  for (const a of ANN.tracks) { if (a.src instanceof UrlSource && !Object.keys(a.src.headers || {}).length) p.append('file', a.src.url); else skipped.push(a.name); }
  if (S.contigs) p.append('locus', S.panels.map(panelLocus).join(' ').replace(/,/g, ''));
  return { url: location.href.replace(/[?#].*$/, '') + '#' + p.toString(), skipped };
}
// Server mode: the server's own link from its template (`/open?sample=…&locus=…`): sample ids from the
// data paths /d/<token>/<sampleId>/<file>, the loci of every panel, the server reference's id. No file
// paths and no tokens; samples opened otherwise are named as left out.
function serverLink() {
  const samples = [], skipped = [];
  for (const T of S.tracks) { const id = T.bam.src instanceof UrlSource && sampleIdOf(T.bam.src.url, location.href); if (id) { if (!samples.includes(id)) samples.push(id); } else skipped.push(T.name); }
  for (const a of ANN.tracks) if (!a.geneSet) skipped.push(a.name);
  const u = S.fasta && S.fasta.src && S.fasta.src.url, ref = Object.keys(REF_PRESETS).find(k => REF_PRESETS[k].fa === u) || '';
  const locus = S.contigs ? S.panels.map(panelLocus).join(' ').replace(/,/g, '') : '';
  return { url: fillLinkTemplate(HOST.linkTemplate, location.href, { samples, locus, ref }), skipped };
}
$('copyLink').onclick = () => {
  const { url, skipped } = HOST ? serverLink() : viewLink();
  navigator.clipboard.writeText(url).then(() => toast(skipped.length ? t(HOST ? 'link.copiedSkippedHost' : 'link.copiedSkipped', { names: skipped.join(', ') }) : t('link.copied'), !!skipped.length), () => toast(t('copyFail')));
};

// ======================= Snapshot =======================
// The view as it is on screen (all panels, the chromosome map, genes, tracks, coverage, reads) saved
// as a PNG at screen resolution, with a line naming the loci, the samples and the date.
function saveSnapshot() {
  if (!S.contigs) return;
  render(); // draws now, so the GPU picture is still there to be copied
  const foot = Math.round(18 * DPR), c = document.createElement('canvas');
  c.width = glCanvas.width; c.height = glCanvas.height + foot;
  const g = c.getContext('2d');
  g.fillStyle = COL.css.bg; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(glCanvas, 0, 0); g.drawImage(ov, 0, 0);
  const loci = S.panels.map(panelLocus).join('  '), names = S.tracks.map(T => T.name + (T.bam.samples.length ? ' (' + T.bam.samples.join(', ') + ')' : '')).join(', ');
  const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
  g.fillStyle = COL.css.muted; g.font = Math.round(11 * DPR) + 'px ' + SANS; g.textBaseline = 'middle';
  g.fillText(['LGV', loci, names, (S.fasta ? S.fasta.name : ''), date].filter(Boolean).join('  ·  '), 6 * DPR, glCanvas.height + foot / 2);
  const first = S.panels[0], fname = 'LGV_' + (S.contigs[first.view.refId].name + '_' + Math.max(1, Math.round(first.view.start + 1)) + '-' + Math.round(first.view.start + first.w * first.view.bpPerPx)).replace(/[^\w.-]+/g, '_') + (S.panels.length > 1 ? '_and_' + (S.panels.length - 1) + '_more' : '') + '.png';
  c.toBlob(b => {
    if (!b) { toast(t('snap.fail')); return; }
    const a = document.createElement('a'), u = URL.createObjectURL(b);
    a.href = u; a.download = fname; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 10000);
    toast(t('snap.saved', { name: fname }));
  }, 'image/png');
}
$('snapBtn').onclick = saveSnapshot;

// ======================= About =======================
const LGV_INFO = { version: '0.9.0', build: '__BUILD_DATE__', buildId: '__BUILD_ID__', hash: '__BUILD_HASH__', mane: '__MANE__' };
// ---- Update check: a copy of LGV.html opened from disk (or anywhere but LGV's site) asks LGV's site
// once for its version.json (the build time only; nothing about the user or the data is sent). When
// the site's build is newer, a message offers the new version: online, or LGV.html to save.
const LGV_SITE = 'https://avlavrov.github.io/LGV/';
const UPDATE_URL = LGV_SITE + 'version.json';
const LGV_SRC = 'https://github.com/avlavrov/LGV';
// which build this is: 'LGV' (main) or 'LGVt' (main + the transcriptome modules); set by tools/build.js
const LGV_FLAVOR = '__FLAVOR__';
async function checkUpdate() {
  if (HOST) return; // a page served by an LGV server: the server's admin updates LGV
  if (typeof location !== 'undefined' && location.hostname === 'avlavrov.github.io') return; // the site itself is the latest
  if (LGV_FLAVOR !== 'LGV') return; // the transcriptome build (LGVt) is not compared with the main version
  try {
    const r = await fetch(UPDATE_URL, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) return;
    const v = await r.json();
    if (!v || typeof v.build !== 'string' || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v.build) || !(v.build > LGV_INFO.buildId)) return;
    // the same program built again (by the site's workflow) is not a new version
    if (typeof v.hash === 'string' && v.hash === LGV_INFO.hash) return;
    const el = $('toast'), mane = typeof v.mane === 'string' ? v.mane.slice(0, 20) : '', gencode = typeof v.gencode === 'string' ? v.gencode.slice(0, 20) : '';
    el.innerHTML = `<span>${esc(t('update.new', { date: v.build.slice(0, 10), data: [mane && 'MANE ' + mane, gencode && 'GENCODE ' + gencode].filter(Boolean).join(', ') }))} <a href="${esc(LGV_SITE)}" target="_blank" rel="noopener noreferrer">${esc(t('update.open'))}</a> · <a href="#" id="saveNew">${esc(t('update.save'))}</a></span><button class="toast-x" aria-label="${esc(t('btn.close'))}">×</button>`;
    $('saveNew').onclick = e => { e.preventDefault(); saveNewVersion(); };
    el.hidden = false; clearTimeout(toastTimer);
  } catch (e) { /* offline, or the page may not connect: nothing to say */ }
}
// The new LGV.html from LGV's site, saved as a file: where the browser can ask (Chrome, Edge), in a
// save dialog that can replace the old copy; elsewhere as a download (then replace the old file).
const SAVE_URL = LGV_SITE + 'LGV.html';
async function saveNewVersion() {
  let picker = null;
  try { if (window.showSaveFilePicker) picker = await window.showSaveFilePicker({ suggestedName: 'LGV.html', types: [{ description: 'LGV', accept: { 'text/html': ['.html'] } }] }); }
  catch (e) { if (e && e.name === 'AbortError') return; picker = null; }
  try {
    toast(t('update.saving'), true);
    const r = await fetch(SAVE_URL, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob(), head = await blob.slice(0, 64).text();
    if (!/^<!doctype html>/i.test(head)) throw new Error('not LGV.html');
    if (picker) { const w = await picker.createWritable(); await w.write(blob); await w.close(); toast(t('update.saved', { name: picker.name })); return; }
    const a = document.createElement('a'), u = URL.createObjectURL(blob);
    a.href = u; a.download = 'LGV.html'; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000);
    toast(t('update.downloaded'), true);
  } catch (e) { toast(t('update.failed', { msg: errText(e) }), true); }
}
function showAbout() {
  const el = $('aboutBody'), v = LGV_INFO.build.startsWith('__') ? '' : ' · ' + LGV_INFO.build;
  el.replaceChildren();
  const add = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; el.append(e); return e; };
  add('p', t('about.version', { v: LGV_INFO.version }) + v, 'about-ver');
  add('p', t('about.copy'));
  // where LGV lives: the site and the source code (plain links; opened only when clicked)
  const links = add('p', '');
  for (const [k, u] of HOST ? [['about.source', LGV_SRC]] : [['about.online', LGV_SITE], ['about.source', LGV_SRC]]) {
    if (links.childNodes.length) links.append(' · ');
    const a = document.createElement('a'); a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = t(k); links.append(a);
  }
  add('p', t('about.built'));
  add('p', t('about.asis'), 'hint');
  add('h2', t('about.third'));
  const ul = document.createElement('ul'); ul.className = 'about-list'; el.append(ul);
  for (const k of ['about.htscodecs', 'about.mane', 'about.genes', 'about.bands', 'about.refs']) { const li = document.createElement('li'); li.textContent = t(k); ul.append(li); }
  add('p', t('about.guide'), 'hint');
  add('h2', t('about.diag'));
  // the explanation in the tooltip; the button says how many entries there are
  const b = document.createElement('button'); b.className = 'btn'; b.textContent = t('about.diagCopy') + ' (' + DIAG.length + ')'; b.title = t('about.diagHint', { n: DIAG.length }); el.append(b);
  b.onclick = () => {
    const env = `LGV ${LGV_INFO.version}${v} · ${navigator.userAgent} · ${navigator.hardwareConcurrency || '?'} cores · workers ${POOL.ok ? POOL.workers.length : 'off'}`;
    navigator.clipboard.writeText([env, ...DIAG].join('\n')).then(() => toast(t('copied')), () => toast(t('copyFail')));
  };
  closePanels(); $('aboutPanel').hidden = false;
}
$('aboutBtn').onclick = () => { if ($('aboutPanel').hidden) showAbout(); else $('aboutPanel').hidden = true; };
// ---- Server mode: the page's controls, the block's notice, the end of a session ----
function hostNotice() {
  if (HOST_READ.bad) { diag('host', 'lgv-host block not valid: locked to this server'); return; } // the message: after the start
  diag('host', 'server mode: ' + Object.keys(HOST.presets).length + ' reference(s)');
  for (const f of HOST_READ.dropped) diag('host', 'lgv-host field dropped: ' + f);
}
if (HOST) {
  // the server's references replace the public ones in Open → Reference and in View → At start open
  const sel = $('refPreset');
  for (const o of [...sel.options]) if (o.value) o.remove();
  for (const k of Object.keys(HOST.presets)) { const o = document.createElement('option'); o.value = k; o.textContent = HOST.presets[k].label; sel.append(o); }
  for (const o of [...$('startRef').options]) if (!['last', 'demo', 'none'].includes(o.value)) o.remove();
  if (HOST.catalogUrl) { $('catalogBtn').href = HOST.catalogUrl; $('catalogBtn').hidden = false; }
  if (!HOST.linkTemplate) $('copyLink').hidden = true; // a link with file paths would carry the server's tokens
}
// A 401 from the page's own server in server mode: the sign-in has ended. One message with a link to
// sign in again; it returns to the server's link for this view (never to a path with tokens). Nothing is
// retried. Called through errText(), so every place that shows a reading error shows this message.
let sessionShown = 0;
function sessionExpired() {
  if (!HOST) return false;
  if (Date.now() - sessionShown > 1000) {
    sessionShown = Date.now(); diag('session', '401 from this server: sign-in needed');
    let next = location.pathname;
    try { if (HOST.linkTemplate) { const u = new URL(serverLink().url); next = u.pathname + u.search; } } catch (e) { /* the page's path */ }
    if (!/^\/(?![/\\])/.test(next) || next.includes('\\')) next = '/'; // one '/' then a path: never '//host'
    if (!HOST.loginUrl) { setTimeout(() => toast(t('session.expired'), true)); return true; }
    const href = HOST.loginUrl + (HOST.loginUrl.includes('?') ? '&' : '?') + 'next=' + encodeURIComponent(next);
    setTimeout(() => { // after the message of the place that met the error (and the graphics warning at start)
      const el = $('toast');
      el.innerHTML = `<span>${esc(t('session.expired'))} <a href="${esc(href)}">${esc(t('session.signIn'))}</a></span><button class="toast-x" aria-label="${esc(t('btn.close'))}">×</button>`;
      el.hidden = false; clearTimeout(toastTimer);
    }, GL_SOFTWARE && performance.now() < 1800 ? 1800 - performance.now() : 0);
  }
  return true;
}
startup().finally(() => {
  // after the start messages (and the graphics warning, if there is one), so it stays
  if (HOST_READ && HOST_READ.bad) setTimeout(() => toast(t('host.bad'), true), GL_SOFTWARE ? 1800 : 0);
  setTimeout(checkUpdate, 3000); // the update check after the start message
});
