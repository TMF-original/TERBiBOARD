/* TERBiBOARD – eigenständige Neuentwicklung nach dem Vorbild von Weitzboard.
   Copyright (C) 2026 DocTERBi (TERBi Teaching)
   SPDX-License-Identifier: GPL-3.0-only

   Dieses Programm ist freie Software: Sie können es unter den Bedingungen der GNU General Public
   License, Version 3, wie von der Free Software Foundation veröffentlicht, weitergeben und/oder
   verändern. Es wird OHNE JEDE GEWÄHRLEISTUNG bereitgestellt. Details: Datei LICENSE.
   Name und Logo „TERBi Teaching“ (logo.png) sind von der Lizenz ausgenommen.

   Datenmodell: els = Array unveränderlicher Elementobjekte (Z-Reihenfolge).
     Strich: {id, t:'s', pts:[[x,y,p],…], c, w}
     Text:   {id, t:'t', x, y, s, c, txt, tw?, b?}   (tw = feste Breite, b:1 = Rahmen, ab v9.1)
     Bild:   {id, t:'i', x, y, w, h, href}
     HTML:   {id, t:'h', x, y, w, h, bw, oy, oh, html}   (ab v9.5: Ausschnitt oy/oh eines bei Breite bw gesetzten HTML)
   Jede Änderung erzeugt neue Objekte bzw. ein neues Array -> Undo = Array-Referenzen. */
(() => {
'use strict';

// ===================================================================== Grundlagen
const NS = 'http://www.w3.org/2000/svg', XH = 'http://www.w3.org/1999/xhtml';
const VERSION = '2026-11-28';
const COLORS = ['#FFFFFF','#000000','#DDDDDD','#CC6677','#882255','#117733','#88CCEE','#332288','#999933','#DDCC77'];
const TEXT_FONT = 'system-ui,"Segoe UI",Arial,sans-serif';
const $ = id => document.getElementById(id);
const svg = $('board'), cont = $('container');
const r1 = n => Math.round(n * 10) / 10;
const r2 = n => Math.round(n * 100) / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

let els = [];                 // Elemente
let W = 1200, H = 800;        // logische Größe der Fläche
const STD_W = 1460;           // v9.3: feste Breite neuer Boards (wie die Tafelbilder)
// v9.3: Zoom nur für die Anzeige (1 = füllt die Fensterbreite); pro Gerät und Fenster gemerkt, nie in der Datei
const ZOOM_KEY = 'wb2.zoom' + (location.hash === '#mirror' ? '.m' : '');
const ZMIN = .5, ZMAX = 2;
let zoom = 1;
try { const z = parseFloat(localStorage.getItem(ZOOM_KEY)); if (z >= ZMIN && z <= ZMAX) zoom = z; } catch (e) {}
let mode = 'draw';            // draw | select | text | erase
let color = '#000000', strokeW = 3, fontSize = 28;   // v9.9: Standard-Stärke mittel
let textFrame = false;        // v9.1: neue Textfelder mit Rahmen?
try { textFrame = localStorage.getItem('wb2.frame') === '1'; } catch (e) {}
let sel = new Set();          // ausgewählte ids
let undoStack = [], redoStack = [];
let dirty = false, fileHandle = null, fileName = null, fingerDraw = false;
let clip = null, pasteCount = 0, lastStrokeId = null, lastPointer = null;
let idc = 0;
// Fensterkennung im Präfix, damit zwei gekoppelte Fenster keine gleichen ids vergeben
const IDP = 'e' + Math.random().toString(36).slice(2, 7);   // v10.6: länger, da mehrere Boards und Sitzungen zusammenkommen
const nid = () => IDP + (++idc).toString(36);
const IS_MIRROR = location.hash === '#mirror';

// SVG-Ebenen
const gBg = mk('g', { id: 'bg' }), gInk = mk('g', { id: 'ink' }), gTxt = mk('g', { id: 'txt' }), gUi = mk('g', { id: 'ui' });
svg.append(gBg, gInk, gTxt, gUi);

function mk(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function toast(msg, ms = 1800) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), ms);
}
const scale = () => svg.clientWidth / W || 1;
function toLogical(e) {
  const r = svg.getBoundingClientRect(), s = r.width / W;
  return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s };
}
// v9.3: linker Rand der Tafel im Scrollbereich (SVG-Elemente haben kein offsetLeft)
function boardLeft() { return svg.getBoundingClientRect().left - cont.getBoundingClientRect().left + cont.scrollLeft; }
function viewRect() { // sichtbarer Bereich in logischen Koordinaten
  const s = scale(), x = Math.max(0, (cont.scrollLeft - boardLeft()) / s);
  return { x, y: cont.scrollTop / s, w: Math.min(W - x, cont.clientWidth / s), h: cont.clientHeight / s };
}

// ===================================================================== Geometrie
const hwOf = (w, p) => w * (0.35 + 1.3 * p) / 2;   // halbe Strichbreite bei Druck p

// v9.7: wird nicht mehr verwendet (automatische Glättung abgeschaltet), bleibt für einen möglichen Schalter erhalten
function chaikin(p) {
  for (let k = 0; k < 2 && p.length > 2; k++) {
    const q = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      // Ecken nur um höchstens ~1,5 Einheiten abrunden: dichte Handschrift wird glatt,
      // lange Strecken (Rechtecke, Pfeile, importierte Formen) behalten scharfe Ecken
      const t = Math.min(.25, 1.5 / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1)), u = 1 - t;
      q.push([u*a[0]+t*b[0], u*a[1]+t*b[1], u*a[2]+t*b[2]],
             [t*a[0]+u*b[0], t*a[1]+u*b[1], t*a[2]+u*b[2]]);
    }
    q.push(p[p.length - 1]); p = q;
  }
  return p;
}

// Umriss eines drucksensitiven Strichs als gefüllter Pfad
function outline(pts, w) {
  const f = n => r1(n);
  const first = pts[0];
  const isDot = pts.every(q => Math.abs(q[0] - first[0]) < .3 && Math.abs(q[1] - first[1]) < .3);
  if (isDot) {
    const h = Math.max(hwOf(w, first[2]), .6);
    return `M${f(first[0] - h)} ${f(first[1])}a${f(h)} ${f(h)} 0 1 0 ${f(2*h)} 0a${f(h)} ${f(h)} 0 1 0 ${f(-2*h)} 0Z`;
  }
  const p = pts, n = p.length, L = [], R = [];   // v9.7: keine automatische Glättung mehr – Strich bleibt exakt wie gezeichnet
  for (let i = 0; i < n; i++) {
    const a = p[Math.max(i - 1, 0)], b = p[Math.min(i + 1, n - 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len, h = hwOf(w, p[i][2]);
    L.push(f(p[i][0] + nx*h) + ' ' + f(p[i][1] + ny*h));
    R.push(f(p[i][0] - nx*h) + ' ' + f(p[i][1] - ny*h));
  }
  const he = f(hwOf(w, p[n-1][2])), hs = f(hwOf(w, p[0][2]));
  return 'M' + L.join('L') + `A${he} ${he} 0 0 0 ` + R.reverse().join('L') + `A${hs} ${hs} 0 0 0 ` + L[0] + 'Z';
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx*dx + dy*dy;
  let t = l2 ? ((px - ax)*dx + (py - ay)*dy) / l2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - ax - t*dx, py - ay - t*dy);
}

const bboxCache = new WeakMap();
function bbox(el) {
  let b = bboxCache.get(el);
  if (b) return b;
  if (el.t === 's') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, pm = 0;
    for (const [x, y, p] of el.pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (p > pm) pm = p; }
    const h = hwOf(el.w, pm);
    b = { x: x0 - h, y: y0 - h, w: x1 - x0 + 2*h, h: y1 - y0 + 2*h };
  } else if (el.t === 't') {
    const node = nodes.get(el.id), d = node && node._dim || { w: el.s * Math.max(1, el.txt.length) * .55, h: el.s * 1.25 };
    b = { x: el.x, y: el.y, w: d.w, h: d.h };
    if (!node || !node._dim) return b; // noch nicht gemessen -> nicht cachen
  } else b = { x: el.x, y: el.y, w: el.w, h: el.h };
  bboxCache.set(el, b);
  return b;
}
function unionBox(list) {
  if (!list.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const el of list) { const b = bbox(el); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
function hit(el, x, y, tol) {
  const b = bbox(el);
  if (x < b.x - tol || x > b.x + b.w + tol || y < b.y - tol || y > b.y + b.h + tol) return false;
  if (el.t !== 's') return true;
  const p = el.pts;
  if (p.length === 1) return Math.hypot(x - p[0][0], y - p[0][1]) <= hwOf(el.w, p[0][2]) + tol;
  for (let i = 1; i < p.length; i++)
    if (segDist(x, y, p[i-1][0], p[i-1][1], p[i][0], p[i][1]) <= hwOf(el.w, p[i][2]) + tol) return true;
  return false;
}
function topHit(x, y, tol) { // oberstes Element; Texte liegen über der Zeichnung
  for (let pass = 0; pass < 2; pass++)
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i];
      if ((pass === 0) !== (el.t === 't')) continue;
      if (hit(el, x, y, tol)) return el;
    }
  return null;
}

// Affine Abbildung x' = ax + sx*(x-ax) + tx  (Verschieben/Skalieren)
function mapEl(el, f, sGeo) {
  if (el.t === 's') return { ...el, pts: el.pts.map(([x, y, p]) => { const q = f(x, y); return [r1(q[0]), r1(q[1]), p]; }), w: r2(el.w * sGeo) };
  if (el.t === 't') { const q = f(el.x, el.y); const o = { ...el, x: r1(q[0]), y: r1(q[1]), s: r1(Math.max(4, el.s * sGeo)) }; if (el.tw) o.tw = r1(Math.max(20, el.tw * sGeo)); return o; }
  const a = f(el.x, el.y), b = f(el.x + el.w, el.y + el.h);
  return { ...el, x: r1(Math.min(a[0], b[0])), y: r1(Math.min(a[1], b[1])), w: r1(Math.abs(b[0] - a[0])), h: r1(Math.abs(b[1] - a[1])) };
}
function rotateEl(el, cx, cy, cw) {
  const rot = (x, y) => cw ? [cx - (y - cy), cy + (x - cx)] : [cx + (y - cy), cy - (x - cx)];
  if (el.t === 's') return { ...el, pts: el.pts.map(([x, y, p]) => { const q = rot(x, y); return [r1(q[0]), r1(q[1]), p]; }) };
  const b = bbox(el), c = rot(b.x + b.w / 2, b.y + b.h / 2);
  return { ...el, x: r1(c[0] - b.w / 2), y: r1(c[1] - b.h / 2) };
}

// ---- Strich-Werkzeuge H / K / F
function straighten(el) {
  const p = el.pts, a = p[0], b = p[p.length - 1];
  const pm = r2(p.reduce((s, q) => s + q[2], 0) / p.length);
  let A = [a[0], a[1]], B = [b[0], b[1]];
  const ang = Math.abs(Math.atan2(B[1] - A[1], B[0] - A[0]) * 180 / Math.PI);
  const dH = Math.min(ang, 180 - ang), dV = Math.abs(90 - ang);
  const force = p.length === 2;                       // zweites H: auf Achse zwingen
  if (dH < 12 || (force && dH <= dV)) { const y = (A[1] + B[1]) / 2; A[1] = B[1] = y; }
  else if (dV < 12 || force) { const x = (A[0] + B[0]) / 2; A[0] = B[0] = x; }
  return { ...el, pts: [[r1(A[0]), r1(A[1]), pm], [r1(B[0]), r1(B[1]), pm]] };
}
function fitArc(el) {
  const p = el.pts;
  if (p.length < 3) return el;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
  const mx = p.reduce((s, q) => s + q[0], 0) / p.length, my = p.reduce((s, q) => s + q[1], 0) / p.length;
  for (const q of p) {
    const x = q[0] - mx, y = q[1] - my, z = x*x + y*y;
    sx += x; sy += y; sxx += x*x; syy += y*y; sxy += x*y; sxz += x*z; syz += y*z; sz += z;
  }
  const n = p.length;
  // Normalengleichungen für x²+y²+Dx+Ey+F=0
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], v = [-sxz, -syz, -sz];
  const det3 = m => m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1]) - m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0]) + m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0]);
  const d = det3(M);
  if (Math.abs(d) < 1e-9) return straighten(el);
  const col = (i) => M.map((row, k) => row.map((x, j) => j === i ? v[k] : x));
  const D = det3(col(0)) / d, E = det3(col(1)) / d, F = det3(col(2)) / d;
  const cx = -D / 2, cy = -E / 2, rr = Math.sqrt(cx*cx + cy*cy - F);
  if (!isFinite(rr) || rr > 1e5) return straighten(el);
  let a0 = Math.atan2(p[0][1] - my - cy, p[0][0] - mx - cx), acc = 0, prev = a0;
  for (let i = 1; i < n; i++) {
    const a = Math.atan2(p[i][1] - my - cy, p[i][0] - mx - cx);
    let da = a - prev; if (da > Math.PI) da -= 2*Math.PI; if (da < -Math.PI) da += 2*Math.PI;
    acc += da; prev = a;
  }
  if (Math.abs(acc) > 2*Math.PI*0.88) acc = Math.sign(acc) * 2 * Math.PI;
  const pm = r2(p.reduce((s, q) => s + q[2], 0) / n);
  const N = Math.max(8, Math.ceil(Math.abs(acc) / (2*Math.PI) * 96));
  const out = [];
  for (let i = 0; i <= N; i++) {
    const a = a0 + acc * i / N;
    out.push([r1(mx + cx + rr*Math.cos(a)), r1(my + cy + rr*Math.sin(a)), pm]);
  }
  return { ...el, pts: out };
}
function flatten(el) {
  const p = el.pts;
  if (p.length < 4) return el;
  return { ...el, pts: p.filter((_, i) => i % 2 === 0 || i === p.length - 1) };
}

// ===================================================================== Text / Formeln
function escHTML(s) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function texHTML(txt) {
  const PH = '\u0001';
  const src = txt.replace(/\\\$/g, PH);
  const parts = src.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/);
  return parts.map(seg => {
    const restore = s => s.split(PH).join('$');
    const isD = seg.startsWith('$$') && seg.endsWith('$$') && seg.length > 4;
    const isI = !isD && seg.length > 2 && seg[0] === '$' && seg[seg.length - 1] === '$';
    if ((isD || isI) && window.katex) {
      const tex = restore(isD ? seg.slice(2, -2) : seg.slice(1, -1));
      try { return katex.renderToString(tex, { displayMode: isD, output: 'mathml', throwOnError: false, strict: 'ignore' }); }
      catch (e) { return escHTML(seg); }
    }
    return escHTML(restore(seg));
  }).join('');
}

// ===================================================================== Rendering
const nodes = new Map();       // id -> DOM-Knoten

// Textmarker (nur Stärke-Stufe 3): halbtransparent, multipliziert sich mit dem Untergrund
function hlStyle(n) {
  n.setAttribute('fill-opacity', '.45'); n.setAttribute('data-hl', '1');
  n.setAttribute('style', 'mix-blend-mode:multiply');
}
// v9.1: Textrahmen – Rahmen in der Schriftfarbe, Hintergrund sehr blass in derselben Farbe
function tint(c, a) {
  let h = String(c || '').replace('#', '');
  if (h.length === 3) h = h.replace(/./g, x => x + x);
  if (!/^[0-9a-f]{6}$/i.test(h)) return `rgba(0,0,0,${a})`;
  const n = parseInt(h, 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}
const FRAME_ALPHA = .08;
function frameDims(s) { return { bw: r1(Math.max(1.5, s * .07)), py: r1(s * .15), px: r1(s * .35), rad: r1(s * .25) }; }
function frameCSS(c, s) {
  const d = frameDims(s);
  return `;box-sizing:border-box;border:${d.bw}px solid ${c};background:${tint(c, FRAME_ALPHA)};border-radius:${d.rad}px;padding:${d.py}px ${d.px}px`;
}
function buildNode(el) {
  let n;
  if (el.t === 's') {
    n = mk('path', { class: 's', d: outline(el.pts, el.w), fill: el.c, 'data-w': el.w,
      'data-pts': el.pts.map(q => q[0] + ',' + q[1] + ',' + q[2]).join(' ') });
    if (el.hl) hlStyle(n);
  } else if (el.t === 'i') {
    n = mk('image', { class: 'i', x: el.x, y: el.y, width: el.w, height: el.h, preserveAspectRatio: 'none', href: el.href });
  } else if (el.t === 'h') {             // v9.5: HTML-Abschnitt
    n = mk('foreignObject', { class: 'h', x: el.x, y: el.y, width: el.w, height: el.h, 'data-bw': el.bw, 'data-oy': el.oy, 'data-oh': el.oh });
    n.appendChild(htmlBox(el));
  } else {
    n = mk('foreignObject', { class: 't', x: el.x, y: el.y, width: 10, height: 10, 'data-s': el.s, 'data-c': el.c, 'data-txt': el.txt });
    const div = document.createElementNS(XH, 'div');
    div.setAttribute('class', 'wbt');
    // feste Breite (tw): Text wird umbrochen; sonst so breit wie die längste Zeile
    const wrap = el.tw ? `white-space:pre-wrap;overflow-wrap:break-word;width:${el.tw}px;` : 'white-space:pre;';
    div.setAttribute('style', `display:inline-block;${wrap}line-height:1.25;font-family:${TEXT_FONT};font-size:${el.s}px;color:${el.c}${el.b ? frameCSS(el.c, el.s) : ''}`);
    if (el.tw) n.setAttribute('data-tw', el.tw);
    if (el.b) n.setAttribute('data-b', '1');
    div.innerHTML = texHTML(el.txt);
    n.appendChild(div);
  }
  n._el = el;
  return n;
}
function measureText(n) {
  const div = n.firstChild;
  n.setAttribute('width', W * 4); n.setAttribute('height', H * 4);
  const w = Math.ceil(div.offsetWidth || 10) + 2, h = Math.ceil(div.offsetHeight || 10) + 1;
  n.setAttribute('width', w); n.setAttribute('height', h);
  n._dim = { w, h };
}

function render() {
  const live = new Set();
  for (const el of els) {
    live.add(el.id);
    const old = nodes.get(el.id);
    if (old && old._el === el) continue;
    const n = buildNode(el);
    const layer = el.t === 't' ? gTxt : gInk;
    if (old) old.replaceWith(n); else layer.appendChild(n);
    nodes.set(el.id, n);
    if (el.t === 't') { measureText(n); bboxCache.delete(el); }
  }
  for (const [id, n] of nodes) if (!live.has(id)) { n.remove(); nodes.delete(id); }
  // Reihenfolge prüfen
  for (const [layer, isT] of [[gInk, false], [gTxt, true]]) {
    const want = els.filter(e => (e.t === 't') === isT).map(e => nodes.get(e.id));
    const have = layer.children;
    let ok = have.length === want.length;
    for (let i = 0; ok && i < want.length; i++) if (have[i] !== want[i]) ok = false;
    if (!ok) for (const n of want) layer.appendChild(n);
  }
  if (editing) { const n = nodes.get(editing.id); if (n) n.style.visibility = 'hidden'; }
  drawUi();
}

// ---- Schreibgitter (nur Anzeige: wird weder gedruckt noch gespeichert)
const GRIDS = ['off', 'lines', 'squares'];
const GRID_LABEL = { off: 'Gitter: aus', lines: 'Gitter: Linien', squares: 'Gitter: Karos' };
let grid = 'off';
try { grid = GRIDS.includes(localStorage.getItem('wb2.grid')) ? localStorage.getItem('wb2.grid') : 'off'; } catch (e) {}
function drawGrid() {
  gBg.textContent = '';
  if (grid === 'off') return;
  const defs = mk('defs', null, gBg);
  const st = { stroke: '#b9c7dd', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', fill: 'none' };
  if (grid === 'lines') {
    const d = 40, pat = mk('pattern', { id: 'wbgrid', width: W, height: d, patternUnits: 'userSpaceOnUse' }, defs);
    mk('line', { x1: 0, x2: W, y1: d - .5, y2: d - .5, ...st }, pat);
  } else {
    const d = 25, pat = mk('pattern', { id: 'wbgrid', width: d, height: d, patternUnits: 'userSpaceOnUse' }, defs);
    mk('path', { d: `M${d} 0V${d}M0 ${d}H${d}`, ...st, stroke: '#cfd8e6' }, pat);
  }
  mk('rect', { x: 0, y: 0, width: W, height: H, fill: 'url(#wbgrid)' }, gBg);
}
// ---- v9.3: Zoom (nur Anzeige). Der Punkt unter (cx, cy) bzw. der Fenstermitte bleibt stehen.
function setZoom(z, cx, cy, anchor) {
  z = clamp(Math.round(z * 100) / 100, ZMIN, ZMAX);
  const r = cont.getBoundingClientRect();
  if (cx === undefined) { cx = r.left + cont.clientWidth / 2; cy = r.top + cont.clientHeight / 2; }
  const P = anchor || toLogical({ clientX: cx, clientY: cy });
  zoom = z;
  try { localStorage.setItem(ZOOM_KEY, String(z)); } catch (e) {}
  applySize();
  const s = scale(), sr = svg.getBoundingClientRect();
  cont.scrollLeft += sr.left + P.x * s - cx;
  cont.scrollTop += sr.top + P.y * s - cy;
  syncPanel();
}
const ZSTEPS = [.5, .6, .7, .8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2];
function zoomStep(dir) {
  const z = dir > 0 ? ZSTEPS.find(v => v > zoom + .001) : [...ZSTEPS].reverse().find(v => v < zoom - .001);
  if (z) setZoom(z);
  toast('Zoom ' + Math.round(zoom * 100) + ' %', 700);
}
function zoomFit() { setZoom(1); cont.scrollLeft = 0; toast('Zoom 100 % (Fensterbreite)', 900); }
function cycleGrid() {
  grid = GRIDS[(GRIDS.indexOf(grid) + 1) % GRIDS.length];
  try { localStorage.setItem('wb2.grid', grid); } catch (e) {}
  drawGrid(); syncPanel(); toast(GRID_LABEL[grid], 900);
}

// ---- Druckseiten: Format, echte Umbrüche, seitenweiser Druck
// Druckbarer Bereich A4 mit 10 mm Rand: 190 x 277 mm
let pageFmt = 'portrait';
try { if (localStorage.getItem('wb2.fmt') === 'landscape') pageFmt = 'landscape'; } catch (e) {}
const FMT_LABEL = { portrait: 'Format: Hoch', landscape: 'Format: Quer' };
function pageH() { return W * (pageFmt === 'landscape' ? 190 / 277 : 277 / 190) * 0.995; }
function setPageStyle() {
  let st = $('pageStyle');
  if (!st) { st = document.createElement('style'); st.id = 'pageStyle'; document.head.appendChild(st); }
  st.textContent = `@page{size:A4 ${pageFmt};margin:10mm}`;
}
function toggleFormat() {
  if (editing) commitEdit();
  const before = snapshot();
  pageFmt = pageFmt === 'portrait' ? 'landscape' : 'portrait';
  try { localStorage.setItem('wb2.fmt', pageFmt); } catch (e) {}
  setPageStyle(); breakCache = null; syncPanel();
  const r = els.length ? arrangeCompute() : null;
  commitChange(before);                                  // ein Undo-Schritt für Format + Anordnung
  if (r && r.moved) { applyArrange(r); toast(FMT_LABEL[pageFmt] + ' – für den Druck neu angeordnet (Z: rückgängig)', 2600); }
  else { drawUi(); toast(FMT_LABEL[pageFmt], 1200); }
}

// ---- Für Druck anordnen: Inhalt in waagerechte Blöcke zerlegen; Blöcke, die über einen
// Umbruch ragen, an den nächsten Seitenanfang schieben (alles darunter rückt mit).
// Blöcke bis 150 % Seitenhöhe werden auf Seitenhöhe verkleinert; feste Umbrüche wandern mit.
function arrangeCompute() {
  const ph = pageH();
  const list = els.map(e => ({ e, b: bbox(e) })).sort((a, c) => a.b.y - c.b.y);
  const clusters = [];
  for (const it of list) {
    const cur = clusters[clusters.length - 1];
    if (cur && it.b.y <= cur.y1 + 1) { cur.items.push(it.e); cur.y1 = Math.max(cur.y1, it.b.y + it.b.h); cur.x0 = Math.min(cur.x0, it.b.x); }
    else clusters.push({ items: [it.e], y0: it.b.y, y1: it.b.y + it.b.h, x0: it.b.x });
  }
  const events = [...clusters.map(c => ({ c, y: c.y0, k: 1 })), ...mb.map(m => ({ m, y: m, k: 0 }))].sort((a, c) => a.y - c.y || a.k - c.k);
  let pageStart = 0, offset = 0, lastBottom = 0, moved = false;
  const map = new Map(), newMb = [];
  for (const ev of events) {
    if (ev.k === 0) {
      const ny = Math.max(ev.m + offset, lastBottom + 2);
      while (ny > pageStart + ph) pageStart += ph;
      pageStart = ny; newMb.push(r1(ny));
      if (Math.abs(ny - ev.m) > .5) moved = true;
      continue;
    }
    const c = ev.c, h = c.y1 - c.y0;
    const s = (h > ph * 0.98 && h <= ph * 1.5) ? ph * 0.98 / h : 1, hh = h * s;
    let top = Math.max(c.y0 + offset, lastBottom);
    while (top >= pageStart + ph) pageStart += ph;
    if (top + hh > pageStart + ph && hh <= ph) {
      if (lastBottom <= pageStart + 1) top = pageStart + 2;   // Seite ist noch leer: an ihren Anfang hochziehen
      else { pageStart += ph; top = pageStart + 2; }          // sonst auf die nächste Seite
    }
    if (s !== 1 || Math.abs(top - c.y0) > .5) {
      moved = true;
      const f = (x, y) => [c.x0 + s * (x - c.x0), top + s * (y - c.y0)];
      for (const e of c.items) map.set(e.id, mapEl(e, f, s));
    }
    offset = top + hh - c.y1; lastBottom = top + hh;
  }
  const newH = Math.max(Math.ceil(H + Math.max(0, offset)), Math.ceil(lastBottom + 40));
  return { els: map.size ? replaceEls(map) : els, H: newH, mb: newMb, moved };
}
function applyArrange(r) {
  els = r.els; mb = r.mb; breakCache = null;
  if (r.H !== H) { H = r.H; applySize(); }
  pruneSel(); render();
}
function arrangeForPrint() {
  if (editing) commitEdit();
  if (!els.length) return toast('Nichts anzuordnen');
  const r = arrangeCompute();
  if (!r.moved) return toast('Schon druckfertig – kein Umbruch schneidet etwas', 1800);
  commitChange(snapshot()); applyArrange(r);
  toast('Für den Druck angeordnet (Z: rückgängig)', 2000);
}
// ---- feste Seitenumbrüche
let mb = [];
function toggleManualBreak(y) {
  const tol = 10 / scale(), hitI = mb.findIndex(m => Math.abs(m - y) < tol);
  commitChange(snapshot());
  mb = hitI >= 0 ? mb.filter((_, i) => i !== hitI) : [...mb, r1(y)].sort((a, c) => a - c);
  breakCache = null; drawUi();
  toast(hitI >= 0 ? 'Fester Umbruch entfernt' : 'Fester Umbruch gesetzt', 900);
}
// Umbrüche: ideal nach einer vollen Seite; liegt dort ein Element, rückt der Umbruch nach oben
// an den oberen Rand dieses Elements (höchstens bis zur halben Seite), sonst harter Schnitt.
let breakCache = null;
function pageBreaks() {
  const key = els.length + '|' + H + '|' + W + '|' + pageFmt;
  if (breakCache && breakCache.els === els && breakCache.mb === mb && breakCache.key === key) return breakCache.b;
  const ph = pageH(), boxes = els.map(bbox), b = [];
  const crosses = c => boxes.some(q => q.y + 1 < c && q.y + q.h - 1 > c);
  const forced = mb.filter(m => m > 1 && m < H - 1);
  b.forced = new Set();
  let y = 0;
  for (;;) {
    const f = forced.find(m => m > y + 1);
    if (f !== undefined && f <= y + ph) { b.push(f); b.forced.add(f); y = f; continue; }
    if (y + ph >= H - 1) break;
    const ideal = y + ph, lo = y + ph * 0.5;
    let cut = ideal;
    if (crosses(ideal)) {
      const cands = boxes.map(q => q.y - 3).filter(c => c > lo && c < ideal).sort((a, c) => c - a);
      const ok = cands.find(c => !crosses(c));
      if (ok !== undefined) cut = ok;
    }
    b.push(cut); y = cut;
  }
  breakCache = { els, mb, key, b };
  return b;
}
function buildPrint() {
  if (editing) commitEdit();
  const area = $('printArea'); area.textContent = '';
  const box = unionBox(els), end = box ? box.y + box.h + 2 : 1;
  const cuts = [0, ...pageBreaks().filter(c => c < end), Math.max(end, 1)];
  const ph = pageH();
  for (let i = 0; i < cuts.length - 1; i++) {
    const y0 = cuts[i], y1 = cuts[i + 1];
    const pg = document.createElement('div'); pg.className = 'pp';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', `0 ${y0} ${W} ${ph}`);           // immer volle Seitenhöhe -> gleicher Maßstab
    s.setAttribute('preserveAspectRatio', 'xMidYMin meet');
    const defs = mk('defs', null, s), cp = mk('clipPath', { id: 'pc' + i }, defs);
    mk('rect', { x: 0, y: y0, width: W, height: y1 - y0 }, cp);
    const g = mk('g', { 'clip-path': `url(#pc${i})` }, s);
    for (const layer of [gInk, gTxt]) for (const n of layer.children) {
      const q = n._el && bbox(n._el);
      if (q && q.y < y1 && q.y + q.h > y0) { const c = n.cloneNode(true); c.style.visibility = ''; g.appendChild(c); }
    }
    pg.appendChild(s); area.appendChild(pg);
  }
}
window.addEventListener('beforeprint', buildPrint);
window.addEventListener('afterprint', () => { $('printArea').textContent = ''; });

function applySize() {
  // v9.3: Anzeigebreite = Fensterbreite × Zoom; kleiner als 100 % mittig, größer waagerecht scrollbar
  svg.style.width = Math.max(50, Math.round(cont.clientWidth * zoom)) + 'px';
  svg.style.margin = zoom < 1 ? '0 auto' : '0';
  cont.style.overflowX = zoom > 1 ? 'auto' : 'hidden';
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.style.height = (H * scale()) + 'px';
  drawGrid();
  drawUi();
  if (editing) placeEditor();
}

// ---- Auswahl-Overlay
let uiRubber = null;
function handleSize() { return 9 / scale(); }
function selList() { return els.filter(e => sel.has(e.id)); }
function drawUi() {
  scheduleSync(); syncSelGroup();
  const frb = document.querySelector('[data-act=frame]'); if (frb) frb.classList.toggle('active', frameState());
  gUi.textContent = '';
  const pb = pageBreaks();
  pb.forEach((y, i) => {
    const fx = pb.forced.has(y);
    mk('line', { class: 'page-line' + (fx ? ' forced' : ''), x1: 0, x2: W, y1: y, y2: y }, gUi);
    const t = mk('text', { class: 'page-label' + (fx ? ' forced' : ''), x: W - 6, y: y + 14 / scale(), 'text-anchor': 'end', 'font-size': 11 / scale() }, gUi);
    t.textContent = 'Seite ' + (i + 2) + (fx ? ' · fester Umbruch' : '');
  });
  if (uiRubber) mk('rect', { class: 'sel-rubber', ...uiRubber }, gUi);
  const b = unionBox(selList());
  if (!b || mode !== 'select') return;
  const pad = 4 / scale();
  const B = { x: b.x - pad, y: b.y - pad, w: b.w + 2*pad, h: b.h + 2*pad };
  mk('rect', { class: 'sel-box', x: B.x, y: B.y, width: B.w, height: B.h }, gUi);
  const hs = handleSize();
  handlePts(B).forEach(([x, y], i) => {
    if (i % 2 === 0) mk('rect', { class: 'handle', x: x - hs/2, y: y - hs/2, width: hs, height: hs, 'data-h': i }, gUi);
    else mk('circle', { class: 'handle free', cx: x, cy: y, r: hs / 2, 'data-h': i }, gUi);
  });
}
function handlePts(B) {
  const { x, y, w, h } = B;
  return [[x, y], [x + w/2, y], [x + w, y], [x + w, y + h/2], [x + w, y + h], [x + w/2, y + h], [x, y + h], [x, y + h/2]];
}

// ===================================================================== Mehrere Boards (v10.6)
// Das sichtbare Board liegt wie bisher in den globalen Variablen (els, W, H, …). Beim Wechsel wandert
// der Stand nach `cur`, das neue Board kommt von dort zurück. Je Board: Inhalt, Verlauf, Datei, Scrollstelle.
const newBid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
let boards = [], cur = null, fileMod = 0;
let remoteList = null, remoteBid = null;              // nur 2. Fenster: Liste und Kennung vom Hauptfenster
let busy = 0;                                         // laufender Import: kein Wechsel, sonst landet er im falschen Board
const locked = fn => async (...a) => { busy++; try { return await fn(...a); } finally { busy--; } };
insertImageFile = locked(insertImageFile); optimizeImages = locked(optimizeImages);
importPdfPages = locked(importPdfPages); importHtmlText = locked(importHtmlText);
const isRemote = () => IS_MIRROR && !!peer;
const live = b => b === cur ? { els, W, H, mb, fmt: pageFmt, dirty, fileHandle, fileName, fileMod } : b;
const boardLabel = b => { const n = live(b).fileName; return n ? n.replace(/\.svg$/i, '') : 'Unbenannt' + (b.no > 1 ? ' ' + b.no : ''); };
const isPristine = () => !els.length && !fileName && !dirty && !undoStack.length && !redoStack.length;
const anyDirty = () => boards.filter(b => live(b).dirty).length;
function addBoard() {                                 // neuer Eintrag mit kleinster freier „Unbenannt“-Nummer
  const used = new Set(boards.filter(b => !live(b).fileName).map(b => b.no));
  let no = 1; while (used.has(no)) no++;
  const b = { id: newBid(), no, undo: [], redo: [], y: 0, x: 0 };
  boards.push(b); return b;
}
cur = addBoard();
function canSwitch() { if (busy) toast('Bitte erst das Einfügen abschließen', 2000); return !busy; }
function leaveBoard() {                               // Stand des sichtbaren Boards ablegen
  if (editing) commitEdit();
  if (dirty) backup(false);
  Object.assign(cur, live(cur), { undo: undoStack, redo: redoStack, y: cont.scrollTop / scale(), x: cont.scrollLeft / scale() });
}
function clearView() {
  closeDialogs(true); sel.clear(); breakCache = null; lastStrokeId = null; lastPointer = null;
  for (const id of [...previews.keys()]) dropPreview(id);
}
function enterBoard(b) {
  clearView();
  cur = b; ({ els, W, H, mb, fileHandle, fileName, fileMod } = b); undoStack = b.undo; redoStack = b.redo;
  if (b.fmt !== pageFmt) { pageFmt = b.fmt; setPageStyle(); try { localStorage.setItem('wb2.fmt', pageFmt); } catch (e) {} }
  applySize(); render(); drawUi(); syncPanel(); setDirty(b.dirty);
  cont.scrollTop = b.y * scale(); cont.scrollLeft = b.x * scale();
  syncBoard();
}
function enterBlank() {                               // leeres Board anlegen und zeigen
  clearView();
  cur = addBoard(); els = []; mb = []; undoStack = []; redoStack = []; fileHandle = null; fileName = null; fileMod = 0;
  freshSize(); cont.scrollTop = 0; cont.scrollLeft = 0; applySize(); render(); drawUi(); setDirty(false); resetPen();
  syncBoard();
}
function syncBoard() {                                // 2. Fenster wechselt mit
  if (!peer || IS_MIRROR) return;
  clearTimeout(syncTimer); sendState(true); sendView();
}
function switchTo(id) {
  if (isRemote()) { post({ type: 'cmd', c: 'switch', id }); return true; }
  const b = boards.find(x => x.id === id);
  if (!b) return false;
  if (b === cur) return true;
  if (!canSwitch()) return false;
  leaveBoard(); enterBoard(b); return true;
}
function roomForNew() {                               // vor dem Laden: leeres Board weiterverwenden, sonst neues anlegen
  if (editing) commitEdit();
  if (isPristine()) return true;
  if (!canSwitch()) return false;
  leaveBoard(); enterBlank(); return true;
}
function closeBoard(id, sure) {
  const ask = n => confirm(`„${n}“ hat ungespeicherte Änderungen.\n\nTrotzdem schließen?`);
  if (isRemote()) {
    const r = (remoteList || []).find(x => x.id === id);
    if (r && (!r.dirty || ask(r.label))) post({ type: 'cmd', c: 'close', id });
    return;
  }
  const b = boards.find(x => x.id === id);
  if (!b || !canSwitch()) return;
  if (b === cur && editing) commitEdit();
  const l = live(b), i = boards.indexOf(b);
  if (l.dirty && (l.els.length || l.fileName) && !sure && !ask(boardLabel(b))) return;
  if (b !== cur) { boards.splice(i, 1); renderBoards(); schedulePersist(); return; }
  if (dirty) backup(false);
  boards.splice(i, 1);
  if (boards.length) enterBoard(boards[Math.min(i, boards.length - 1)]); else enterBlank();
}
// ---- Liste „Geöffnete Boards“ (Tipp auf den Dateinamen)
let listSig = '';
const boardList = () => isRemote() ? remoteList || [] : boards.map(b => ({ id: b.id, label: boardLabel(b), name: live(b).fileName, dirty: !!live(b).dirty, active: b === cur }));
function renderBoards() {
  const list = boardList(), sig = JSON.stringify(list);
  if (sig === listSig) return;
  listSig = sig;
  if (!IS_MIRROR) post({ type: 'boards', list });
  $('curCount').textContent = list.length || 1;
  $('curFile').classList.toggle('many', list.length > 1);
  if ($('boardPop').classList.contains('open')) fillBoardPop();
}
function fillBoardPop() {
  const box = $('boardList'), mkEl = (tag, cls, txt) => { const n = document.createElement(tag); n.className = cls; if (txt) n.textContent = txt; return n; };
  box.replaceChildren(...boardList().map(b => {
    const row = mkEl('div', 'bp-row' + (b.active ? ' active' : '')), open = mkEl('button', 'bp-open'), x = mkEl('button', 'bp-x', '×');
    open.append(mkEl('span', 'bp-name', (b.dirty ? '• ' : '') + b.label), mkEl('small', '', b.dirty ? 'ungespeicherte Änderungen' : b.name ? 'gespeichert' : 'noch nicht gespeichert'));
    open.addEventListener('click', () => { closeBoardPop(); switchTo(b.id); });
    x.title = `„${b.label}“ schließen`; x.setAttribute('aria-label', x.title);
    x.addEventListener('click', () => closeBoard(b.id));
    row.append(open, x); return row;
  }));
}
function closeBoardPop() {                            // true, wenn die Liste offen war
  const p = $('boardPop'), was = p.classList.contains('open');
  p.classList.remove('open'); $('curFile').setAttribute('aria-expanded', 'false'); return was;
}
function toggleBoardPop() {
  if (closeBoardPop()) return;
  if (editing) commitEdit();
  fillBoardPop();
  const p = $('boardPop'), r = $('curFile').getBoundingClientRect(); p.classList.add('open');
  $('curFile').setAttribute('aria-expanded', 'true');
  p.style.left = Math.max(6, Math.min(r.left, innerWidth - p.offsetWidth - 6)) + 'px';
  const up = barH, edge = up ? innerHeight - $('panel').getBoundingClientRect().top + 6 : r.bottom + 4;
  p.style.top = up ? 'auto' : edge + 'px'; p.style.bottom = up ? edge + 'px' : 'auto';
  p.style.maxHeight = (innerHeight - edge - 8) + 'px';
}
$('curFile').addEventListener('pointerdown', e => e.preventDefault());
$('curFile').addEventListener('click', toggleBoardPop);
$('bpNew').addEventListener('click', () => { closeBoardPop(); newBoard(); });
$('bpOpen').addEventListener('click', () => { closeBoardPop(); openFile(); });
window.addEventListener('resize', closeBoardPop);

// ===================================================================== Änderungen / Undo
function snapshot() { return { els, H, mb, fmt: pageFmt }; }
function commitChange(before) {
  undoStack.push(before); if (undoStack.length > 300) undoStack.shift();
  redoStack = []; setDirty(true);
}
function change(newEls, newH) {
  commitChange(snapshot());
  els = newEls; if (newH !== undefined && newH !== H) { H = newH; applySize(); }
  pruneSel(); render();
}
function restore(s) {
  els = s.els; mb = s.mb || []; breakCache = null;
  if (s.fmt && s.fmt !== pageFmt) { pageFmt = s.fmt; setPageStyle(); syncPanel(); try { localStorage.setItem('wb2.fmt', pageFmt); } catch (e) {} }
  if (s.H !== H) { H = s.H; applySize(); } else drawUi();
  pruneSel(); render(); setDirty(true);
}
function undo() { if (editing) commitEdit(); if (!undoStack.length) return toast('Nichts rückgängig zu machen'); redoStack.push(snapshot()); restore(undoStack.pop()); }
function redo() { if (!redoStack.length) return toast('Nichts zu wiederholen'); undoStack.push(snapshot()); restore(redoStack.pop()); }
function pruneSel() { const ids = new Set(els.map(e => e.id)); for (const id of [...sel]) if (!ids.has(id)) sel.delete(id); }
function setDirty(v) {                               // v10.3: Name auch sichtbar im Panel-Kopf (Tablet, Vollbild)
  dirty = v;
  const lab = isRemote() ? ((remoteList || []).find(b => b.active) || {}).label || 'Unbenannt' : boardLabel(cur);
  const n = fileName ? fileName.replace(/\.svg$/i, '') : '';
  document.title = (v ? '• ' : '') + (n ? n + ' – ' : '') + 'TERBiBOARD' + (IS_MIRROR ? ' (2. Fenster)' : '');
  const el = $('curFile'); if (!el) return;
  $('curName').textContent = (v ? '• ' : '') + (n || lab);
  el.title = (fileName || 'Noch nicht gespeichert') + (v ? ' – ungespeicherte Änderungen' : fileName ? ' – gespeichert' : '') + ' · Tippen: geöffnete Boards';
  el.classList.toggle('dirty', !!v);
  renderBoards(); schedulePersist();
}
function replaceEls(map) { return els.map(e => map.has(e.id) ? map.get(e.id) : e); }

// Ziel für H/K/F/R/L: Auswahl, sonst letzter Strich
function targets(strokesOnly) {
  let list = selList();
  if (!list.length) {
    const last = els.find(e => e.id === lastStrokeId) || [...els].reverse().find(e => e.t === 's');
    list = last ? [last] : [];
  }
  return strokesOnly ? list.filter(e => e.t === 's') : list;
}
function applyStrokeOp(fn, name) {
  const list = targets(true);
  if (!list.length) return toast('Kein Strich vorhanden');
  const m = new Map(list.map(e => [e.id, fn(e)]));
  change(replaceEls(m));
}
function rotate(cw) {
  const list = targets(false);
  if (!list.length) return;
  const b = unionBox(list), cx = b.x + b.w/2, cy = b.y + b.h/2;
  change(replaceEls(new Map(list.map(e => [e.id, rotateEl(e, cx, cy, cw)]))));
}
function setColor(c) {
  color = c; syncPanel();
  if (editing) { editing.c = c; ta.style.color = c; placeEditor(); sendEditPreview(); return; }
  const list = selList().filter(e => e.t !== 'i' && e.t !== 'h');
  if (list.length && mode === 'select') change(replaceEls(new Map(list.map(e => [e.id, { ...e, c }]))));
}
// v9.1: Rahmen für Textfelder. Wirkt auf das gerade bearbeitete Textfeld, sonst auf die
// ausgewählten Textfelder, sonst als Voreinstellung für neue Textfelder (wird gemerkt).
function setFrameDefault(on) {
  textFrame = on;
  try { localStorage.setItem('wb2.frame', on ? '1' : ''); } catch (e) {}
}
function frameState() {
  if (editing) return !!editing.b;
  const list = mode === 'select' ? selList().filter(e => e.t === 't') : [];
  return list.length ? list.every(e => e.b) : textFrame;
}
function toggleFrame() {
  if (editing) {
    editing.b = editing.b ? 0 : 1;
    if (editing.isNew) setFrameDefault(!!editing.b);   // neues Feld: gilt auch für die folgenden
    placeEditor(); syncPanel(); toast(editing.b ? 'Textrahmen an' : 'Textrahmen aus', 900); return;
  }
  const list = mode === 'select' ? selList().filter(e => e.t === 't') : [];
  if (list.length) {
    const on = list.some(e => !e.b);
    change(replaceEls(new Map(list.map(e => { const o = { ...e }; if (on) o.b = 1; else delete o.b; return [e.id, o]; }))));
    syncPanel(); toast(`Rahmen ${on ? 'an' : 'aus'} (${list.length} Textfeld${list.length > 1 ? 'er' : ''})`, 1100); return;
  }
  setFrameDefault(!textFrame); syncPanel();
  toast(textFrame ? 'Neue Textfelder mit Rahmen' : 'Neue Textfelder ohne Rahmen', 1300);
}
function bigger(f, which) { // which: 'stroke' | 'text' | undefined(auto)
  const list = selList().filter(e => e.t !== 'i' && e.t !== 'h');
  if (list.length && mode === 'select' && !which) {
    change(replaceEls(new Map(list.map(e => [e.id, e.t === 's' ? { ...e, w: r2(clamp(e.w * f, .3, 80)) } : { ...e, s: r1(clamp(e.s * f, 4, 400)) }]))));
    return;
  }
  if (which === 'text' || (!which && mode === 'text')) {
    fontSize = Math.round(clamp(fontSize * f, 8, 200));
    if (editing) { editing.s = fontSize; placeEditor(); }
  } else { strokeW = r1(clamp(strokeW * f, .5, 40)); hlMode = false; }
  syncPanel(); toast(`Strich ${strokeW} · Schrift ${fontSize}`, 900);
}
function deleteSel() {
  if (sel.size) { const ids = new Set(sel); sel.clear(); change(els.filter(e => !ids.has(e.id))); }
  else if (els.length) change(els.slice(0, -1));
}
function selectAll() { setMode('select'); sel = new Set(els.map(e => e.id)); drawUi(); }

// ---- Zwischenablage (intern)
function copySel(cut) {
  const list = selList();
  if (!list.length) return toast('Nichts ausgewählt');
  clip = list; pasteCount = 0;
  if (cut) { const ids = new Set(sel); sel.clear(); change(els.filter(e => !ids.has(e.id))); }
  toast(cut ? 'Ausgeschnitten' : 'Kopiert', 900);
}
function pasteInternal() {
  if (!clip || !clip.length) return toast('Zwischenablage leer');
  pasteCount++;
  const b = unionBox(clip), v = viewRect();
  // in den sichtbaren Bereich holen, wenn das Original nicht sichtbar ist
  let dx = 20 * pasteCount, dy = 20 * pasteCount;
  if (b.y + dy < v.y || b.y + dy > v.y + v.h - 20) dy = v.y + 40 * pasteCount - b.y;
  const add = clip.map(e => ({ ...mapEl(e, (x, y) => [x + dx, y + dy], 1), id: nid() }));
  insertAndSelect(add);
}
function insertAndSelect(add) {
  const bottom = Math.max(...add.map(e => { const b = bbox(e); return b.y + b.h; }));
  change([...els, ...add], bottom + 40 > H ? Math.ceil(bottom + 80) : undefined);
  setMode('select'); sel = new Set(add.map(e => e.id)); render();
}

// ===================================================================== Textfelder bearbeiten
let editing = null;            // {id, x, y, s, c, isNew, orig}
const ta = document.createElement('textarea');
ta.className = 'wbedit'; ta.spellcheck = false; ta.setAttribute('wrap', 'off');

function startEdit(el, x, y, tw) {
  if (editing) commitEdit();
  sel.clear();
  editing = el ? { id: el.id, x: el.x, y: el.y, s: el.s, c: el.c, tw: el.tw || 0, b: el.b ? 1 : 0, isNew: false, orig: el }
               : { id: nid(), x: r1(x), y: r1(y), s: fontSize, c: color, tw: tw ? r1(tw) : 0, b: textFrame ? 1 : 0, isNew: true, orig: null };
  ta.setAttribute('wrap', editing.tw ? 'soft' : 'off');
  ta.style.whiteSpace = editing.tw ? 'pre-wrap' : 'pre';
  ta.style.overflowWrap = editing.tw ? 'break-word' : 'normal';
  ta.value = el ? el.txt : '';
  const n = nodes.get(editing.id); if (n) n.style.visibility = 'hidden';
  cont.appendChild(ta);
  placeEditor();
  ta.focus({ preventScroll: true });
  drawUi(); syncPanel();
}
function placeEditor() {
  if (!editing) return;
  const s = scale(), fr = !!editing.b, d = frameDims(editing.s), t = tint(editing.c, FRAME_ALPHA);
  // mit Rahmen: Rahmen und Innenabstand wie im fertigen Textfeld, damit nichts springt
  Object.assign(ta.style, { left: boardLeft() + editing.x * s - (fr ? 0 : 3) + 'px', top: editing.y * s - (fr ? 0 : 1) + 'px', fontSize: editing.s + 'px',
    color: editing.c, transform: `scale(${s})`,
    border: fr ? `${d.bw}px solid ${editing.c}` : '', background: fr ? `linear-gradient(${t},${t}) #fff` : '',
    padding: fr ? `${d.py}px ${d.px}px` : '', borderRadius: fr ? d.rad + 'px' : '', boxSizing: fr ? 'border-box' : '' });
  autosize();
}
function autosize() {
  ta.style.height = '0px';
  const fb = editing.b ? frameDims(editing.s).bw * 2 : 0;          // Rahmen (border-box)
  if (editing.tw) ta.style.width = (editing.tw + (editing.b ? 0 : 4)) + 'px';      // feste Breite, Text bricht um
  else { ta.style.width = '0px'; ta.style.width = (ta.scrollWidth + (editing.b ? fb + 2 : editing.s)) + 'px'; }
  ta.style.height = (ta.scrollHeight + 2 + fb) + 'px';
  sendEditPreview();
}
// ---- Live-Text fürs zweite Fenster: beim Tippen wird nur eine kleine Vorschau-Nachricht geschickt
let previewTimer = 0, previewLast = 0;
function sendEditPreview() {
  if (!peer || !editing || previewTimer) return;
  const wait = Math.max(0, 100 - (performance.now() - previewLast));   // höchstens ~10 Nachrichten/s
  previewTimer = setTimeout(() => {
    previewTimer = 0; previewLast = performance.now();
    if (!editing) return;
    const e = editing;
    post({ type: 'editPreview', id: e.id, x: e.x, y: e.y, s: e.s, c: e.c, tw: e.tw || 0, b: e.b ? 1 : 0, txt: ta.value });
  }, wait);
}
const previews = new Map();               // Empfänger: id -> {node, done, timer}
function showPreview(m) {
  let p = previews.get(m.id);
  if (m.done) {                            // fertig: Vorschau weg, sobald das echte Element da ist (spätestens nach 1,5 s)
    if (p) { p.done = true; clearTimeout(p.timer); p.timer = setTimeout(() => dropPreview(m.id), 1500); }
    return;
  }
  const el = { id: m.id, t: 't', x: m.x, y: m.y, s: m.s, c: m.c, txt: m.txt || ' ' };
  if (m.tw) el.tw = m.tw;
  if (m.b) el.b = 1;
  const n = buildNode(el); n.classList.add('preview'); n._el = null;
  if (p) p.node.replaceWith(n); else { gTxt.appendChild(n); p = {}; previews.set(m.id, p); }
  p.node = n; p.done = false; clearTimeout(p.timer);
  p.timer = setTimeout(() => dropPreview(m.id), 30000);   // Sicherheitsnetz, falls das andere Fenster weg ist
  measureText(n);
  const orig = nodes.get(m.id); if (orig) orig.style.visibility = 'hidden';
}
function dropPreview(id) {
  const p = previews.get(id); if (!p) return;
  clearTimeout(p.timer); p.node.remove(); previews.delete(id);
  const orig = nodes.get(id); if (orig && !(editing && editing.id === id)) orig.style.visibility = '';
}
function commitEdit() {
  if (!editing) return;
  const ed = editing; editing = null;
  clearTimeout(previewTimer); previewTimer = 0;
  post({ type: 'editPreview', id: ed.id, done: true });
  const txt = ta.value.replace(/\s+$/, '');
  ta.remove();
  const n = nodes.get(ed.id); if (n) n.style.visibility = '';
  if (ed.isNew) {
    if (txt) { const t = { id: ed.id, t: 't', x: ed.x, y: ed.y, s: ed.s, c: ed.c, txt }; if (ed.tw) t.tw = ed.tw; if (ed.b) t.b = 1; change([...els, t]); }
  } else if (!txt) change(els.filter(e => e.id !== ed.id));
  else if (txt !== ed.orig.txt || ed.c !== ed.orig.c || ed.s !== ed.orig.s || !ed.b !== !ed.orig.b) {
    const o = { ...ed.orig, txt, c: ed.c, s: ed.s }; if (ed.b) o.b = 1; else delete o.b;
    change(replaceEls(new Map([[ed.id, o]])));
  }
  else render();
  const b = els.find(e => e.id === ed.id);
  if (b) { const bb = bbox(b); if (bb.y + bb.h + 40 > H) { H = Math.ceil(bb.y + bb.h + 120); applySize(); } }
  if (backupDue) { backupDue = false; setTimeout(() => { if (editing) backupDue = true; else backup(false); }, 0); }   // v9.9: verschobenes Auto-Backup nachholen
}
ta.addEventListener('input', autosize);
ta.addEventListener('keydown', e => {
  if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); commitEdit(); }
  e.stopPropagation();
});
ta.addEventListener('blur', () => setTimeout(() => { if (editing && document.activeElement !== ta) commitEdit(); }, 0));
ta.addEventListener('pointerdown', e => e.stopPropagation());

function textAt() { // Einfügeposition für Text/Bilder: letzte Zeigerposition, sonst oben links im Sichtbereich
  const v = viewRect();
  const p = (lastPointer && lastPointer.y > v.y && lastPointer.y < v.y + v.h - 20 && lastPointer.x > v.x && lastPointer.x < v.x + v.w) ? { ...lastPointer } : { x: v.x + 40, y: v.y + 40 };
  // nicht auf vorhandene Texte/Bilder legen: unterhalb ausweichen
  for (let k = 0; k < 50; k++) {
    const o = els.find(e => e.t !== 's' && (() => { const b = bbox(e); return p.x >= b.x - 10 && p.x <= b.x + b.w && p.y >= b.y - 10 && p.y <= b.y + b.h; })());
    if (!o) break;
    const b = bbox(o); p.y = b.y + b.h + 12;
  }
  return p;
}
function insertText(txt, at) {
  txt = txt.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/\s+$/, '');
  if (!txt) return;
  const p = at || textAt();
  const t = { id: nid(), t: 't', x: r1(p.x), y: r1(p.y), s: fontSize, c: color, txt }; if (textFrame) t.b = 1;
  insertAndSelect([t]);
}

// ===================================================================== Bilder
function readAsDataURL(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
}
// v9.0: Rasterbilder werden beim Einfügen auf Wunsch verkleinert und passend kodiert
// (Bilder mit Transparenz -> PNG, sonst die kleinere Fassung aus JPEG und PNG). Nie größer als das Original.
const IMG_TIERS = [['orig', 'Original', 0], ['large', 'Groß', 1920], ['medium', 'Mittel', 1280], ['small', 'Klein', 800]];
const IMGQ_LABEL = { ask: 'Bildgröße: fragen', orig: 'Bildgröße: Original', large: 'Bildgröße: groß', medium: 'Bildgröße: mittel', small: 'Bildgröße: klein' };
const IMGQ_CYCLE = ['ask', 'medium', 'large', 'small', 'orig'];
const IMG_JPEG_Q = .82;
const isRasterHref = h => /^data:image\/(png|jpe?g|webp|bmp)/i.test(h);
const fmtSize = n => n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const nextFrame = () => new Promise(r => setTimeout(r, 0));
const imgDims = b => [b.naturalWidth || b.width, b.naturalHeight || b.height];
let imgPref = 'ask', imgLast = 'medium', imgDlgDone = null;
try { const v = localStorage.getItem('wb2.imgq'); if (IMGQ_LABEL[v]) imgPref = v; } catch (e) {}
function setImgPref(k) { imgPref = k; try { localStorage.setItem('wb2.imgq', k); } catch (e) {} syncPanel(); }
function cycleImgPref() {
  setImgPref(IMGQ_CYCLE[(IMGQ_CYCLE.indexOf(imgPref) + 1) % IMGQ_CYCLE.length]);
  toast(IMGQ_LABEL[imgPref] + (imgPref === 'ask' ? ' (Abfrage beim Einfügen)' : ' – gilt für alle neu eingefügten Bilder'), 2000);
}
async function decodeImage(src) {               // src: Blob/File oder data-URL
  const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src;
  if (window.createImageBitmap) { try { return await createImageBitmap(blob); } catch (e) { /* Ersatzweg */ } }
  const url = URL.createObjectURL(blob), img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return img;
}
function recodeImage(bmp, maxPx) {              // -> { href, w, h }
  const [w0, h0] = imgDims(bmp), f = maxPx ? Math.min(1, maxPx / Math.max(w0, h0)) : 1;
  const w = Math.max(1, Math.round(w0 * f)), h = Math.max(1, Math.round(h0 * f));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  const png = cv.toDataURL('image/png'), d = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return { href: png, w, h };   // Transparenz -> PNG
  const jpg = cv.toDataURL('image/jpeg', IMG_JPEG_Q);
  return { href: jpg.length < png.length ? jpg : png, w, h };
}
async function imageTier(bmp, orig, key) {
  const t = IMG_TIERS.find(x => x[0] === key) || IMG_TIERS[2];
  if (!t[2]) return { href: orig };
  await nextFrame();
  try { const r = recodeImage(bmp, t[2]); return r.href.length < orig.length ? r : { href: orig }; }
  catch (err) { return { href: orig }; }
}
function askImageSize(bmp, orig) {             // Dialog „Bild einfügen – Größe“; liefert {href} oder null (abgebrochen)
  if (imgDlgDone) imgDlgDone(null);
  return new Promise(resolve => {
    const [w0, h0] = imgDims(bmp), big = Math.max(w0, h0), tiers = [], seen = new Set();
    for (const [k, lab, max] of IMG_TIERS) {   // Stufen oberhalb der Originalgröße zu einer zusammenfassen
      const px = max ? Math.min(max, big) : big;
      if (max) { if (seen.has(px)) continue; seen.add(px); }
      tiers.push([k, lab, px]);
    }
    let pick = tiers.some(t => t[0] === imgLast) ? imgLast : tiers[Math.min(1, tiers.length - 1)][0], finished = false;
    const box = $('imgOpts'), res = {}; let chain = Promise.resolve();
    box.textContent = '';
    const mark = () => box.querySelectorAll('.imgopt').forEach(b => b.classList.toggle('on', b.dataset.k === pick));
    const finish = r => { if (finished) return; finished = true; imgDlgDone = null; $('dlgImg').classList.remove('open'); resolve(r); };
    const go = async () => {
      if (finished) return;
      const k = pick; imgLast = k;
      if ($('imgRemember').checked) setImgPref(k);
      $('imgGo').disabled = true; $('imgGo').textContent = 'Berechne …';
      const r = await res[k];
      $('imgGo').disabled = false; $('imgGo').textContent = 'Einfügen';
      finish(r);
    };
    for (const [k, lab, px] of tiers) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'imgopt'; b.dataset.k = k;
      const ph = Math.max(1, Math.round(px * Math.min(w0, h0) / big));
      const dim = w0 >= h0 ? `${px} × ${ph} px` : `${ph} × ${px} px`;
      b.innerHTML = `<b>${lab}</b><span>${dim}${k !== 'orig' && px === big ? ' · nur Format' : ''}</span><span class="sz">${k === 'orig' ? fmtSize(orig.length) : '…'}</span>`;
      b.addEventListener('click', () => { pick = k; mark(); });
      b.addEventListener('dblclick', () => { pick = k; mark(); go(); });
      box.appendChild(b);
      res[k] = chain = chain.then(() => finished && k !== pick ? { href: orig } : imageTier(bmp, orig, k)).then(r => {
        if (k !== 'orig') b.querySelector('.sz').textContent = r.href === orig ? fmtSize(orig.length) + ' (= Original)'
          : `${fmtSize(r.href.length)} (−${Math.round(100 - r.href.length / orig.length * 100)} %)`;
        return r;
      });
    }
    mark();
    $('imgInfo').textContent = `Originalbild: ${w0} × ${h0} px · ${fmtSize(orig.length)} in der Datei`;
    $('imgRemember').checked = false;
    $('imgGo').onclick = go; $('imgCancel').onclick = () => finish(null);
    imgDlgDone = finish;
    openDialog('dlgImg'); setTimeout(() => $('imgGo').focus(), 0);
  });
}
new MutationObserver(() => { if (imgDlgDone && !$('dlgImg').classList.contains('open')) imgDlgDone(null); })
  .observe($('dlgImg'), { attributes: true, attributeFilter: ['class'] });

async function insertImageFile(file) {
  const orig = await readAsDataURL(file);
  let href = orig, dims;
  if (isRasterHref(orig)) {
    const bmp = await decodeImage(file);
    dims = imgDims(bmp);
    let r;
    if (Math.max(...dims) <= 800 && orig.length < 200 * 1024) {     // kleines Bild: nicht fragen, nur Format prüfen
      await nextFrame();
      try { const c = recodeImage(bmp, 0); r = c.href.length < orig.length * .9 ? c : { href: orig }; } catch (err) { r = { href: orig }; }
    } else if (imgPref !== 'ask') {
      toast('Bild wird verkleinert …', 20000);
      r = await imageTier(bmp, orig, imgPref);
      toast(r.href === orig ? 'Bild eingefügt' : `Bild verkleinert: ${fmtSize(orig.length)} → ${fmtSize(r.href.length)}`, 2200);
    } else r = await askImageSize(bmp, orig);
    if (!r) return;                                                  // Dialog abgebrochen
    href = r.href;
  } else {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = href; });
    dims = [img.naturalWidth, img.naturalHeight];
  }
  const v = viewRect();
  let w = dims[0] || 300, h = dims[1] || 200;                        // Anzeigegröße wie beim Original
  const f = Math.min(1, (W * .6) / w, (v.h * .7) / h); w *= f; h *= f;
  const p = textAt();
  insertAndSelect([{ id: nid(), t: 'i', x: r1(clamp(p.x, 0, W - w)), y: r1(p.y), w: r1(w), h: r1(h), href }]);
}

// v9.4: SVG-Code (z. B. aus einem KI-Chat) als unveränderliches Bild einfügen – „Einfügen → SVG-Code“ (Shift+P) oder Strg+V
const SVG_NS = 'http://www.w3.org/2000/svg';
function svgCodeFrom(txt, strict) {            // SVG aus Text holen (auch mit ```svg-Zeilen); strict: Text besteht nur aus dem SVG
  const t = String(txt || '').trim().replace(/^```[\w-]*[ \t]*\r?\n?/, '').replace(/\r?\n?```\s*$/, '').trim();
  if (strict && !/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(t)) return null;
  const a = t.search(/<svg[\s>]/i), b = t.toLowerCase().lastIndexOf('</svg');
  if (a < 0 || b < a) return null;
  const e = t.indexOf('>', b);
  if (e < 0 || (strict && t.slice(e + 1).trim())) return null;
  return t.slice(a, e + 1);
}
function svgCodeToFile(code) {                 // -> File (image/svg+xml) mit festen Maßen; wirft bei ungültigem Code
  if (!/^<svg\b[^>]*\sxmlns\s*=/i.test(code)) code = code.replace(/^<svg\b/i, `<svg xmlns="${SVG_NS}"`);
  if (/\bxlink:/.test(code) && !/^<svg\b[^>]*\sxmlns:xlink\s*=/i.test(code)) code = code.replace(/^<svg\b/i, '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
  const doc = new DOMParser().parseFromString(code, 'image/svg+xml'), s = doc.documentElement;
  if (doc.getElementsByTagName('parsererror').length || s.localName !== 'svg' || s.namespaceURI !== SVG_NS) throw new Error('kein gültiges SVG');
  s.querySelectorAll('script').forEach(n => n.remove());
  for (const n of [s, ...s.querySelectorAll('*')]) for (const at of [...n.attributes]) if (/^on/i.test(at.name)) n.removeAttribute(at.name);
  const num = v => { const m = /^\s*(\d*\.?\d+)\s*(px)?\s*$/i.exec(v || ''); return m ? +m[1] : 0; };
  const vb = (s.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const hasVb = vb.length === 4 && vb.every(isFinite) && vb[2] > 0 && vb[3] > 0;
  let w = num(s.getAttribute('width')), h = num(s.getAttribute('height'));
  if (!w && !h) [w, h] = hasVb ? [vb[2], vb[3]] : [300, 150];   // nur viewBox: deren Maße
  else if (!h) h = hasVb ? w * vb[3] / vb[2] : w / 2;          // nur Breite: Höhe aus dem Seitenverhältnis
  else if (!w) w = hasVb ? h * vb[2] / vb[3] : h * 2;
  if (!hasVb) s.setAttribute('viewBox', `0 0 ${w} ${h}`);       // sonst ließe sich das Bild nicht skalieren
  s.setAttribute('width', r1(w)); s.setAttribute('height', r1(h));
  // beim freien Skalieren wie ein Rasterbild verzerren – außer das SVG legt selbst etwas anderes fest
  if (!s.hasAttribute('preserveAspectRatio') && (!hasVb || Math.abs(w / h - vb[2] / vb[3]) < .01 * w / h)) s.setAttribute('preserveAspectRatio', 'none');
  return new File([new XMLSerializer().serializeToString(s)], 'code.svg', { type: 'image/svg+xml' });
}
async function insertSvgCode(code) {          // true = eingefügt
  let file;
  try { file = svgCodeToFile(code); } catch (err) { toast('Kein gültiger SVG-Code – bitte den ganzen Code von „<svg“ bis „</svg>“ kopieren', 3500); return false; }
  try { await insertImageFile(file); } catch (err) { toast('Der SVG-Code lässt sich nicht als Bild darstellen', 3000); return false; }
  toast('SVG-Code als Bild eingefügt'); return true;
}
function openSvgIn() {
  $('svgInErr').textContent = '';
  openDialog('dlgSvgIn'); setTimeout(() => { $('svgCodeIn').focus(); $('svgCodeIn').select(); }, 0);
}
async function svgInGo() {
  const code = svgCodeFrom($('svgCodeIn').value, false);
  if (!code) { $('svgInErr').textContent = 'Kein SVG-Code gefunden – der Code muss mit „<svg“ beginnen und mit „</svg>“ enden.'; return; }
  try { svgCodeToFile(code); } catch (err) { $('svgInErr').textContent = 'Der SVG-Code ist fehlerhaft (z. B. unvollständig kopiert) und lässt sich nicht lesen.'; return; }
  $('dlgSvgIn').classList.remove('open');
  if (await insertSvgCode(code)) $('svgCodeIn').value = '';
}
$('svgInGo').addEventListener('click', svgInGo);
$('svgInCancel').addEventListener('click', () => $('dlgSvgIn').classList.remove('open'));
$('svgCodeIn').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); svgInGo(); } });
// v9.0: alle Bilder auf ihre angezeigte Größe herunterrechnen (×2 für scharfen Druck/Beamer); rückgängig machbar
async function optimizeImages() {
  if (editing) commitEdit();
  const list = els.filter(e => e.t === 'i' && isRasterHref(e.href));
  if (!list.length) return toast('Keine Bilder im TERBiBOARD');
  const groups = new Map();                     // gleiches Bild nur einmal rechnen (größte Anzeige zählt)
  for (const e of list) groups.set(e.href, Math.max(groups.get(e.href) || 0, Math.max(400, Math.ceil(Math.max(e.w, e.h) * 2))));
  const repl = new Map(); let before = 0, after = 0, k = 0;
  for (const [href, target] of groups) {
    toast(`Prüfe Bild ${++k} von ${groups.size} …`, 60000);
    before += href.length; let out = href;
    try {
      const bmp = await decodeImage(href), big = Math.max(...imgDims(bmp));
      if (big > target * 1.1 || /^data:image\/png/i.test(href)) {
        await nextFrame();
        const r = recodeImage(bmp, Math.min(target, big));
        if (r.href.length < href.length * .85) out = r.href;
      }
    } catch (err) { /* Bild unverändert lassen */ }
    after += out.length; if (out !== href) repl.set(href, out);
  }
  if (!repl.size) return toast('Die Bilder sind bereits passend verkleinert', 2500);
  toast('', 1);
  if (!confirm(`${repl.size} von ${groups.size} Bild(ern) verkleinern?\n\nBilder insgesamt: ${fmtSize(before)} → ${fmtSize(after)}\n\n`
    + 'Die Bilder werden auf ihre angezeigte Größe heruntergerechnet (doppelte Auflösung für scharfen Druck). '
    + 'Mit Z lässt sich das rückgängig machen, solange das Board offen ist.')) return;
  change(els.map(e => e.t === 'i' && repl.has(e.href) ? { ...e, href: repl.get(e.href) } : e));
  toast(`Bilder verkleinert: ${fmtSize(before)} → ${fmtSize(after)}`, 2500);
}

// ===================================================================== Zeiger
let drag = null;               // laufende Aktion
let penActive = false;

svg.addEventListener('pointerdown', e => {
  if (e.button === 2) return;
  const P = toLogical(e); lastPointer = P;
  if (e.pointerType === 'touch' && (penActive || drag)) return;            // Handballen ignorieren
  if (e.pointerType === 'pen') penActive = true;
  if (editing) { commitEdit(); if (mode !== 'text') return; }
  closeDialogs(true);
  if (e.pointerType === 'touch' && !fingerDraw && mode !== 'text') {   // im Text-Werkzeug zieht auch der Finger ein Textfeld auf
    drag = { kind: 'scroll', id: e.pointerId, x0: e.clientX, y0: e.clientY, s0: cont.scrollTop, l0: cont.scrollLeft };
    svg.setPointerCapture(e.pointerId); return;
  }
  e.preventDefault();
  svg.setPointerCapture(e.pointerId);
  const tol = 6 / scale();
  const eraser = (e.buttons & 32) || e.button === 5;
  // Linienradierer (D, Stift-Radiertaste): nur Striche · Objektradierer (Shift+D): nur Texte/Bilder/PDF-Seiten
  if (eraser || mode === 'erase' || mode === 'erase2') {
    const only = (mode === 'erase2' && !eraser) ? (el => el.t !== 's') : (el => el.t === 's');
    drag = { kind: 'erase', id: e.pointerId, before: snapshot(), changed: false, only }; eraseAt(P, tol); return;
  }

  if (mode === 'draw') {
    if (sel.size) { sel.clear(); drawUi(); }
    const p = hlMode ? .5 : pressureOf(e);
    const node = mk('path', { fill: color }, gInk);
    if (hlMode) hlStyle(node);
    // Live-Zeichnen: fertige Abschnitte werden „eingefroren“, nur das Ende wird pro Bildschirmbild neu berechnet
    drag = { kind: 'draw', id: e.pointerId, pts: [[r1(P.x), r1(P.y), p]], node, c: color, w: strokeW, hl: hlMode, frozen: [], start: 0, pred: [], raf: 0 };
    node.setAttribute('d', outline(drag.pts, strokeW));
    return;
  }
  if (mode === 'pbreak') { toggleManualBreak(P.y); drag = null; return; }
  if (mode === 'text') {
    const t = topHit(P.x, P.y, tol);
    if (t && t.t === 't') { startEdit(t); return; }
    // Klick = Textfeld mit freier Breite; Ziehen = Textfeld mit fester Breite (Umbruch)
    drag = { kind: 'textbox', id: e.pointerId, P0: P };
    return;
  }
  // Auswahl
  const hEl = e.target.closest && e.target.closest('.handle');
  const b = unionBox(selList());
  if (hEl && b) {
    const pad = 4 / scale(), B = { x: b.x - pad, y: b.y - pad, w: b.w + 2*pad, h: b.h + 2*pad };
    const i = +hEl.getAttribute('data-h'), hp = handlePts(B);
    const only = selList();
    if (only.length === 1 && only[0].t === 't' && (i === 3 || i === 7)) {   // Seitengriff am Textfeld: Breite ändern
      drag = { kind: 'twidth', id: e.pointerId, i, el0: only[0], w0: bbox(only[0]).w, before: snapshot() };
      return;
    }
    drag = { kind: 'scale', id: e.pointerId, i, A: hp[(i + 4) % 8], C: hp[i], orig: selList(), before: snapshot() };
    return;
  }
  const t = topHit(P.x, P.y, tol);
  if (t && e.shiftKey) { sel.has(t.id) ? sel.delete(t.id) : sel.add(t.id); drawUi(); return; }
  const inBox = b && P.x >= b.x - tol && P.x <= b.x + b.w + tol && P.y >= b.y - tol && P.y <= b.y + b.h + tol;
  if (t && !sel.has(t.id) && !inBox) { sel = new Set([t.id]); drawUi(); }
  if (t || inBox) { drag = { kind: 'move', id: e.pointerId, P0: P, orig: selList(), before: snapshot(), moved: false }; return; }
  sel = e.shiftKey ? sel : new Set();
  drag = { kind: 'rubber', id: e.pointerId, P0: P, keep: new Set(sel) };
  drawUi();
});

// v9.3: Zwei-Finger-Zoom. Läuft vor den normalen Handlern; ein begonnener Finger-Strich wird nicht unterbrochen.
const touchPts = new Map();
const tdist = () => { const [a, b] = [...touchPts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
const tmid = () => { const [a, b] = [...touchPts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
svg.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch') return;
  touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touchPts.size !== 2 || penActive) return;
  if (drag && !['scroll', 'textbox', 'rubber'].includes(drag.kind)) return;
  e.stopImmediatePropagation(); e.preventDefault();
  try { svg.setPointerCapture(e.pointerId); } catch (er) {}
  const m = tmid();
  drag = { kind: 'pinch', ids: new Set(touchPts.keys()), d0: tdist(), z0: zoom, P: toLogical({ clientX: m.x, clientY: m.y }) };
  uiRubber = null; drawUi();
}, true);
svg.addEventListener('pointermove', e => {
  if (e.pointerType !== 'touch' || !touchPts.has(e.pointerId)) return;
  touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!drag || drag.kind !== 'pinch') return;
  e.stopImmediatePropagation(); e.preventDefault();
  if (touchPts.size < 2) return;
  const m = tmid();
  setZoom(drag.z0 * tdist() / drag.d0, m.x, m.y, drag.P);
}, true);
function touchEnd(e) {
  if (e.pointerType !== 'touch') return;
  touchPts.delete(e.pointerId);
  if (drag && drag.kind === 'pinch') { e.stopImmediatePropagation(); if (touchPts.size < 2) drag = null; }
}
svg.addEventListener('pointerup', touchEnd, true);
svg.addEventListener('pointercancel', touchEnd, true);
// Strg + Mausrad (auch Touchpad-Spreizen) zoomt
cont.addEventListener('wheel', e => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  setZoom(zoom * Math.exp(-e.deltaY * .002), e.clientX, e.clientY);
}, { passive: false });

// Kein Stiftdruck: alle Stifte zeichnen in gleichmäßiger Breite (Wunsch v8.4)
function pressureOf(e) { return .5; }

svg.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) { if (!drag) lastPointer = toLogical(e); return; }
  e.preventDefault();
  if (drag.kind === 'scroll') { cont.scrollTop = drag.s0 - (e.clientY - drag.y0); cont.scrollLeft = drag.l0 - (e.clientX - drag.x0); return; }
  const P = toLogical(e);
  switch (drag.kind) {
    case 'draw': {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      const minD = .9 / scale();                       // ca. 1 Bildschirmpixel Mindestabstand
      for (const ev of (evs.length ? evs : [e])) {
        const q = toLogical(ev), last = drag.pts[drag.pts.length - 1];
        if (Math.hypot(q.x - last[0], q.y - last[1]) < minD) continue;
        drag.pts.push([r1(q.x), r1(q.y), drag.hl ? .5 : pressureOf(ev)]);   // Textmarker: gleichmäßige Breite   // schon hier gerundet = exakt die gespeicherte Form
      }
      // vorhergesagte Punkte (nur Anzeige) verringern die gefühlte Verzögerung
      drag.pred = (e.getPredictedEvents ? e.getPredictedEvents() : []).slice(0, 2).map(ev => { const q = toLogical(ev); return [q.x, q.y, pressureOf(ev)]; });
      if (!drag.raf) drag.raf = requestAnimationFrame(() => liveStroke(drag));
      break;
    }
    case 'erase': eraseAt(P, 6 / scale()); break;
    case 'move': {
      const dx = P.x - drag.P0.x, dy = P.y - drag.P0.y;
      if (!drag.moved && Math.hypot(dx, dy) * scale() < 3) return;
      drag.moved = true;
      const m = new Map(drag.orig.map(el => [el.id, mapEl(el, (x, y) => [x + dx, y + dy], 1)]));
      els = replaceEls(m); render();
      break;
    }
    case 'scale': {
      const { A, C, i } = drag;
      let sx = 1, sy = 1;
      if (i % 2 === 0) {
        const vx = C[0] - A[0], vy = C[1] - A[1];
        sx = sy = Math.max(.05, ((P.x - A[0]) * vx + (P.y - A[1]) * vy) / (vx*vx + vy*vy || 1));
      } else if (i === 1 || i === 5) sy = (P.y - A[1]) / ((C[1] - A[1]) || 1);
      else sx = (P.x - A[0]) / ((C[0] - A[0]) || 1);
      if (Math.abs(sx) < .02) sx = .02 * Math.sign(sx || 1);
      if (Math.abs(sy) < .02) sy = .02 * Math.sign(sy || 1);
      const geo = Math.sqrt(Math.abs(sx * sy));
      const f = (x, y) => [A[0] + sx * (x - A[0]), A[1] + sy * (y - A[1])];
      els = replaceEls(new Map(drag.orig.map(el => [el.id, mapEl(el, f, geo)]))); render();
      break;
    }
    case 'textbox': {
      const x = Math.min(P.x, drag.P0.x), w = Math.abs(P.x - drag.P0.x), fh = fontSize * 1.25;
      uiRubber = w * scale() > 8 ? { x, y: drag.P0.y - fh * .62, width: w, height: fh * 2 } : null;
      drawUi();
      break;
    }
    case 'twidth': {
      const el = drag.el0, right = el.x + drag.w0;
      const o = drag.i === 3 ? { ...el, tw: r1(Math.max(30, P.x - el.x)) }
                             : { ...el, x: r1(Math.min(P.x, right - 30)), tw: r1(right - Math.min(P.x, right - 30)) };
      els = replaceEls(new Map([[el.id, o]])); render();
      break;
    }
    case 'rubber': {
      const x = Math.min(P.x, drag.P0.x), y = Math.min(P.y, drag.P0.y), w = Math.abs(P.x - drag.P0.x), h = Math.abs(P.y - drag.P0.y);
      uiRubber = { x, y, width: w, height: h };
      sel = new Set(drag.keep);
      for (const el of els) {
        const b = bbox(el);
        const inside = b.x >= x && b.y >= y && b.x + b.w <= x + w && b.y + b.h <= y + h;
        const touches = el.t === 's'
          ? el.pts.some(q => q[0] >= x && q[0] <= x + w && q[1] >= y && q[1] <= y + h)
          : !(b.x > x + w || b.x + b.w < x || b.y > y + h || b.y + b.h < y);
        if (inside || touches) sel.add(el.id);
      }
      drawUi();
      break;
    }
  }
});

function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  if (e.pointerType === 'pen') penActive = false;
  const d = drag; drag = null;
  switch (d.kind) {
    case 'draw': {
      cancelAnimationFrame(d.raf);
      d.node.remove(); d.frozen.forEach(n => n.remove());
      const pts = d.pts.map(q => [q[0], q[1], r2(q[2])]);   // keine Nachbearbeitung: Form bleibt wie gezeichnet
      if (popTap && pts.every(q => Math.hypot(q[0] - pts[0][0], q[1] - pts[0][1]) * scale() < 6)) break;   // v10.5: Tippen schloss nur das Popup
      const el = { id: nid(), t: 's', pts, c: d.c, w: d.w };
      if (d.hl) el.hl = 1;
      lastStrokeId = el.id;
      const bottom = Math.max(...pts.map(q => q[1]));
      change([...els, el], bottom > H - 60 ? Math.ceil(H + cont.clientHeight / scale() * .5) : undefined);
      break;
    }
    case 'erase': if (d.changed) commitChange(d.before); break;
    case 'move': case 'scale':
      if (d.kind === 'scale' || d.moved) {
        commitChange(d.before);
        const b = unionBox(selList()); if (b && b.y + b.h + 40 > H) { H = Math.ceil(b.y + b.h + 120); applySize(); }
      }
      break;
    case 'rubber': uiRubber = null; drawUi(); break;
    case 'textbox': {
      uiRubber = null;
      const P = toLogical(e), w = Math.abs(P.x - d.P0.x);
      const y = d.P0.y - fontSize * .62;
      if (w * scale() > 8) startEdit(null, Math.min(P.x, d.P0.x), y, w);
      else startEdit(null, d.P0.x, y);
      break;
    }
    case 'twidth': commitChange(d.before); break;
  }
}
svg.addEventListener('pointerup', endDrag);
svg.addEventListener('pointercancel', endDrag);
svg.addEventListener('dblclick', e => {
  if (mode !== 'select') return;
  const P = toLogical(e), t = topHit(P.x, P.y, 6 / scale());
  if (t && t.t === 't') startEdit(t);
});
svg.addEventListener('contextmenu', e => e.preventDefault());

const CHUNK = 48;
function liveStroke(d) {
  d.raf = 0;
  if (drag !== d) return;
  // lange Striche: vorderen Teil als festen Pfad ablegen, damit pro Bild nur das Ende neu berechnet wird
  while (!d.hl && d.pts.length - d.start > CHUNK + 16) {   // Textmarker nicht stückeln (Überlappungen würden dunkler)
    const seg = d.pts.slice(d.start, d.start + CHUNK + 1);
    const n = mk('path', { fill: d.c, d: outline(seg, d.w) });
    gInk.insertBefore(n, d.node); d.frozen.push(n);
    d.start += CHUNK;
  }
  const tail = d.pts.slice(d.start);
  d.node.setAttribute('d', outline(d.pred.length ? tail.concat(d.pred) : tail, d.w));
}
function simplify(pts) { // Punkte mit minimalem Abstand, Endpunkt bleibt
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], q = pts[i];
    if (Math.hypot(q[0] - a[0], q[1] - a[1]) >= 1.2) out.push(q);
  }
  out.push(pts[pts.length - 1]);
  return out;
}
function eraseAt(P, tol) {
  let h = null;
  for (let i = els.length - 1; i >= 0 && !h; i--) if (drag.only(els[i]) && hit(els[i], P.x, P.y, tol)) h = els[i];
  if (!h) return;
  els = els.filter(e => e !== h); sel.delete(h.id); drag.changed = true; setDirty(true); render();
}

// ===================================================================== Modus & Panel
function setMode(m) {
  if (editing && m !== 'text') commitEdit();
  mode = m;
  document.body.className = document.body.className.replace(/\bmode-\w+/g, '').trim() + ' mode-' + m;
  if (m !== 'select') sel.clear();
  drawUi(); syncPanel();
}

const ACTIONS = {
  draw: () => setMode('draw'), select: () => setMode('select'), text: () => setMode('text'), erase: () => setMode('erase'), erase2: () => setMode('erase2'),
  toggle: () => setMode(mode === 'draw' ? 'select' : 'draw'),
  undo, redo, del: deleteSel, all: selectAll,
  copy: () => copySel(false), cut: () => copySel(true), paste: pasteFromSystemOrInternal,
  straight: () => applyStrokeOp(straighten), arc: () => applyStrokeOp(fitArc), flat: () => applyStrokeOp(flatten),
  rotR: () => rotate(true), rotL: () => rotate(false),
  thicker: () => bigger(1.25, 'stroke'), thinner: () => bigger(.8, 'stroke'),
  fontUp: () => bigger(1.15, 'text'), fontDown: () => bigger(1 / 1.15, 'text'),
  selUp: () => bigger(1.15), selDown: () => bigger(1 / 1.15), frame: toggleFrame,
  zoomIn: () => zoomStep(1), zoomOut: () => zoomStep(-1), zoomFit,
  extend: () => change(els, Math.ceil(H + cont.clientHeight / scale() * .5)),
  clip: clipPage,
  image: () => $('imgInput').click(), svgin: openSvgIn, imgq: cycleImgPref, optimg: optimizeImages,
  grid: cycleGrid, fmt: toggleFormat, arrange: arrangeForPrint, pbreak: () => setMode(mode === 'pbreak' ? 'draw' : 'pbreak'), pdf: () => $('pdfInput').click(), html: () => $('htmlInput').click(), htmlclip: pasteHtmlClipboard, copyimg: copyBoardImage,
  print: doPrint,
  newb: newBoard, open: openFile, save: () => save(false), saveAs: () => save(true), compact: exportCompact, svgcode: showSvgCode,
  backups: showBackups, backupNow: () => { backup(true); },
  bar: toggleBar,
  finger: () => { fingerDraw = !fingerDraw; syncPanel(); toast(fingerDraw ? 'Finger zeichnet' : 'Finger scrollt'); },
  mirror: openMirror, follow: () => {             // Scrollen koppeln: gilt immer für beide Fenster gemeinsam
    followView = !followView; syncPanel(); post({ type: 'follow', on: followView });
    toast(followView ? 'Scrollen gekoppelt – beide Fenster zeigen dieselbe Stelle' : 'Scrollen unabhängig', 1500);
    if (followView) sendView();
  },
  calc: () => openDialog('dlgCalc'), help: () => toggleDialog('dlgHelp'),
  rand: () => openDialog('dlgRand'), groups: () => openDialog('dlgGroups'), timer: () => openDialog('dlgTimer'),   // v10.0
};
// ---- Panel-Aufbau: Kopf (Logo, Speichern/Öffnen) · Werkzeug-Kacheln · Farbe/Stärke/Schrift ·
//      Rückgängig-Zeile · aufklappbare Gruppen (Zustand wird gemerkt)
const TOOLS = [['draw', '✎', 'Stift'], ['select', '⬚', 'Auswahl'], ['text', 'T', 'Text'],
               ['erase', '⌫', 'Linien­radierer'], ['erase2', '⊠', 'Objekt­radierer']];
const HL_W = 9;                                     // Textmarker: 50 % breiter als die frühere Stufe 3 (6)
const WIDTHS = [[1.5, 'fein'], [3, 'mittel'], [HL_W, 'Textmarker']];
const GROUPS = [
  ['sel', 'Auswahl bearbeiten', [['copy', '⧉', 'Kopieren'], ['cut', '✂', 'Ausschneiden'], ['all', '▣', 'Alles auswählen'],
      ['straight', '╱', 'Gerade'], ['arc', '◠', 'Kreisbogen'], ['flat', '〰', 'Glätten'],
      ['rotR', '↻', 'Drehen rechts'], ['rotL', '↺', 'Drehen links'], ['selUp', '⤢', 'Größer'], ['selDown', '⤡', 'Kleiner']]],
  ['ins', 'Einfügen', [['paste', '📋', 'Aus Zwischenablage'], ['image', '🖼', 'Bild'], ['svgin', '&lt;/&gt;', 'SVG-Code als Bild'], ['pdf', '📄', 'PDF-Seiten'], ['html', '🌐', 'HTML-Seite'], ['htmlclip', '⎘', 'HTML aus Zwischen­ablage'],
      ['imgq', '⚖', 'Bildgröße: fragen'], ['optimg', '🗜', 'Bilder verkleinern']]],
  ['page', 'Seite & Druck', [['grid', '▦', 'Gitter: aus'], ['fmt', '▯', 'Format: Hoch'], ['extend', '⇣', 'Verlängern'], ['clip', '⇡', 'Auf Inhalt kürzen'],
      ['arrange', '⇅', 'Für Druck anordnen'], ['pbreak', '⤓', 'Fester Umbruch'], ['print', '⎙', 'Drucken / PDF']]],
  ['file', 'Datei', [['newb', '✦', 'Neu'], ['saveAs', '⇲', 'Speichern unter'], ['compact', '⇩', 'Export klein'], ['svgcode', '&lt;/&gt;', 'SVG-Code'], ['copyimg', '📷', 'Als Bild kopieren'],
      ['backups', '🕘', 'Backups'], ['backupNow', '⟳', 'Backup jetzt']]],
  ['extra', 'Extras', [['mirror', '⧉', 'Zweites Fenster'], ['follow', '⇵', 'Scrollen koppeln'], ['finger', '☝', 'Finger zeichnet'],
      ['calc', '∑', 'Rechner'], ['rand', '🎲', 'Zufallswahl'], ['groups', '👥', 'Gruppen bilden'], ['timer', '⏱', 'Timer'], ['help', '?', 'Hilfe']]],
];
const KEYHINT = { draw: 'S', select: 'A', text: 'T', erase: 'D', erase2: 'Shift+D', undo: 'Z', redo: 'Y', del: 'Rücktaste', copy: 'C', cut: 'X',
  paste: 'Strg+V', all: 'Strg+A', straight: 'H', arc: 'K', mirror: 'F', rotR: 'R', rotL: 'L', thicker: '+', thinner: '−', extend: 'E',
  clip: 'Strg+E', image: 'P', svgin: 'Shift+P', grid: 'G', pdf: 'I', html: 'Shift+I', htmlclip: 'Strg+Shift+V', copyimg: 'Shift+C', arrange: 'N', pbreak: 'U', print: 'Strg+P', open: 'O', save: 'Strg+S', saveAs: 'Strg+Shift+S', backups: 'B',
  backupNow: 'Strg+B', calc: 'J', rand: 'W', groups: 'Shift+G', timer: 'Shift+T', help: 'F1', fontUp: 'Schrift größer', fontDown: 'Schrift kleiner', frame: 'M', zoomIn: 'Strg++', zoomOut: 'Strg+−', zoomFit: 'Strg+0' };

let hlMode = false;                        // Stufe 3 = Textmarker
function resetPen() { strokeW = 3; hlMode = false; syncPanel(); }   // v9.9: Start/Neu/Öffnen -> mittlere Stärke
function setWidth(v) {                     // feste Stärke; wirkt bei Auswahl auch auf die gewählten Striche
  strokeW = v; hlMode = v === HL_W;
  const list = selList().filter(e => e.t === 's');
  if (list.length && mode === 'select') change(replaceEls(new Map(list.map(e => {
    const o = { ...e, w: v }; if (hlMode) o.hl = 1; else delete o.hl; return [e.id, o];
  }))));
  syncPanel();
}
function mkBtn(act, ico, lab, cls) {
  const b = document.createElement('button');
  b.className = cls || 'btn'; b.dataset.act = act;
  b.title = lab.replace(/­/g, '') + (KEYHINT[act] && KEYHINT[act] !== lab ? ` (${KEYHINT[act]})` : '');
  b.innerHTML = `<span class="ico">${ico}</span><span class="lab">${lab}</span>`;
  b.addEventListener('pointerdown', e => e.preventDefault());   // Fokus (z. B. Textfeld) behalten
  b.addEventListener('click', () => ACTIONS[act]());
  return b;
}
// ---- v10.5: Leiste links (Standard) oder waagerecht unten; dort öffnen sich die Bereiche als Popup
let barH = false;
try { barH = localStorage.getItem('wb2.bar') === 'h'; } catch (e) {}
const POP_KEEP = new Set(['selUp', 'selDown', 'rotR', 'rotL', 'grid', 'fmt', 'imgq', 'fontUp', 'fontDown', 'frame', 'zoomIn', 'zoomOut', 'zoomFit']);   // mehrfach nötig: Popup bleibt offen
const GRP_SHORT = { sel: ['✂', 'Auswahl'], ins: ['＋', 'Einfügen'], page: ['📄', 'Seite'], file: ['📁', 'Datei'], extra: ['🧰', 'Extras'], view: ['🔍', 'Ansicht'] };
function closePops() {                                // true, wenn ein Popup offen war
  if (!barH) return false;
  let any = false;
  document.querySelectorAll('details.grp[open]').forEach(d => { d.open = false; any = true; });
  return any;
}
function openPop(d) {                                 // über dem Knopf, immer ganz im Fenster
  closePops(); d.open = true;
  const b = d.querySelector('.grp-body'), r = d.getBoundingClientRect(), top = $('panel').getBoundingClientRect().top;
  b.style.bottom = (innerHeight - top + 6) + 'px'; b.style.maxHeight = (top - 14) + 'px';
  b.style.left = Math.max(6, Math.min(r.left, innerWidth - b.offsetWidth - 6)) + 'px';
}
function applyBar() {                                 // Zustand barH auf die Oberfläche übertragen
  document.body.classList.toggle('barh', barH);
  let st = {}, col = '';
  try { st = JSON.parse(localStorage.getItem('wb2.groups') || '{}'); col = localStorage.getItem('wb2.collapsed'); } catch (e) {}
  document.querySelectorAll('details.grp').forEach(d => { d.open = !barH && !!st[d.id.slice(4)]; });
  autoOpenedSel = false;
  document.body.classList.toggle('collapsed', !barH && !!col);
  $('collapse').textContent = document.body.classList.contains('collapsed') ? '›' : '‹';
  if (barH) $('grp-view').querySelector('.grp-body').append($('fontRow'), $('zoomRow'));
  else $('wline').after($('fontRow'), $('zoomRow'));
  document.querySelector('[data-act=bar]').title = barH ? 'Leiste nach links' : 'Leiste nach unten';
  syncSelGroup();
}
function toggleBar() {
  if (editing) commitEdit();
  const y = cont.scrollTop / scale();                 // dieselbe Stelle bleibt oben stehen
  barH = !barH;
  try { localStorage.setItem('wb2.bar', barH ? 'h' : ''); } catch (e) {}
  applyBar(); applySize(); cont.scrollTop = y * scale();
}
let popTap = false;                                   // dieser Kontakt hat ein Popup geschlossen: bloßes Tippen hinterlässt keinen Punkt
document.addEventListener('pointerdown', e => {
  popTap = false;
  let shut = !e.target.closest('#boardPop,#curFile') && closeBoardPop();   // v10.6: Liste der Boards
  if (barH && !e.target.closest('.grp') && closePops()) shut = true;
  if (!shut) return;
  if (!cont.contains(e.target)) return;
  if (mode === 'draw') popTap = true;                 // Losschreiben geht sofort, der Strichanfang bleibt erhalten
  else { e.preventDefault(); e.stopPropagation(); }
}, true);
window.addEventListener('resize', () => closePops());
let autoOpenedSel = false;
function buildPanel() {
  // Kopf: Speichern / Öffnen
  const hb = $('headBtns');
  hb.prepend(mkBtn('save', '💾', 'Speichern', 'hbtn'), mkBtn('saveAs', '⇲', 'Speichern unter', 'hbtn'), mkBtn('open', '📂', 'Öffnen', 'hbtn'),
             mkBtn('bar', '<span class="barico"></span>', 'Leiste nach unten', 'hbtn'));
  // Werkzeuge
  const tl = $('tools');
  for (const [act, ico, lab] of TOOLS) tl.appendChild(mkBtn(act, ico, lab, 'tile'));
  // Farben
  const cbox = $('colors');
  COLORS.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = 'sw'; b.style.background = c; b.title = `Farbe ${i}`; b.dataset.c = c;
    b.addEventListener('pointerdown', e => e.preventDefault());
    b.addEventListener('click', () => setColor(c));
    cbox.appendChild(b);
  });
  // Stärken
  const wb = $('widths');
  for (const [v, lab] of WIDTHS) {
    const b = document.createElement('button');
    b.className = 'wbtn'; b.dataset.w = v;
    if (v === HL_W) {
      b.classList.add('hl'); b.title = 'Textmarker: dick und halbtransparent, Schrift darunter bleibt lesbar';
      b.innerHTML = '<span class="dot hlbar"></span>';
    } else {
      b.title = `Strichstärke ${lab} (${String(v).replace('.', ',')}) · feiner einstellen mit + / −`;
      b.innerHTML = `<span class="dot" style="width:${3 + v * 2}px;height:${3 + v * 2}px"></span>`;
    }
    b.addEventListener('pointerdown', e => e.preventDefault());
    b.addEventListener('click', () => setWidth(v));
    wb.appendChild(b);
  }
  // Schrift
  const fr = $('fontRow');
  fr.append(mkBtn('fontDown', 'A⁻', 'Schrift kleiner', 'mini'), Object.assign(document.createElement('span'), { id: 'fontVal', className: 'fval' }),
            mkBtn('fontUp', 'A⁺', 'Schrift größer', 'mini'), mkBtn('frame', '▢', 'Textrahmen an/aus', 'mini'));
  // v9.3: Zoomzeile (nur Anzeige)
  const zr = document.createElement('div'); zr.id = 'zoomRow'; zr.className = 'fontrow';
  zr.append(mkBtn('zoomOut', '−', 'Verkleinern', 'mini'), Object.assign(document.createElement('span'), { id: 'zoomVal', className: 'zval', title: 'Zoom (nur Anzeige, nicht Druck)' }),
            mkBtn('zoomIn', '+', 'Vergrößern', 'mini'), mkBtn('zoomFit', '↔', 'Einpassen (100 % = Fensterbreite)', 'mini'));
  fr.after(zr);
  // Rückgängig-Zeile
  const q = $('quick');
  q.append(mkBtn('undo', '↶', 'Rückgängig', 'mini'), mkBtn('redo', '↷', 'Wiederholen', 'mini'), mkBtn('del', '🗑', 'Löschen', 'mini'));
  // Gruppen
  let openState = {};
  try { openState = JSON.parse(localStorage.getItem('wb2.groups') || '{}'); } catch (e) {}
  const g = $('groups');
  for (const [key, title, items] of [...GROUPS, ['view', 'Ansicht', []]]) {   // „Ansicht“ (Schrift, Zoom) nur in der Leiste unten
    const d = document.createElement('details'); d.className = 'grp'; d.id = 'grp-' + key;
    if (openState[key]) d.open = true;
    const sm = document.createElement('summary'); d.appendChild(sm);
    sm.innerHTML = `<span class="glong">${title.replace('&', '&amp;')}</span><span class="gico">${GRP_SHORT[key][0]}</span><span class="gshort">${GRP_SHORT[key][1]}</span>`;
    const body = document.createElement('div'); body.className = 'grp-body';
    for (const [act, ico, lab] of items) body.appendChild(mkBtn(act, ico, lab));
    d.appendChild(body);
    sm.addEventListener('pointerdown', e => e.preventDefault());
    sm.addEventListener('click', e => { if (!barH) return; e.preventDefault(); if (d.open) closePops(); else openPop(d); });
    body.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && !POP_KEEP.has(b.dataset.act)) closePops(); });
    d.addEventListener('toggle', () => {
      if (barH) return;                             // Popups: Zustand nicht merken
      if (key === 'sel') autoOpenedSel = false;     // von Hand bedient: nicht mehr automatisch schließen
      const st = {}; document.querySelectorAll('details.grp').forEach(x => { st[x.id.slice(4)] = x.open; });
      try { localStorage.setItem('wb2.groups', JSON.stringify(st)); } catch (e) {}
    });
    g.appendChild(d);
  }
  $('collapse').addEventListener('click', () => {
    document.body.classList.toggle('collapsed');
    $('collapse').textContent = document.body.classList.contains('collapsed') ? '›' : '‹';
    try { localStorage.setItem('wb2.collapsed', document.body.classList.contains('collapsed') ? '1' : ''); } catch (e) {}
    requestAnimationFrame(applySize);
  });
  try { if (localStorage.getItem('wb2.collapsed')) { document.body.classList.add('collapsed'); $('collapse').textContent = '›'; } } catch (e) {}
  applyBar();
}
// „Auswahl bearbeiten“ öffnet sich automatisch, sobald etwas ausgewählt ist
function syncSelGroup() {
  const d = $('grp-sel'); if (!d) return;
  const has = sel.size > 0 && mode === 'select';
  d.classList.toggle('hot', has);
  if (barH) return;                                 // v10.5: unten nur hervorheben, kein Popup über dem Tafelbild
  if (has && !d.open) { d.open = true; setTimeout(() => { autoOpenedSel = true; }, 0); }
  else if (!has && d.open && autoOpenedSel) { d.open = false; setTimeout(() => { autoOpenedSel = false; }, 0); }
}
function syncPanel() {
  document.querySelectorAll('[data-act]').forEach(b => {
    const a = b.dataset.act;
    b.classList.toggle('active', a === mode || (a === 'finger' && fingerDraw) || (a === 'follow' && followView) || (a === 'mirror' && !!peer));
  });
  document.querySelectorAll('.sw').forEach(b => b.classList.toggle('active', b.dataset.c.toLowerCase() === color.toLowerCase()));
  document.querySelectorAll('.wbtn').forEach(b => {
    b.classList.toggle('active', +b.dataset.w === strokeW && (+b.dataset.w !== HL_W || hlMode));
    b.querySelector('.dot').style.background = color.toLowerCase() === '#ffffff' ? '#bbb' : color;
  });
  const gb = document.querySelector('[data-act=grid]');
  if (gb) { gb.querySelector('.lab').textContent = GRID_LABEL[grid]; gb.classList.toggle('active', grid !== 'off'); }
  const ib = document.querySelector('[data-act=imgq]');
  if (ib) { ib.querySelector('.lab').textContent = IMGQ_LABEL[imgPref]; ib.classList.toggle('active', imgPref !== 'ask'); }
  const fb = document.querySelector('[data-act=fmt]');
  if (fb) { fb.querySelector('.lab').textContent = FMT_LABEL[pageFmt]; fb.querySelector('.ico').textContent = pageFmt === 'landscape' ? '▭' : '▯'; }
  const fv = $('fontVal'); if (fv) fv.textContent = fontSize;
  const zv = $('zoomVal'); if (zv) zv.textContent = Math.round(zoom * 100) + ' %';
  const frb = document.querySelector('[data-act=frame]'); if (frb) frb.classList.toggle('active', frameState());
  const wl = $('wline'); if (wl) wl.textContent = WIDTHS.some(w => w[0] === strokeW) ? '' : `Stärke ${String(strokeW).replace('.', ',')}`;
}

// ===================================================================== Tastatur
function isTyping(e) { const t = e.target; return t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable); }
document.addEventListener('keydown', e => {
  if (isTyping(e)) {
    if (e.key === 'Escape') { closeDialogs(); e.preventDefault(); }
    return;
  }
  const k = e.key, ctrl = e.ctrlKey || e.metaKey, lk = k.length === 1 ? k.toLowerCase() : k;
  const v = cont.clientHeight;
  let handled = true;
  if (ctrl) {
    switch (lk) {
      case 'z': e.shiftKey ? redo() : undo(); break;
      case 'y': redo(); break;
      case 's': save(e.shiftKey); break;
      case 'o': openFile(); break;
      case 'p': doPrint(); break;
      case 'e': clipPage(); break;
      case 'b': backup(true); break;
      case 'a': selectAll(); break;
      case 'c': copySel(false); break;
      case 'x': copySel(true); break;
      case 'v':                                       // -> paste-Ereignis; v9.6: Strg+Shift+V = als HTML-Seite
        if (e.shiftKey) { htmlPasteAt = performance.now(); setTimeout(() => { if (htmlPasteAt) pasteHtmlClipboard(); }, 400); }
        handled = false; break;
      case '+': case '=': zoomStep(1); break;         // v9.3: Zoom statt Browser-Zoom
      case '-': zoomStep(-1); break;
      case '0': zoomFit(); break;
      default: handled = false;
    }
  } else if (/^[0-9]$/.test(k)) setColor(COLORS[+k]);
  else switch (lk) {
    case ' ': ACTIONS.toggle(); break;
    case 't': if (e.shiftKey) toggleDialog('dlgTimer'); else setMode('text'); break;   // v10.0: Shift+T = Timer
    case 'm': toggleFrame(); break;
    case 'd': case 'D': { const m = e.shiftKey ? 'erase2' : 'erase'; setMode(mode === m ? 'draw' : m); break; }
    case 'z': undo(); break;
    case 'y': redo(); break;
    case 's': setMode('draw'); break;              // v9.2: S = Stift (Speichern nur noch Strg+S)
    case 'o': openFile(); break;
    case 'c': if (e.shiftKey) copyBoardImage(); else copySel(false); break;   // v9.6: Shift+C = als Bild kopieren
    case 'x': copySel(true); break;
    case 'v': pasteInternal(); break;
    case 'Backspace': case 'Delete': deleteSel(); break;
    case 'e': ACTIONS.extend(); break;
    case 'p': if (e.shiftKey) openSvgIn(); else $('imgInput').click(); break;   // v9.4: Shift+P = SVG-Code
    case 'g': if (e.shiftKey) toggleDialog('dlgGroups'); else cycleGrid(); break;   // v10.0: Shift+G = Gruppen
    case 'a': setMode('select'); break;            // v9.2: A = Auswahl
    case 'n': arrangeForPrint(); break;            // v9.2: N = für Druck anordnen (vorher A)
    case 'u': ACTIONS.pbreak(); break;
    case 'i': if (e.shiftKey) $('htmlInput').click(); else $('pdfInput').click(); break;   // v9.5: Shift+I = HTML-Seite
    case 'h': ACTIONS.straight(); break;
    case 'k': ACTIONS.arc(); break;
    case 'f': openMirror(); break;            // F = zweites Fenster (Glätten nur noch über das Menü)
    case 'r': rotate(true); break;
    case 'l': rotate(false); break;
    case '+': bigger(1.25); break;
    case '-': bigger(.8); break;
    case 'j': toggleDialog('dlgCalc'); break;
    case 'w': toggleDialog('dlgRand'); break;      // v10.0: W = Zufallszahl
    case 'b': toggleDialog('dlgBackup', showBackups); break;
    case 'q': quit(); break;
    case 'F1': toggleDialog('dlgHelp'); break;
    case 'Escape': if (!closeBoardPop() && !closePops() && !closeDialogs()) { sel.clear(); drawUi(); } break;
    case 'PageDown': cont.scrollTop += v * .9; break;
    case 'PageUp': cont.scrollTop -= v * .9; break;
    case 'Home': cont.scrollTop = 0; break;
    case 'End': cont.scrollTop = cont.scrollHeight; break;
    case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': {
      const dx = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0, dy = k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0;
      if (sel.size && mode === 'select') {
        const st = e.shiftKey ? 1 : 8;
        change(replaceEls(new Map(selList().map(el => [el.id, mapEl(el, (x, y) => [x + dx*st, y + dy*st], 1)]))));
      } else cont.scrollTop += dy * v * .1;
      break;
    }
    default: handled = false;
  }
  if (handled) e.preventDefault();
});

// Einfügen aus der System-Zwischenablage (Strg+V)
document.addEventListener('paste', async e => {
  if (isTyping(e)) return;
  e.preventDefault();
  const dt = e.clipboardData;
  if (htmlPasteAt && performance.now() - htmlPasteAt < 1500) {     // v9.6: Strg+Shift+V
    htmlPasteAt = 0;
    const src = dt ? htmlFromClip(dt.getData('text/html'), dt.getData('text/plain')) : '';
    if (src) importHtmlText(src); else pasteHtmlClipboard();
    return;
  }
  if (dt) {
    for (const it of dt.items) if (it.kind === 'file' && it.type.startsWith('image/')) { await insertImageFile(it.getAsFile()); return; }
    const txt = dt.getData('text/plain');
    const svg = svgCodeFrom(txt, true);                    // v9.4: reiner SVG-Code wird zum Bild
    if (svg) { await insertSvgCode(svg); return; }
    if (txt && txt.trim()) { insertText(txt); return; }
  }
  pasteInternal();
});
async function pasteFromSystemOrInternal() { // Panel-Button: versucht die System-Zwischenablage
  try {
    if (navigator.clipboard && navigator.clipboard.read) {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const im = it.types.find(t => t.startsWith('image/'));
        if (im) { const b = await it.getType(im); await insertImageFile(new File([b], 'clip', { type: im })); return; }
      }
      for (const it of items) if (it.types.includes('text/plain')) {
        const txt = await (await it.getType('text/plain')).text();
        const svg = svgCodeFrom(txt, true);                // v9.4
        if (svg) { await insertSvgCode(svg); return; }
        if (txt.trim()) { insertText(txt); return; }
      }
    }
  } catch (err) { /* keine Berechtigung -> intern */ }
  pasteInternal();
}

// ===================================================================== Seite / Drucken / Beenden
function clipPage() {
  const b = unionBox(els), vmin = Math.ceil(cont.clientHeight / scale());
  change(els, Math.max(vmin, b ? Math.ceil(b.y + b.h + 40) : 0));
}
function doPrint() { if (editing) commitEdit(); sel.clear(); drawUi(); setTimeout(() => window.print(), 50); }  // Seiten baut 'beforeprint'
function quit() {
  if (editing) commitEdit();
  const n = isRemote() ? 0 : anyDirty();                // v10.6: alle Boards, nicht nur das sichtbare
  if (n && !confirm((n > 1 ? `${n} Boards haben` : 'Ein Board hat') + ' ungespeicherte Änderungen.\n\nTrotzdem beenden?'
    + (db ? ' Beim nächsten Start sind die Boards in diesem Browser wieder da.' : ''))) return;
  if (dirty) backup(false);
  persistNow(); quitting = true; window.close();
  setTimeout(() => { quitting = false; toast('Bitte den Tab bzw. das Fenster selbst schließen'); }, 400);
}
function newBoard() {
  if (isRemote()) return post({ type: 'cmd', c: 'new' });
  if (editing) commitEdit();
  if (isPristine()) { freshSize(); cont.scrollTop = 0; applySize(); render(); resetPen(); return toast('Dieses Board ist noch leer', 1200); }
  if (!canSwitch()) return;
  leaveBoard(); enterBlank();                         // v10.6: das bisherige Board bleibt offen
}
function freshSize() {
  W = STD_W;                                      // v9.3: feste Breite statt Fensterbreite
  H = Math.ceil(cont.clientHeight * W / (cont.clientWidth || W) * 1.5);
}

// ===================================================================== Speichern / Laden
// v9.0: Ein mehrfach verwendetes Bild steht nur einmal in der Datei (<symbol> in <defs>, Verwendungen als <use>)
function dedupeImages(c) {
  const imgs = [...c.querySelectorAll('#ink > image')], count = new Map(), ids = new Map();
  for (const n of imgs) { const h = n.getAttribute('href'); count.set(h, (count.get(h) || 0) + 1); }
  let defs = null;
  for (const n of imgs) {
    const h = n.getAttribute('href'); if (count.get(h) < 2) continue;
    if (!ids.has(h)) {
      if (!defs) { defs = mk('defs'); c.insertBefore(defs, c.firstChild); }
      const id = 'im' + ids.size; ids.set(h, id);
      const s = mk('symbol', { id, viewBox: '0 0 1 1', preserveAspectRatio: 'none' }, defs);
      mk('image', { width: 1, height: 1, preserveAspectRatio: 'none', href: h }, s);
    }
    const u = mk('use', { href: '#' + ids.get(h) });
    for (const a of ['class', 'x', 'y', 'width', 'height']) if (n.hasAttribute(a)) u.setAttribute(a, n.getAttribute(a));
    n.replaceWith(u);
  }
}
function sharedImageHref(root, ref) {           // href des Bildes, auf das ein <use href="#…"> zeigt
  const t = root.querySelector(`[id="${ref.slice(1).replace(/["\\]/g, '')}"]`);
  const im = t && (t.localName === 'image' ? t : t.querySelector('image'));
  return im ? (im.getAttribute('href') || im.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '') : '';
}
function serialize(compact) {
  if (editing) commitEdit();
  const c = svg.cloneNode(true);
  c.querySelector('#ui').remove(); c.querySelector('#bg').remove();
  c.querySelectorAll('.preview').forEach(n => n.remove());   // Live-Vorschau aus dem anderen Fenster nie speichern
  c.removeAttribute('style'); c.removeAttribute('id');
  c.setAttribute('width', W); c.setAttribute('height', H); c.setAttribute('viewBox', `0 0 ${W} ${H}`);
  c.querySelectorAll('[style]').forEach(n => { if (n.namespaceURI === NS) n.removeAttribute('style'); });
  dedupeImages(c);
  if (!compact) {
    c.setAttribute('data-wb2', VERSION); c.setAttribute('data-fmt', pageFmt);
    if (mb.length) c.setAttribute('data-breaks', mb.join(','));
    const bg = mk('rect', { width: '100%', height: '100%', fill: '#fff', class: 'bg' });
    c.insertBefore(bg, c.firstChild);
  } else {
    const cls = new Map(); let css = '';
    c.querySelectorAll('[data-pts],[data-w],[data-txt],[data-s],[data-c],[data-tw],[data-hl],[data-b],[data-bw],[data-oy],[data-oh]').forEach(n => {
      ['data-pts', 'data-w', 'data-txt', 'data-s', 'data-c', 'data-tw', 'data-hl', 'data-b', 'data-bw', 'data-oy', 'data-oh'].forEach(a => n.removeAttribute(a));
    });
    c.querySelectorAll('path.s').forEach(n => {
      const f = n.getAttribute('fill');
      if (!cls.has(f)) { const k = 'c' + cls.size; cls.set(f, k); css += `.${k}{fill:${f}}`; }
      n.removeAttribute('fill'); n.setAttribute('class', cls.get(f));
    });
    c.querySelectorAll('.t,.i,.h').forEach(n => n.removeAttribute('class'));
    c.querySelectorAll('g[id]').forEach(g => g.removeAttribute('id'));
    if (css) { const st = mk('style'); st.textContent = css; c.insertBefore(st, c.firstChild); }
    const bg = mk('rect', { width: '100%', height: '100%', fill: '#fff' });
    c.insertBefore(bg, c.firstChild);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(c);
}

function parseBoard(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error('Keine gültige SVG-Datei');
  if (!root.hasAttribute('data-wb2')) return null;              // fremde SVG
  const vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const w = vb[2] || +root.getAttribute('width') || 1200, h = vb[3] || +root.getAttribute('height') || 800;
  const out = [];
  const num = (n, a, d = 0) => { const v = parseFloat(n.getAttribute(a)); return isFinite(v) ? v : d; };
  const shared = new Map();
  for (const n of root.querySelectorAll('#ink > *, #txt > *')) {
    const cl = n.getAttribute('class');
    if (cl === 's') {
      const pts = (n.getAttribute('data-pts') || '').trim().split(/\s+/).map(s => s.split(',').map(Number)).filter(q => q.length === 3 && q.every(isFinite));
      if (pts.length) { const st = { id: nid(), t: 's', pts, c: n.getAttribute('fill') || '#000000', w: num(n, 'data-w', 3) };
        if (n.getAttribute('data-hl') === '1') st.hl = 1; out.push(st); }
    } else if (cl === 'i') {
      let href = n.getAttribute('href') || n.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '';
      if (href[0] === '#') { if (!shared.has(href)) shared.set(href, sharedImageHref(root, href)); href = shared.get(href); }
      if (/^data:image\//.test(href)) out.push({ id: nid(), t: 'i', x: num(n, 'x'), y: num(n, 'y'), w: num(n, 'width', 100), h: num(n, 'height', 100), href });
    } else if (cl === 'h') {                                     // v9.5: HTML-Abschnitt (HTML-Text über das Live-Dokument zurückgewinnen)
      const inner = n.firstElementChild && n.firstElementChild.firstElementChild;
      if (inner) {
        const tmp = document.createElement('div');
        for (const ch of [...inner.childNodes]) tmp.appendChild(document.importNode(ch, true));
        out.push({ id: nid(), t: 'h', x: num(n, 'x'), y: num(n, 'y'), w: num(n, 'width', 100), h: num(n, 'height', 100),
          bw: num(n, 'data-bw', 730), oy: num(n, 'data-oy'), oh: num(n, 'data-oh', 100), html: tmp.innerHTML });
      }
    } else if (cl === 't') {
      const t = { id: nid(), t: 't', x: num(n, 'x'), y: num(n, 'y'), s: num(n, 'data-s', 28), c: n.getAttribute('data-c') || '#000000', txt: n.getAttribute('data-txt') || '' };
      const tw = num(n, 'data-tw', 0); if (tw > 0) t.tw = tw;
      if (n.getAttribute('data-b') === '1') t.b = 1;
      out.push(t);
    }
  }
  const breaks = (root.getAttribute('data-breaks') || '').split(',').map(Number).filter(v => isFinite(v) && v > 0);
  return { els: out, W: w, H: h, fmt: root.getAttribute('data-fmt'), breaks };
}

// ---- Fremde SVG (z. B. von Claude erzeugte Tafelbilder) als echte Board-Elemente übernehmen:
// Linien/Pfade/Formen -> Striche, <text> -> Textfelder (mit $…$-Formeln), eingebettete Bilder -> Bilder.
function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
      if (d > md) { md = d; mi = i; }
    }
    if (md > eps) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function cssColor(c, fallback) {
  if (!c || c === 'none' || c.startsWith('url')) return null;
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const v = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
    if (v.length > 3 && v[3] === 0) return null;
    return '#' + v.slice(0, 3).map(x => Math.round(x).toString(16).padStart(2, '0')).join('');
  }
  return c || fallback;
}
function importVectorSVG(text, name) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const src = doc.documentElement;
  if (!src || src.nodeName !== 'svg' || doc.querySelector('parsererror')) return false;
  // Sicherheit: aktive Inhalte entfernen, bevor die SVG zum Vermessen in die Seite kommt
  src.querySelectorAll('script,foreignObject,iframe,audio,video,animate,set,animateTransform,animateMotion').forEach(n => n.remove());
  src.querySelectorAll('*').forEach(n => { for (const a of [...n.attributes]) if (/^on/i.test(a.name)) n.removeAttribute(a.name); });
  const vb = (src.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const vw = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(src.getAttribute('width')) || 800;
  const vh = vb.length === 4 && vb[3] > 0 ? vb[3] : parseFloat(src.getAttribute('height')) || 600;
  const vx = vb.length === 4 ? vb[0] : 0, vy = vb.length === 4 ? vb[1] : 0;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;opacity:0;pointer-events:none';
  const tmp = document.importNode(src, true);
  tmp.setAttribute('width', vw); tmp.setAttribute('height', vh); tmp.setAttribute('viewBox', `${vx} ${vy} ${vw} ${vh}`);
  host.appendChild(tmp); document.body.appendChild(host);
  try {
    const empty = !els.length;
    const fit = empty ? (W - 40) / vw : Math.min(1, (W * .9) / vw);
    const v = viewRect();
    const ox = empty ? 20 : Math.max(10, (W - vw * fit) / 2), oy = empty ? 20 : (textAt().y);
    const rootInv = tmp.getScreenCTM().inverse();
    const toBoard = (el, x, y) => {      // Elementkoordinaten -> Board
      const m = rootInv.multiply(el.getScreenCTM());
      const px = m.a * x + m.c * y + m.e - vx, py = m.b * x + m.d * y + m.f - vy;
      return [ox + px * fit, oy + py * fit];
    };
    const scaleOf = el => { const m = rootInv.multiply(el.getScreenCTM()); return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) * fit; };
    const skip = el => el.closest('defs,clipPath,mask,marker,pattern,symbol') ||
      getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden';
    const out = [];
    for (const el of tmp.querySelectorAll('path,line,polyline,polygon,rect,circle,ellipse')) {
      if (skip(el)) continue;
      const cs = getComputedStyle(el);
      let c = cssColor(cs.stroke), w = parseFloat(cs.strokeWidth) || 1;
      if (!c || w <= 0) { c = cssColor(cs.fill); w = 1; }          // nur Fläche: Umriss übernehmen
      if (!c || (c.toLowerCase() === '#ffffff' && !cssColor(cs.stroke))) continue;   // weiße Hintergrundflächen weglassen
      const sc = scaleOf(el), sw = r2(Math.max(.4, w * sc));
      const tag = el.tagName.toLowerCase();
      let runs = [];
      const P = (x, y) => toBoard(el, x, y);
      const num = a => parseFloat(el.getAttribute(a)) || 0;
      if (tag === 'line') runs = [[P(num('x1'), num('y1')), P(num('x2'), num('y2'))]];
      else if (tag === 'polyline' || tag === 'polygon') {
        const q = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
        const r = []; for (let i = 0; i + 1 < q.length; i += 2) r.push(P(q[i], q[i + 1]));
        if (tag === 'polygon' && r.length) r.push(r[0]);
        runs = [r];
      } else if (tag === 'rect' && !num('rx') && !num('ry')) {
        const x = num('x'), y = num('y'), rw = num('width'), rh = num('height');
        runs = [[P(x, y), P(x + rw, y), P(x + rw, y + rh), P(x, y + rh), P(x, y)]];
      } else {
        const len = el.getTotalLength ? el.getTotalLength() : 0;
        if (!len) continue;
        const n = Math.min(6000, Math.max(8, Math.ceil(len / (0.75 / Math.max(sc, .05)))));
        const step = len / n;
        let cur = [], prev = null;
        for (let i = 0; i <= n; i++) {
          const p = el.getPointAtLength(i * step);
          if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) > step * 2.5) { if (cur.length) runs.push(cur); cur = []; }  // neuer Teilpfad (M)
          cur.push(P(p.x, p.y)); prev = p;
        }
        if (cur.length) runs.push(cur);
      }
      for (const r of runs) {
        const pts = rdp(r, .25).map(q => [r1(q[0]), r1(q[1]), .5]);
        if (pts.length) out.push({ id: nid(), t: 's', pts, c, w: sw });
      }
    }
    for (const el of tmp.querySelectorAll('image')) {
      if (skip(el)) continue;
      const href = el.getAttribute('href') || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '';
      if (!/^data:image\/(png|jpe?g|gif|webp)/.test(href)) continue;
      const b = el.getBBox(), a = toBoard(el, b.x, b.y), z = toBoard(el, b.x + b.width, b.y + b.height);
      out.push({ id: nid(), t: 'i', x: r1(Math.min(a[0], z[0])), y: r1(Math.min(a[1], z[1])), w: r1(Math.abs(z[0] - a[0])), h: r1(Math.abs(z[1] - a[1])), href });
    }
    for (const el of tmp.querySelectorAll('use')) {           // v9.0: mehrfach verwendete Bilder (z. B. aus „Export klein“)
      if (skip(el)) continue;
      const ref = el.getAttribute('href') || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '';
      if (ref[0] !== '#') continue;
      const href = sharedImageHref(tmp, ref);
      if (!/^data:image\/(png|jpe?g|gif|webp)/.test(href)) continue;
      const b = el.getBBox(), a = toBoard(el, b.x, b.y), z = toBoard(el, b.x + b.width, b.y + b.height);
      out.push({ id: nid(), t: 'i', x: r1(Math.min(a[0], z[0])), y: r1(Math.min(a[1], z[1])), w: r1(Math.abs(z[0] - a[0])), h: r1(Math.abs(z[1] - a[1])), href });
    }
    for (const el of tmp.querySelectorAll('text')) {
      if (skip(el)) continue;
      const tsp = [...el.querySelectorAll('tspan')].filter(t => t.hasAttribute('x') || t.hasAttribute('dy') || t.hasAttribute('y'));
      const txt = (tsp.length > 1 ? tsp.map(t => t.textContent.trim()) : [el.textContent.trim()]).join('\n');
      if (!txt) continue;
      const cs = getComputedStyle(el), b = el.getBBox(), a = toBoard(el, b.x, b.y);
      const size = r1(Math.max(6, parseFloat(cs.fontSize) * scaleOf(el)));
      out.push({ id: nid(), t: 't', x: r1(a[0]), y: r1(a[1]), s: size, c: cssColor(cs.fill, '#000000') || '#000000', txt });
    }
    if (!out.length) return false;
    // Texte nach oben in der Ebene; Höhe der Fläche anpassen
    const bottom = oy + vh * fit;
    if (editing) commitEdit();
    if (empty) {
      commitChange(snapshot());
      els = out; sel.clear(); H = Math.max(H, Math.ceil(bottom + 40)); fileName = null; fileHandle = null;
      cont.scrollTop = 0; applySize(); render(); setDirty(true);
      resetPen();
      toast(`Tafelbild übernommen: ${out.length} Elemente (bearbeitbar)`, 2500);
    } else {
      insertAndSelect(out);
      toast(`SVG als ${out.length} bearbeitbare Elemente eingefügt`, 2500);
    }
    return true;
  } finally { host.remove(); }
}

function loadText(text, name, handle, mod, reload) {   // reload: Datei wurde außerhalb geändert, im selben Board ersetzen
  let b;
  try { b = parseBoard(text); } catch (err) { return toast(err.message); }
  if (!b) { // fremde SVG -> in bearbeitbare Striche/Texte umwandeln
    try { if (importVectorSVG(text, name)) return; } catch (err) { console.warn(err); }
    const href = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(text)));
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth || 400, h = img.naturalHeight || 300; const f = Math.min(1, W * .6 / w); w *= f; h *= f;
      const p = textAt(); insertAndSelect([{ id: nid(), t: 'i', x: r1(p.x), y: r1(p.y), w: r1(w), h: r1(h), href }]);
      toast('Fremde SVG als Bild eingefügt');
    };
    img.src = href; return;
  }
  if (isRemote()) {                                   // v10.6: Boards verwaltet das Hauptfenster
    const m = { tb: 1, type: 'open', text, name, mod };
    try { peer.postMessage({ ...m, handle }, '*'); } catch (e) { post(m); }
    return;
  }
  if (editing) commitEdit();
  if (reload) commitChange(snapshot()); else if (!roomForNew()) return;
  els = b.els; W = b.W; H = b.H; sel.clear(); mb = b.breaks || []; breakCache = null;
  if (b.fmt === 'portrait' || b.fmt === 'landscape') { pageFmt = b.fmt; setPageStyle(); syncPanel(); }
  fileName = name || null; fileHandle = handle || null; fileMod = mod || 0;
  cont.scrollTop = 0; applySize(); render(); setDirty(false);
  resetPen(); syncBoard();
  toast((reload ? 'Neu geladen: ' : 'Geladen: ') + (name || 'Backup'));
}
// v10.6: schon geöffnete Datei nicht doppelt öffnen, sondern dorthin wechseln
async function openHandle(h) {
  const f = await h.getFile(), text = await f.text();
  if (!isRemote()) for (const b of [...boards]) {
    const bh = live(b).fileHandle;
    if (!bh || !bh.isSameEntry || !await bh.isSameEntry(h).catch(() => false)) continue;
    if (!switchTo(b.id)) return;
    fileHandle = h;
    if (!dirty && fileMod && f.lastModified !== fileMod) loadText(text, f.name, h, f.lastModified, true);
    else toast(`„${boardLabel(b)}“ ist schon geöffnet`);
    return;
  }
  loadText(text, f.name, h, f.lastModified);
}
async function openHandles(hs) {
  for (const h of hs) try { await openHandle(h); } catch (err) { toast('Datei konnte nicht geöffnet werden'); }
}

const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
function download(data, name) {
  const url = URL.createObjectURL(new Blob([data], { type: 'image/svg+xml' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const kb = n => (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';

// v10.3: „Speichern“ schreibt ohne Rückfrage in die bekannte Datei, „Speichern unter“ fragt immer nach.
// Ohne Dateizugriff (Firefox, Android, …) wird heruntergeladen: „Speichern“ nimmt dann still den bekannten
// Namen, „Speichern unter“ (und das erste Speichern) fragt nach einem Dateinamen.
function askFileName(def) {
  const r = prompt('Dateiname:', def.replace(/\.svg$/i, ''));
  if (r === null) return null;
  const n = r.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\.svg$/i, '');
  return n ? n + '.svg' : null;
}
async function canWrite(h) {
  if (!h.queryPermission) return true;
  const o = { mode: 'readwrite' };
  if (await h.queryPermission(o) === 'granted') return true;
  return await h.requestPermission(o) === 'granted';
}
async function save(as) {
  const data = serialize(false), b = cur, snap = els;   // v10.6: gehört zu diesem Board, auch wenn inzwischen gewechselt wird
  const suggested = fileName || `terbiboard_${stamp()}.svg`;
  const done = (name, h, mod) => {
    if (b === cur) { fileName = name; fileHandle = h; fileMod = mod; setDirty(els !== snap); }
    else { Object.assign(b, { fileName: name, fileHandle: h, fileMod: mod, dirty: b.els !== snap }); renderBoards(); schedulePersist(); }
  };
  if (window.showSaveFilePicker) {
    try {
      let h = fileHandle;
      if (h && !as && !(await canWrite(h))) h = null;   // z. B. per Drag & Drop geöffnet
      if (!h || as) h = await showSaveFilePicker({ suggestedName: suggested, types: [{ description: 'TERBiBOARD (SVG)', accept: { 'image/svg+xml': ['.svg'] } }] });
      const w = await h.createWritable(); await w.write(data); await w.close();
      let mod = 0; try { mod = (await h.getFile()).lastModified; } catch (e) {}
      done(h.name, h, mod); toast(`Gespeichert: ${h.name} (${kb(data.length)})`); return;
    } catch (err) { if (err.name === 'AbortError') return; }
  }
  let name = suggested;
  if (as || !live(b).fileName) { name = askFileName(suggested); if (!name) return; }
  download(data, name); done(name, null, 0); toast(`Heruntergeladen: ${name} (${kb(data.length)})`);
}
function exportCompact() {
  sel.clear(); drawUi();
  const data = serialize(true), name = (fileName || `terbiboard_${stamp()}.svg`).replace(/\.svg$/i, '') + '_klein.svg';
  download(data, name);
  toast(`Export klein: ${kb(new Blob([data]).size)} (nicht weiterbearbeitbar)`, 3000);
}
async function openFile() {
  if (window.showOpenFilePicker) {
    try {
      const hs = await showOpenFilePicker({ multiple: true, types: [{ description: 'TERBiBOARD (SVG)', accept: { 'image/svg+xml': ['.svg'] } }] });
      await openHandles(hs); return;
    } catch (err) { if (err.name === 'AbortError') return; }
  }
  $('svgInput').click();
}
$('svgInput').addEventListener('change', async e => { const fs = [...e.target.files]; e.target.value = ''; for (const f of fs) loadText(await f.text(), f.name, null); });
$('imgInput').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) insertImageFile(f).catch(() => toast('Bild konnte nicht geladen werden')); });

// Drag & Drop von Dateien
cont.addEventListener('dragover', e => e.preventDefault());
cont.addEventListener('drop', async e => {
  e.preventDefault();
  const f = e.dataTransfer.files[0];
  const files = [...e.dataTransfer.files];                      // v10.3: Handles sofort anfordern (nur während des Events möglich)
  const hP = [...(e.dataTransfer.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFileSystemHandle ? i.getAsFileSystemHandle().catch(() => null) : null);
  if (f && [...e.dataTransfer.files].some(isHtmlFile)) { importHtmlFiles(e.dataTransfer.files); return; }   // v9.5
  if (f) {
    if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') { openPdf(f); return; }
    if (/\.svg$/i.test(f.name)) {                                // v10.6: auch mehrere auf einmal
      for (const [i, g] of files.entries()) {
        if (!/\.svg$/i.test(g.name)) continue;
        const h = await hP[i];
        if (h && h.kind === 'file') await openHandles([h]); else loadText(await g.text(), g.name, null);
      }
    }
    else if (f.type.startsWith('image/')) { lastPointer = toLogical(e); insertImageFile(f); }
    return;
  }
  const txt = e.dataTransfer.getData('text/plain'); if (txt) insertText(txt, toLogical(e));
});

// ===================================================================== Backups
const BK = 'wb2.backups';
function readBackups() { try { return JSON.parse(localStorage.getItem(BK) || '[]'); } catch (e) { return []; } }
function dropBackup(list) {                 // v10.6: zuerst alte Stände, das neueste Backup jedes Boards möglichst behalten
  for (let i = list.length - 1; i > 0; i--) if (list.findIndex(b => b.bid === list[i].bid) < i) { list.splice(i, 1); return; }
  list.pop();
}
function backup(manual) {
  if (IS_MIRROR) { if (manual) toast('Backups legt das Hauptfenster an'); return; }
  if (!els.length) { if (manual) toast('Leeres TERBiBOARD – kein Backup nötig'); return; }
  if (!manual && !editing && (!dirty || cur.bkEls === els)) return;
  const data = serialize(false), list = readBackups(), last = list.find(b => b.bid === cur.id);
  if (!manual && last && last.svg === data) { cur.bkEls = els; return; }
  list.unshift({ t: Date.now(), name: fileName, bid: cur.id, svg: data });
  while (list.length > 12) dropBackup(list);
  while (list.length) {
    try { localStorage.setItem(BK, JSON.stringify(list)); cur.bkEls = els; if (manual) toast('Backup angelegt'); return; }
    catch (e) { dropBackup(list); }
  }
  if (manual) toast('Backup fehlgeschlagen (Speicher voll)');
}
function showBackups() {
  const box = $('backupList'); box.textContent = '';
  const list = readBackups();
  if (!list.length) box.textContent = 'Noch keine Backups vorhanden.';
  list.forEach(b => {
    const btn = document.createElement('button'), d = new Date(b.t);
    btn.textContent = d.toLocaleDateString('de-DE') + ' ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + (b.name ? ' · ' + b.name : '') + ' · ' + kb(b.svg.length);
    btn.addEventListener('click', () => { closeDialogs(); const old = cur; loadText(b.svg, b.name, null); if (cur !== old || els.length) setDirty(true); });
    box.appendChild(btn);
  });
  openDialog('dlgBackup');
}
var backupDue = false;                     // v9.9: Auto-Backup nie während der Texteingabe (serialize() würde das Textfeld schließen)
setInterval(() => { if (editing) backupDue = true; else backup(false); }, 120000);
document.addEventListener('visibilitychange', () => { if (document.hidden && dirty) backup(false); });
window.addEventListener('beforeunload', e => { post({ type: 'bye' }); if (IS_MIRROR) return; if (dirty) backup(false); persistNow(); if (!quitting && anyDirty()) { e.preventDefault(); e.returnValue = ''; } });

// ===================================================================== Offene Boards merken (v10.6)
// IndexedDB statt localStorage: mehr Platz, kein Umweg über SVG, Dateizugriff bleibt erhalten.
// Jedes Fenster hat eine Sitzung (SID) und hält dazu eine Web-Lock. Boards, deren Fenster nicht mehr lebt,
// übernimmt das nächste startende Fenster. Der Rückgängig-Verlauf wird nicht gemerkt.
const SID = newBid(), LOCK = 'terbiboard-sitzung-';
var db = null, quitting = false, saveT = 0, saveSince = 0, savedIds = new Set(), restoring = false;
const reqP = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function openDb() {
  const r = indexedDB.open('terbiboard', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('boards', { keyPath: 'id' }); r.result.createObjectStore('sitzungen', { keyPath: 'sid' }); };
  return reqP(r);
}
function schedulePersist() {                // nach kurzer Schreibpause, spätestens nach 15 s
  if (!db || restoring) return;
  if (!saveSince) saveSince = Date.now();
  clearTimeout(saveT);
  saveT = setTimeout(() => { if (drag && Date.now() - saveSince < 60000) schedulePersist(); else persistNow(); }, Date.now() - saveSince > 15000 ? 0 : 1500);
}
function persistNow() {
  if (!db || restoring) return;
  clearTimeout(saveT); saveSince = 0;
  try {
    const tx = db.transaction(['boards', 'sitzungen'], 'readwrite'), st = tx.objectStore('boards'), ids = new Set(), view = {};
    for (const b of boards) {
      const l = live(b);
      if (!l.els.length && !l.fileName) continue;                 // leere Boards nicht merken
      ids.add(b.id); view[b.id] = b === cur ? cont.scrollTop / scale() : b.y;
      const k = b.saved;                                          // nur geänderte Boards schreiben
      if (k && k.els === l.els && k.mb === l.mb && k.H === l.H && k.fmt === l.fmt && k.dirty === l.dirty && k.fileName === l.fileName && k.fileHandle === l.fileHandle) continue;
      const r = { id: b.id, sid: SID, no: b.no, els: l.els, W: l.W, H: l.H, mb: l.mb, fmt: l.fmt, dirty: !!l.dirty, fileName: l.fileName, fileMod: l.fileMod };
      try { st.put({ ...r, fileHandle: l.fileHandle }); } catch (e) { st.put(r); }   // Dateizugriff nicht speicherbar
      b.saved = l === b ? { ...b, saved: null, undo: null, redo: null } : l;
    }
    for (const id of savedIds) if (!ids.has(id)) st.delete(id);
    savedIds = ids;
    tx.objectStore('sitzungen').put({ sid: SID, t: Date.now(), order: [...ids], active: cur.id, view });
    tx.onabort = () => { for (const b of boards) b.saved = null; toast('Offene Boards konnten nicht gemerkt werden – bitte speichern', 3500); };
  } catch (e) { console.warn(e); }
}
async function restoreBoards() {
  if (IS_MIRROR || !window.indexedDB || !navigator.locks) return;
  let old = null; try { old = sessionStorage.getItem('wb2.sid'); sessionStorage.setItem('wb2.sid', SID); } catch (e) {}
  const con = await openDb();
  navigator.locks.request(LOCK + SID, () => new Promise(() => {})).catch(() => {});   // bis zum Schließen gehalten
  await navigator.locks.request('terbiboard-uebernahme', async () => {
    const alive = async () => new Set((await navigator.locks.query()).held.map(l => l.name));
    let held = await alive();
    for (let i = 0; i < 8 && old && held.has(LOCK + old); i++) { await new Promise(r => setTimeout(r, 100)); held = await alive(); }   // Neuladen: alte Seite endet gerade
    const rd = con.transaction(['boards', 'sitzungen']), [recs, ses] = await Promise.all([reqP(rd.objectStore('boards').getAll()), reqP(rd.objectStore('sitzungen').getAll())]);
    const dead = ses.filter(s => !held.has(LOCK + s.sid)).sort((a, b) => a.t - b.t), got = [];
    let act = null;
    for (const s of dead) for (const id of s.order) {
      const r = recs.find(x => x.id === id && x.sid === s.sid);
      if (!r || !Array.isArray(r.els)) continue;
      const b = { ...r, fileHandle: r.fileHandle || null, undo: [], redo: [], x: 0, y: (s.view && s.view[id]) || 0 };
      got.push(b); if (id === s.active) act = b;
    }
    db = con;
    const tx = con.transaction('sitzungen', 'readwrite'); dead.forEach(s => tx.objectStore('sitzungen').delete(s.sid));
    if (!got.length) return;
    const names = new Set();                                      // „Unbenannt“-Nummern eindeutig halten
    for (const b of got) if (!b.fileName) { while (names.has(b.no)) b.no++; names.add(b.no); }
    savedIds = new Set(got.map(b => b.id));
    if (editing) commitEdit();
    if (isPristine()) { boards = got; enterBoard(act || got[got.length - 1]); }
    else { while (names.has(cur.no)) cur.no++; boards = [...got, ...boards]; listSig = ''; setDirty(dirty); }   // schon losgeschrieben: dabei bleiben
    persistNow();
    toast(got.length > 1 ? `${got.length} Boards wiederhergestellt` : `Wiederhergestellt: ${boardLabel(got[0])}`, 2000);
  });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) persistNow(); });
window.addEventListener('pagehide', persistNow);

// ===================================================================== Dialoge & Rechner
const DLG_FOCUS = { dlgCalc: 'calcIn', dlgRand: 'randGo', dlgGroups: 'grpGo', dlgTimer: 'tmrStart' };   // v10.0
const DLG_KEEP = ['dlgCalc', 'dlgRand', 'dlgGroups', 'dlgTimer'];   // bleiben beim Schreiben auf dem Board offen
function openDialog(id) { const d = $(id); d.classList.add('open'); const f = DLG_FOCUS[id]; if (f) setTimeout(() => $(f).focus(), 0); }
function toggleDialog(id, opener) { const d = $(id); if (d.classList.contains('open')) d.classList.remove('open'); else (opener || (() => openDialog(id)))(); }
function closeDialogs(onlyHelp) {
  let any = false;
  document.querySelectorAll('.dlg.open').forEach(d => { if (!onlyHelp || !DLG_KEEP.includes(d.id)) { d.classList.remove('open'); any = true; } });
  return any;
}
document.querySelectorAll('.dlg').forEach(d => {
  d.querySelector('.x').addEventListener('click', () => d.classList.remove('open'));
  const head = d.querySelector('.dlg-head');
  head.addEventListener('pointerdown', e => {
    if (e.target.closest('.x')) return;
    const r = d.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const mv = ev => { d.style.left = (ev.clientX - ox) + 'px'; d.style.top = (ev.clientY - oy) + 'px'; d.style.transform = 'none'; };
    const up = () => { head.removeEventListener('pointermove', mv); head.removeEventListener('pointerup', up); };
    head.addEventListener('pointermove', mv); head.addEventListener('pointerup', up);
  });
});
let calcResult = null;
function runCalc() {
  const code = $('calcIn').value, out = $('calcOut');
  try {
    // eslint-disable-next-line no-new-func
    const v = Function('__c', 'with (Math) { return eval(__c); }')(code);
    calcResult = typeof v === 'number' ? String(+v.toPrecision(12)) : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    out.textContent = calcResult; out.style.color = '';
  } catch (err) { calcResult = null; out.textContent = err.message; out.style.color = '#b00'; }
}
$('calcRun').addEventListener('click', runCalc);
$('calcInsert').addEventListener('click', () => { if (calcResult === null) runCalc(); if (calcResult !== null) insertText(calcResult); });
$('calcIn').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runCalc(); } });

// ===================================================================== v10.0: Zufallszahl, Gruppen, Timer
const RND_MAX = 40;
function rndInt(n) {                                  // gleichverteilt 0 … n-1 (crypto, ohne Modulo-Verzerrung)
  if (window.crypto && crypto.getRandomValues) {
    const a = new Uint32Array(1), lim = Math.floor(4294967296 / n) * n; let v;
    do { crypto.getRandomValues(a); v = a[0]; } while (v >= lim);
    return v % n;
  }
  return Math.floor(Math.random() * n);
}
function shuffleArr(a) { for (let i = a.length - 1; i > 0; i--) { const j = rndInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function clampInt(el, lo, hi, def, write = true) {
  let v = parseInt(el.value, 10); if (!Number.isFinite(v)) v = def;
  v = Math.min(hi, Math.max(lo, v)); if (write) el.value = v; return v;
}
function lsGet(k, d) { try { const v = localStorage.getItem('terbiboard.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem('terbiboard.' + k, JSON.stringify(v)); } catch (e) { /* egal */ } }

// ---- v10.1: Namenslisten (gemeinsam für Zufallswahl und Gruppen) – nur im Browser gespeichert, nie im Board
const nl = { data: lsGet('names', { lists: [], cur: '' }), absent: new Set(), fold: !!lsGet('namesFold', false),
             editIn: null, editOrig: null, delArm: 0, fileTool: 'rand', fileNote: '' };
if (!nl.data || !Array.isArray(nl.data.lists)) nl.data = { lists: [], cur: '' };
const NL_TOOLS = { rand: 'dlgRand', grp: 'dlgGroups' }, NL_BOX = { rand: 'nlRand', grp: 'nlGrp' };
function nlStore() { lsSet('names', nl.data); }
function nlCur() { return nl.data.lists.find(l => l.name === nl.data.cur) || nl.data.lists[0] || null; }
function nlPresent() { const l = nlCur(); return l ? l.items.filter(n => !nl.absent.has(n)) : []; }
function nlMode(tool) { return $(NL_TOOLS[tool]).classList.contains('names-mode'); }
function nlEsc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
// Text (.txt/.md oder eingetippt) -> Namen: ein Name pro Zeile, Markdown-Beiwerk wird entfernt
function nlParse(text) {
  let lines = String(text).replace(/^﻿/, '').split(/\r\n?|\n/);
  if (lines.length && lines[0].trim() === '---') {                   // YAML-Kopf überspringen
    const e = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (e > 0) lines = lines.slice(e + 1);
  }
  const items = [], seen = new Set(), sep = s => /^\|?[\s:|-]+\|?$/.test(s) && s.includes('-');
  let dup = 0, long = 0, fence = false, cmt = false;
  for (let i = 0; i < lines.length; i++) {
    let s = lines[i].trim();
    if (/^(```|~~~)/.test(s)) { fence = !fence; continue; }
    if (fence) continue;
    if (cmt) { if (s.includes('-->')) cmt = false; continue; }
    if (s.startsWith('<!--')) { if (!s.includes('-->')) cmt = true; continue; }
    if (!s || /^#{1,6}(\s|$)/.test(s) || /^([-*_]\s*){3,}$/.test(s) || s.startsWith('>')) continue;
    if (s.startsWith('|')) {                                          // Tabelle: Kopf- und Trennzeile weg, erste Textspalte
      if (sep(s) || sep((lines[i + 1] || '').trim())) continue;
      s = s.split('|').map(c => c.trim()).find(c => c && !/^\d+[.)]?$/.test(c)) || '';
    }
    s = s.replace(/^([-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s*/, '')
         .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, a, b) => b || a).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
         .replace(/\*\*|__|`/g, '').replace(/^[*_]+|[*_]+$/g, '').trim();
    if (!s) continue;
    if (s.length > 60) { long++; continue; }
    const k = s.toLocaleLowerCase('de');
    if (seen.has(k)) { dup++; continue; }
    seen.add(k); items.push(s);
  }
  return { items, dup, long };
}
function nlRender(tool) {
  const box = $(NL_BOX[tool]), l = nlCur(), grid = box.querySelector('.nl-grid'), top = grid ? grid.scrollTop : 0;
  box.classList.toggle('editing', nl.editIn === tool);
  let h = '<div class="row nl-bar"><select class="nl-sel" title="Namensliste wählen">'
    + (l ? '' : '<option value="-" disabled selected>– keine Liste –</option>')
    + nl.data.lists.map(x => `<option value="${nlEsc(x.name)}"${x === l ? ' selected' : ''}>${nlEsc(x.name)} (${x.items.length})</option>`).join('')
    + '<option value="">+ Neue Liste …</option></select>'
    + (l ? '<button data-a="edit">Bearbeiten</button>' : '') + '<button data-a="file">Aus Datei …</button>'
    + (l ? '<button data-a="txt" title="Liste als Textdatei speichern (für andere Geräte)">Als .txt sichern</button><button data-a="del">Löschen</button>' : '')
    + '</div>';
  if (!l) h += '<p class="small">Noch keine Namensliste. Über „+ Neue Liste …“ Namen eintippen oder einfügen, oder mit „Aus Datei …“ eine .txt- oder .md-Datei laden.</p>';
  else {
    const pres = l.items.filter(n => !nl.absent.has(n)).length;
    h += `<div class="nl-head"><button data-a="fold" class="nl-fold" title="Namen ein-/ausklappen">${nl.fold ? '▸' : '▾'} Anwesend: <b>${pres}</b> von ${l.items.length}</button>`
      + '<span class="nl-allnone"><button data-a="all">Alle</button><button data-a="none">Keine</button></span></div>';
    if (!nl.fold) h += '<div class="nl-grid">' + l.items.map((n, i) => { const off = nl.absent.has(n);
      return `<label class="${off ? 'off' : ''}"><input type="checkbox" data-i="${i}"${off ? '' : ' checked'}><span title="${nlEsc(n)}">${nlEsc(n)}</span></label>`; }).join('') + '</div>';
  }
  box.innerHTML = h;
  const g2 = box.querySelector('.nl-grid'); if (g2) g2.scrollTop = top;
}
function nlRenderAll() { nlRender('rand'); nlRender('grp'); }
function nlChanged(newList) {
  if (newList) { nl.absent.clear(); rnd.nDrawn = []; $('grpOut').innerHTML = ''; grpText = ''; }
  nlRenderAll();
  if (nlMode('rand')) rndInfo();
  if (nlMode('grp')) grpCheck();
}
function nlSetMode(tool, names) {
  const d = $(NL_TOOLS[tool]);
  if (!names && nl.editIn === tool) nlEditClose();
  d.classList.toggle('names-mode', names);
  d.querySelectorAll('.seg button').forEach(b => b.classList.toggle('active', (b.dataset.m === 'names') === names));
  const m = lsGet('namesMode', {}); m[tool] = names; lsSet('namesMode', m);
  nlRender(tool);
  if (tool === 'rand') { rndReset(); rnd.last = null; $('randOut').textContent = '–'; $('randOut').classList.toggle('nm', names); }
  else { $('grpOut').innerHTML = ''; grpText = ''; grpCheck(); }
}
function nlEdit(tool, l, preset) {
  if (nl.editIn && nl.editIn !== tool) nlEditClose();
  nl.editIn = tool; nl.editOrig = l ? l.name : null;
  const src = preset || l;
  $('nlName').value = src ? src.name : '';
  $('nlText').value = src ? src.items.join('\n') : '';
  $(NL_BOX[tool]).insertAdjacentElement('afterend', $('nlEdit'));
  $('nlEdit').hidden = false; $(NL_TOOLS[tool]).classList.add('nl-editing');
  nlRender(tool); nlCount();
  setTimeout(() => (src ? $('nlText') : $('nlName')).focus(), 0);
}
function nlEditClose() {
  const t = nl.editIn; if (!t) return;
  nl.editIn = null; nl.editOrig = null; nl.fileNote = '';
  $(NL_TOOLS[t]).classList.remove('nl-editing'); $('nlEdit').hidden = true;
  nlRender(t);
}
function nlCount() {
  const r = nlParse($('nlText').value);
  $('nlCount').textContent = `${r.items.length} Name${r.items.length === 1 ? '' : 'n'} erkannt`
    + (r.dup ? ` · ${r.dup} doppelt (wird nur einmal übernommen)` : '') + (r.long ? ` · ${r.long} Zeile${r.long === 1 ? '' : 'n'} zu lang (über 60 Zeichen, wird übersprungen)` : '')
    + (nl.fileNote ? ' · ' + nl.fileNote : '');
}
function nlEditSave() {
  const name = $('nlName').value.trim().slice(0, 40), r = nlParse($('nlText').value);
  if (!name) { toast('Bitte einen Namen für die Liste eingeben'); $('nlName').focus(); return; }
  if (!r.items.length) { toast('Die Liste enthält keine Namen'); $('nlText').focus(); return; }
  const lists = nl.data.lists, old = nl.editOrig !== null ? lists.find(x => x.name === nl.editOrig) : null,
        clash = lists.find(x => x.name === name && x !== old);
  if (clash && old) { toast(`Es gibt schon eine Liste „${name}“ – bitte anderen Namen wählen`); $('nlName').focus(); return; }
  if (old) { old.name = name; old.items = r.items; toast(`Liste „${name}“ gespeichert`); }
  else if (clash) { clash.items = r.items; toast(`Liste „${name}“ aktualisiert`); }
  else { lists.push({ name, items: r.items }); toast(`Liste „${name}“ angelegt`); }
  nl.data.cur = name; nlStore();
  nlEditClose(); nlChanged(true);
}
function nlPickFile(tool) { nl.fileTool = tool; const f = $('nlFile'); f.value = ''; f.click(); }
$('nlFile').addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0]; if (!file) return;
  const buf = await file.arrayBuffer(); let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (err) { text = new TextDecoder('windows-1252').decode(buf); }
  const r = nlParse(text);
  if (!r.items.length) { toast('In der Datei wurden keine Namen gefunden'); return; }
  nl.fileNote = `aus „${file.name}“` + (r.dup ? `, ${r.dup} doppelte entfernt` : '') + (r.long ? `, ${r.long} lange Zeile${r.long === 1 ? '' : 'n'} übersprungen` : '');
  const base = file.name.replace(/\.(txt|md|markdown)$/i, '').replace(/_+/g, ' ').trim().slice(0, 40);
  if (nl.editIn) {                                                 // aus dem Eingabefeld heraus: nur die Namen ersetzen
    $('nlText').value = r.items.join('\n'); if (!$('nlName').value.trim()) $('nlName').value = base; nlCount();
  } else nlEdit(nl.fileTool, null, { name: base, items: r.items });
});
async function nlExport(l) {
  const data = '﻿' + l.items.join('\r\n') + '\r\n',
        name = 'namensliste_' + l.name.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_') + '.txt';
  if (window.showSaveFilePicker) {
    try {
      const h = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'Textdatei', accept: { 'text/plain': ['.txt'] } }] });
      const w = await h.createWritable(); await w.write(data); await w.close(); toast('Liste gesichert'); return;
    } catch (err) { if (err && err.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(new Blob([data], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function nlAction(tool, a, b) {
  const l = nlCur();
  if (a === 'file') return nlPickFile(tool);
  if (a === 'fold') { nl.fold = !nl.fold; lsSet('namesFold', nl.fold); return nlRenderAll(); }
  if (!l) return toast('Noch keine Namensliste');
  if (a === 'edit') return nlEdit(tool, l);
  if (a === 'all') { nl.absent.clear(); return nlChanged(false); }
  if (a === 'none') { l.items.forEach(n => nl.absent.add(n)); return nlChanged(false); }
  if (a === 'txt') return nlExport(l);
  if (a === 'del') {                                               // zweiter Klick innerhalb von 3 s löscht
    if (Date.now() - nl.delArm > 3000) {
      nl.delArm = Date.now(); b.textContent = 'Wirklich löschen?'; b.classList.add('warn');
      setTimeout(() => { if (b.isConnected) { b.textContent = 'Löschen'; b.classList.remove('warn'); } }, 3000);
      return;
    }
    nl.delArm = 0; nl.data.lists = nl.data.lists.filter(x => x !== l);
    nl.data.cur = nl.data.lists.length ? nl.data.lists[0].name : ''; nlStore();
    toast(`Liste „${l.name}“ gelöscht`); nlChanged(true);
  }
}
Object.keys(NL_BOX).forEach(tool => {
  const box = $(NL_BOX[tool]);
  box.addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('nl-sel')) {
      if (t.value === '') { nlEdit(tool, null); return; }
      nl.data.cur = t.value; nlStore(); nlChanged(true); return;
    }
    if (t.dataset.i !== undefined) {
      const l = nlCur(), n = l && l.items[+t.dataset.i]; if (n === undefined) return;
      if (t.checked) nl.absent.delete(n); else nl.absent.add(n);
      nlChanged(false);
    }
  });
  box.addEventListener('click', e => { const b = e.target.closest('button[data-a]'); if (b) nlAction(tool, b.dataset.a, b); });
});
document.querySelectorAll('.seg[data-tool]').forEach(s => s.addEventListener('click', e => {
  const b = e.target.closest('button[data-m]'); if (b) nlSetMode(s.dataset.tool, b.dataset.m === 'names');
}));
$('nlText').addEventListener('input', () => { nl.fileNote = ''; nlCount(); });
$('nlText').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); nlEditSave(); } });
$('nlName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('nlText').focus(); } });
$('nlSave').addEventListener('click', nlEditSave);
$('nlCancel').addEventListener('click', () => { nlEditClose(); nlRenderAll(); });
$('nlLoad').addEventListener('click', () => nlPickFile(nl.editIn || 'rand'));

// ---- Zufallswahl (W): Zahl 0–40 oder Name aus der Namensliste, wahlweise ohne Wiederholung
const rnd = { pool: null, key: '', drawn: [], last: null, rolling: false, nDrawn: [] };
(() => { const s = lsGet('rand', null); if (s) { $('randFrom').value = s.a; $('randTo').value = s.b; $('randNoRep').checked = !!s.nr; } })();
function rndRange() {
  let a = clampInt($('randFrom'), 0, RND_MAX, 1), b = clampInt($('randTo'), 0, RND_MAX, 25);
  if (a > b) { [a, b] = [b, a]; $('randFrom').value = a; $('randTo').value = b; }
  lsSet('rand', { a, b, nr: $('randNoRep').checked });
  return [a, b];
}
function rndInfo(note = '') {
  const info = $('randInfo');
  if (!$('randNoRep').checked) { info.textContent = note; return; }
  if (nlMode('rand')) {
    const p = nlPresent(), left = p.filter(n => !rnd.nDrawn.includes(n)).length;
    info.textContent = note + (rnd.nDrawn.length ? `Schon dran: ${rnd.nDrawn.join(', ')} · noch ${left} von ${p.length}`
                                                 : `Noch niemand gezogen (${p.length} im Topf)`);
    return;
  }
  const [a, b] = rndRange(), total = b - a + 1;
  info.textContent = note + (rnd.drawn.length ? `Gezogen: ${rnd.drawn.join(', ')} · noch ${total - rnd.drawn.length} von ${total}`
                                              : `Noch keine Zahl gezogen (${total} im Topf)`);
}
function rndReset() { rnd.pool = null; rnd.drawn = []; rnd.key = ''; rnd.nDrawn = []; rndInfo(); }
function rndDraw() {
  if (rnd.rolling) return;
  if (nlMode('rand')) { rndDrawName(); return; }
  const [a, b] = rndRange(), key = a + '-' + b;
  let v, note = '';
  if ($('randNoRep').checked) {
    if (rnd.key !== key) { rnd.key = key; rnd.pool = null; rnd.drawn = []; }
    if (!rnd.pool || !rnd.pool.length) {
      if (rnd.pool) note = 'Alle Zahlen waren dran – neue Runde. ';
      rnd.pool = []; for (let i = a; i <= b; i++) rnd.pool.push(i);
      rnd.drawn = [];
    }
    v = rnd.pool.splice(rndInt(rnd.pool.length), 1)[0]; rnd.drawn.push(v);
  } else v = a + rndInt(b - a + 1);
  const out = $('randOut'); let n = 0;                // kurzes „Würfeln“, dann die gezogene Zahl
  rnd.rolling = true; out.classList.add('rolling');
  const tick = () => {
    if (++n < 9 && b > a) { out.textContent = a + rndInt(b - a + 1); setTimeout(tick, 45); return; }
    out.textContent = v; out.classList.remove('rolling'); rnd.rolling = false; rnd.last = v; rndInfo(note);
  };
  tick();
}
function rndDrawName() {                              // v10.1: nur Anwesende; ohne Wiederholung -> „Schon dran“
  const p = nlPresent();
  if (!p.length) { toast(nlCur() ? 'Niemand ist als anwesend markiert' : 'Erst eine Namensliste anlegen'); return; }
  let v, note = '';
  if ($('randNoRep').checked) {
    let pool = p.filter(n => !rnd.nDrawn.includes(n));
    if (!pool.length) { note = 'Alle waren dran – neue Runde. '; rnd.nDrawn = []; pool = p.slice(); }
    v = pool[rndInt(pool.length)]; rnd.nDrawn.push(v);
  } else v = p[rndInt(p.length)];
  const out = $('randOut'); let n = 0;
  rnd.rolling = true; out.classList.add('rolling');
  const tick = () => {
    if (++n < 9 && p.length > 1) { out.textContent = p[rndInt(p.length)]; setTimeout(tick, 60); return; }
    out.textContent = v; out.classList.remove('rolling'); rnd.rolling = false; rnd.last = v; rndInfo(note);
  };
  tick();
}
$('randGo').addEventListener('click', rndDraw);
$('randReset').addEventListener('click', () => { rndReset(); rnd.last = null; $('randOut').textContent = '–'; });
$('randInsert').addEventListener('click', () => { if (rnd.last !== null) insertText(String(rnd.last)); else toast(nlMode('rand') ? 'Erst einen Namen ziehen' : 'Erst eine Zahl ziehen'); });
['randFrom', 'randTo'].forEach(id => {
  $(id).addEventListener('change', rndReset);
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); rndDraw(); } });
});
$('randNoRep').addEventListener('change', () => { rndRange(); rndReset(); });
rndInfo();

// ---- Gruppen bilden (Shift+G): Zahlen 1 … Kinderzahl oder anwesende Namen auf Gruppen fester Größe, Rest = Restgruppe
let grpText = '';
(() => { const s = lsGet('groups', null); if (s) { $('grpKids').value = s.n; $('grpCount').value = s.g; $('grpSize').value = s.s; } })();
function grpCheck(write = true) {
  const names = nlMode('grp'), info = $('grpInfo'), kids = clampInt($('grpKids'), 1, RND_MAX, 23, write && !names);
  const n = names ? nlPresent().length : kids, hi = Math.max(RND_MAX, n);
  const g = clampInt($('grpCount'), 1, hi, 4, write), s = clampInt($('grpSize'), 1, hi, 5, write), used = g * s;
  if (write) lsSet('groups', { n: kids, g, s });
  if (names && !n) {
    info.textContent = nlCur() ? 'Niemand ist als anwesend markiert.' : 'Erst eine Namensliste anlegen.';
    info.classList.add('err'); return null;
  }
  const who = names ? 'anwesend' : 'Kinder';
  if (used > n) {
    const mx = Math.floor(n / s), r = n - mx * s;
    info.textContent = mx < 1 ? `Nur ${n} ${who} – Gruppen à ${s} sind nicht möglich.`
      : `Nur ${n} ${who} – mit Gruppen à ${s} gehen höchstens ${mx} Gruppe${mx === 1 ? '' : 'n'}${r ? ` + Restgruppe (${r})` : ''}.`;
    info.classList.add('err'); return null;
  }
  info.classList.remove('err');
  info.textContent = (names ? `${n} anwesend · ` : '') + `${g} × ${s} = ${used}` + (n > used ? ` · Restgruppe: ${n - used}` : ' · keine Restgruppe');
  return { n, g, s, names };
}
function grpMake() {
  const v = grpCheck(), out = $('grpOut');
  grpText = ''; out.innerHTML = '';
  if (!v) return;
  const items = shuffleArr(v.names ? nlPresent().slice() : Array.from({ length: v.n }, (_, i) => i + 1)), rows = [],
        cmp = v.names ? (x, y) => x.localeCompare(y, 'de') : (x, y) => x - y;
  for (let i = 0; i < v.g; i++) rows.push([`Gruppe ${i + 1}`, items.slice(i * v.s, (i + 1) * v.s).sort(cmp), false]);
  const rest = items.slice(v.g * v.s).sort(cmp);
  if (rest.length) rows.push(['Restgruppe', rest, true]);
  out.innerHTML = rows.map(([h, l, r]) => `<div class="tgrp${r ? ' rest' : ''}"><b>${h}</b><span>${l.map(nlEsc).join(', ')}</span></div>`).join('');
  grpText = rows.map(([h, l]) => `${h}: ${l.join(', ')}`).join('\n');
}
['grpKids', 'grpCount', 'grpSize'].forEach(id => {
  $(id).addEventListener('input', () => grpCheck(false));
  $(id).addEventListener('change', () => grpCheck());
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); grpMake(); } });
});
$('grpGo').addEventListener('click', grpMake);
$('grpInsert').addEventListener('click', () => { if (!grpText) grpMake(); if (grpText) insertText(grpText); });
grpCheck();
(() => { const m = lsGet('namesMode', {}); nlSetMode('rand', !!m.rand); nlSetMode('grp', !!m.grp); })();   // v10.1

// ---- Countdown-Timer (Shift+T): läuft weiter, wenn der Dialog zu ist (kleine Anzeige oben rechts)
const tmr = { total: 300, left: 300, end: 0, run: false, done: false, iv: 0, ac: null, blinkT: 0 };
const TMR_S04 = 5 * 60 + 4;                           // v10.7: 5:04 (Leetspeak für S04, vorher 19:04) läuft in Blau-Weiß
function tmrFmt(sec) { sec = Math.max(0, Math.ceil(sec - 1e-6)); return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0'); }
function tmrSave() { lsSet('timer', { m: $('tmrMin').value, s: $('tmrSec').value, snd: $('tmrSound').checked }); }
function tmrSetFromInputs() {
  if (tmr.run) return;
  const m = clampInt($('tmrMin'), 0, 99, 5), s = clampInt($('tmrSec'), 0, 59, 0);
  tmr.total = tmr.left = m * 60 + s; tmr.done = false; tmr.blinkT = 0;
  tmrSave(); tmrShow();
}
function tmrShow() {
  const t = tmrFmt(tmr.left), big = $('tmrOut'), mini = $('timerMini'), blink = tmr.done && Date.now() < tmr.blinkT;
  const paused = !tmr.run && !tmr.done && tmr.left < tmr.total;
  big.textContent = t; mini.querySelector('span').textContent = t;
  [big, mini].forEach(el => { el.classList.toggle('done', tmr.done); el.classList.toggle('tb-blink', blink); el.classList.toggle('paused', paused); el.classList.toggle('s04', tmr.total === TMR_S04 && (tmr.run || tmr.done || paused)); });
  $('tmrStart').textContent = tmr.run ? 'Pause' : (paused ? 'Weiter' : 'Start');
  mini.classList.toggle('show', (tmr.run || tmr.done || paused) && !$('dlgTimer').classList.contains('open'));
}
function tmrAudio() {
  try {
    if (!tmr.ac) tmr.ac = new (window.AudioContext || window.webkitAudioContext)();
    if (tmr.ac.state === 'suspended') tmr.ac.resume();
  } catch (e) { tmr.ac = null; }
  return tmr.ac;
}
function tmrGong() {                                  // v10.2: „TERBI“ als Morsecode, ohne Audiodatei
  const ac = tmrAudio(); if (!ac) return;
  const MORSE = { T: '-', E: '.', R: '.-.', B: '-...', I: '..' };
  const u = .1, f = 700;                              // Grundeinheit 100 ms, Tonhöhe 700 Hz
  let t = ac.currentTime + .05;
  [...'TERBI'].forEach((ch, i) => {
    if (i) t += 2 * u;                                // Buchstabenpause: insgesamt 3 Einheiten
    [...MORSE[ch]].forEach(s => {
      const d = s === '-' ? 3 * u : u;                // Punkt 1, Strich 3 Einheiten
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t);                    // kurze Rampen gegen Knacksen
      g.gain.linearRampToValueAtTime(.4, t + .008);
      g.gain.setValueAtTime(.4, t + d - .008);
      g.gain.linearRampToValueAtTime(0, t + d);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + d + .01);
      t += d + u;                                     // Zeichenpause: 1 Einheit
    });
  });
}
function tmrTick() {
  tmr.left = (tmr.end - Date.now()) / 1000;
  if (tmr.left <= 0) {
    tmr.left = 0; tmr.run = false; tmr.done = true; clearInterval(tmr.iv);
    tmr.blinkT = Date.now() + 15000; setTimeout(tmrShow, 15100);   // 15 s blinken, danach bleibt 00:00 rot stehen
    if ($('tmrSound').checked) tmrGong();
    if (tmr.total === TMR_S04) eeNachspielzeit();
  }
  tmrShow();
}
function tmrStartPause() {
  if (tmr.run) { tmr.left = Math.max(0, (tmr.end - Date.now()) / 1000); tmr.run = false; clearInterval(tmr.iv); tmrShow(); return; }
  if (tmr.done || tmr.left <= 0) tmrSetFromInputs();
  if (tmr.left <= 0) { toast('Bitte eine Zeit eingeben'); return; }
  tmrAudio();                                         // Ton im Klick freischalten (Autoplay-Regeln der Browser)
  tmr.end = Date.now() + tmr.left * 1000; tmr.run = true;
  clearInterval(tmr.iv); tmr.iv = setInterval(tmrTick, 200); tmrShow();
}
function tmrReset() { tmr.run = false; clearInterval(tmr.iv); tmrSetFromInputs(); }
(() => { const s = lsGet('timer', null); if (s) { $('tmrMin').value = s.m; $('tmrSec').value = s.s; $('tmrSound').checked = s.snd !== false; } })();
$('tmrStart').addEventListener('click', tmrStartPause);
$('tmrReset').addEventListener('click', tmrReset);
$('tmrSound').addEventListener('change', tmrSave);
['tmrMin', 'tmrSec'].forEach(id => {
  $(id).addEventListener('change', tmrSetFromInputs);
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (!tmr.run) { tmrSetFromInputs(); tmrStartPause(); } } });
});
document.querySelectorAll('#tmrPresets button').forEach(b => b.addEventListener('click', () => {
  $('tmrMin').value = b.dataset.min; $('tmrSec').value = 0; tmrReset();
}));
$('timerMini').addEventListener('click', () => openDialog('dlgTimer'));
new MutationObserver(tmrShow).observe($('dlgTimer'), { attributes: true, attributeFilter: ['class'] });
tmrSetFromInputs();

// ---- Eastereggs (v10.4): reine Anzeige – nie im Tafelbild, in der Datei oder im Druck
const EE_BAHN = '<svg viewBox="0 0 220 60" width="220" height="60" aria-hidden="true">' +
  '<path d="M60 4h112" stroke="#5a6470" stroke-width="3"/><path d="M96 4v10M140 4v10M90 14h56" stroke="#5a6470" stroke-width="2.4"/>' +
  '<rect x="40" y="18" width="150" height="34" rx="9" fill="#1d5fa8"/><rect x="40" y="40" width="150" height="6" fill="#f4c20d"/>' +
  '<g fill="#dfe9f5"><rect x="52" y="24" width="18" height="12" rx="2"/><rect x="76" y="24" width="18" height="12" rx="2"/><rect x="100" y="24" width="18" height="12" rx="2"/><rect x="124" y="24" width="18" height="12" rx="2"/><rect x="148" y="24" width="18" height="12" rx="2"/></g>' +
  '<path d="M190 22q10 4 10 15t-10 15" fill="#1d5fa8"/><rect x="194" y="27" width="5" height="10" rx="1.5" fill="#dfe9f5"/></svg>';
const EE_GLUECKAUF = '<svg viewBox="-2.2 -2.6 4.4 4.6" width="134" height="140" aria-hidden="true">' +
  '<g transform="rotate(-40)"><path d="M0 1.5V-1.15" stroke="#6b3e17" stroke-width=".2" stroke-linecap="round"/><rect x="-.42" y="-1.55" width=".84" height=".5" fill="#333"/></g>' +
  '<g transform="rotate(40)"><path d="M0 1.5V-1.15" stroke="#6b3e17" stroke-width=".2" stroke-linecap="round"/><path d="M-.28 -1.05H.3L.95 -1.3L.3 -1.55H-.28z" fill="#333"/></g></svg>';
function eeCard(html, ms) {                           // Einblendung: Klick schließt, sonst nach ms Millisekunden
  document.querySelectorAll('.ee-card').forEach(e => e.remove());
  const o = document.createElement('div'); o.className = 'ee-card'; o.innerHTML = html;
  const close = () => { o.classList.add('out'); setTimeout(() => o.remove(), 500); };
  o.addEventListener('click', close); document.body.appendChild(o); setTimeout(close, ms);
}
function eeKnappe() { eeCard(EE_GLUECKAUF + '<div class="ee-ga">Glück auf!</div><div class="ee-big">04 mal geklickt … ein echter Knappe!</div>', 6000); }
function eeSchwebebahn() {
  if (document.querySelector('.ee-bahn')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { eeKnappe(); return; }
  const b = document.createElement('div'); b.className = 'ee-bahn'; b.innerHTML = EE_BAHN;
  document.body.appendChild(b); setTimeout(() => { b.remove(); eeKnappe(); }, 5200);
}
function eeNachspielzeit() {
  eeCard('<div class="ee-min">+4</div><div class="ee-big">4 Minuten Nachspielzeit</div><div class="ee-ga">Das legendäre Derby: 4:4 nach 0:4</div>' +
    '<p>D**** gegen Schalke, 25. November 2017: Zur Pause führt der B*B 4:0. Danach trifft nur noch Schalke, und in der 94. Minute köpft Naldo nach Ecke von Konoplyanka das 4:4.</p>' +
    '<p class="ee-src">„Es kam, wie es kommen musste.“ (kicker, Spielbericht)</p>' +
    '<p class="ee-src ee-fair">Achtung, nur ein Spaß. Am Ende sind wir in den Farben getrennt, aber in den Werten vereint! Setzt euch für einen fairen und respektvollen Sport ein!!</p>', 30000);
}
let eeClicks = [];
document.querySelector('#panel .logo').addEventListener('click', () => {
  const t = Date.now(); eeClicks = eeClicks.filter(x => t - x < 2000); eeClicks.push(t);
  if (eeClicks.length >= 4) { eeClicks = []; eeSchwebebahn(); }
});

// ---- SVG-Code anzeigen (v8.8): derselbe Inhalt wie „Export klein“ bzw. „Speichern“, als Text zum Kopieren
const SVG_SHOW_MAX = 1.5e6;                      // längere Codes nur gekürzt anzeigen – „Kopieren“ liefert immer alles
let svgCodeFull = false, svgCodeText = '';
function showSvgCode() {
  sel.clear(); drawUi();
  svgCodeText = serialize(!svgCodeFull);
  const ta = $('svgCodeOut'), size = new Blob([svgCodeText]).size;
  ta.value = svgCodeText.length > SVG_SHOW_MAX
    ? svgCodeText.slice(0, SVG_SHOW_MAX) + '\n\n… (Anzeige gekürzt – „Kopieren“ übernimmt den vollständigen Code)'
    : svgCodeText;
  const pics = (svgCodeText.match(/<image\b/g) || []).length, uses = (svgCodeText.match(/<use\b/g) || []).length;
  $('svgCodeInfo').textContent = `${kb(size)} · ` + (svgCodeFull ? 'vollständig, in TERBiBOARD wieder bearbeitbar' : 'klein, ohne Bearbeitungsdaten')
    + (pics ? ` · enthält ${pics} eingebettete(s) Bild(er)/PDF-Seite(n) als Base64` : '')
    + (uses ? ` (${uses} weitere Verwendung(en) mehrfach eingefügter Bilder, nur einmal gespeichert)` : '');
  document.querySelectorAll('#svgCodeMode button').forEach(b => b.classList.toggle('on', (b.dataset.full === '1') === svgCodeFull));
  openDialog('dlgSvg');
  ta.scrollTop = 0; ta.scrollLeft = 0;
}
async function copySvgCode() {
  const sz = kb(new Blob([svgCodeText]).size);
  try { await navigator.clipboard.writeText(svgCodeText); toast(`SVG-Code kopiert (${sz})`); return; } catch (err) { /* Ersatzweg */ }
  const t = document.createElement('textarea');
  t.value = svgCodeText; t.style.cssText = 'position:fixed;left:-9999px;top:0';
  document.body.appendChild(t); t.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
  t.remove();
  toast(ok ? `SVG-Code kopiert (${sz})` : 'Kopieren nicht möglich – Code im Feld markieren (Strg+A) und mit Strg+C kopieren', 3000);
}
document.querySelectorAll('#svgCodeMode button').forEach(b => b.addEventListener('click', () => { svgCodeFull = b.dataset.full === '1'; showSvgCode(); }));
$('svgCodeCopy').addEventListener('click', copySvgCode);

// ===================================================================== PDF-Import
let pdfDoc = null, pdfSel = new Set(), pdfToken = 0;
// v9.0: Qualität der importierten Seiten – [max. Pixelbreite, Faktor zur Anzeigebreite, JPEG-Qualität]; „Hoch“ = bisheriges Verhalten
const PDF_Q = { high: [1800, 2.5, .85], medium: [1300, 1.8, .8], small: [900, 1.25, .72] };
let pdfQ = 'medium';
try { const v = localStorage.getItem('wb2.pdfq'); if (PDF_Q[v]) pdfQ = v; } catch (e) {}
function pdfQSync() { document.querySelectorAll('#pdfQ button').forEach(b => b.classList.toggle('on', b.dataset.q === pdfQ)); }
document.querySelectorAll('#pdfQ button').forEach(b => b.addEventListener('click', () => {
  pdfQ = b.dataset.q; try { localStorage.setItem('wb2.pdfq', pdfQ); } catch (e) {} pdfQSync();
}));
pdfQSync();
function loadScript(src) {
  return new Promise((res, rej) => {
    const el = document.createElement('script'); el.src = src; el.onload = res;
    el.onerror = () => rej(new Error(src + ' konnte nicht geladen werden')); document.head.appendChild(el);
  });
}
async function pdfLib() {
  if (!window.pdfjsLib) await loadScript('pdf.min.js');
  // Bei file:// sind Web-Worker gesperrt -> Worker-Code im Hauptthread bereitstellen
  if (location.protocol === 'file:' && !window.pdfjsWorker) await loadScript('pdf.worker.min.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js';
  return pdfjsLib;
}
function pdfSync() {
  document.querySelectorAll('#pdfThumbs .thumb').forEach(t => t.classList.toggle('on', pdfSel.has(+t.dataset.n)));
  $('pdfCount').textContent = `${pdfSel.size} von ${pdfDoc ? pdfDoc.numPages : 0} gewählt`;
}
function parseRange(str, max) {
  const out = new Set();
  for (const part of str.split(/[,;\s]+/)) {
    const m = part.match(/^(\d+)(?:-(\d*))?$/); if (!m) continue;
    const a = +m[1], b = m[2] === undefined ? a : (m[2] === '' ? max : +m[2]);
    for (let i = Math.max(1, Math.min(a, b)); i <= Math.min(max, Math.max(a, b)); i++) out.add(i);
  }
  return out;
}
async function openPdf(file) {
  let lib;
  try { lib = await pdfLib(); } catch (err) { return toast('PDF-Bibliothek fehlt: ' + err.message, 4000); }
  try { pdfDoc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise; }
  catch (err) { return toast('PDF konnte nicht gelesen werden', 3000); }
  const n = pdfDoc.numPages, token = ++pdfToken;
  pdfSel = new Set(Array.from({ length: n }, (_, i) => i + 1));
  $('pdfTitle').textContent = `PDF-Seiten importieren – ${file.name} (${n} S.)`;
  $('pdfRange').value = '';
  const box = $('pdfThumbs'); box.textContent = '';
  const cvs = [];
  for (let i = 1; i <= n; i++) {
    const t = document.createElement('div'); t.className = 'thumb'; t.dataset.n = i;
    const cv = document.createElement('canvas'); cv.width = 10; cv.height = 14; cvs.push(cv);
    t.append(cv, 'Seite ' + i);
    t.addEventListener('click', () => { pdfSel.has(i) ? pdfSel.delete(i) : pdfSel.add(i); pdfSync(); });
    box.appendChild(t);
  }
  pdfSync(); openDialog('dlgPdf');
  for (let i = 1; i <= n; i++) {           // Vorschaubilder nacheinander
    if (token !== pdfToken || !$('dlgPdf').classList.contains('open')) return;
    try {
      const page = await pdfDoc.getPage(i), v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: 220 / v1.width });
      const cv = cvs[i - 1]; cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    } catch (err) { /* Vorschau überspringen */ }
  }
}
async function importPdfPages() {
  const pages = [...pdfSel].sort((a, b) => a - b);
  if (!pdfDoc || !pages.length) return toast('Keine Seite ausgewählt');
  if (editing) commitEdit();
  $('dlgPdf').classList.remove('open'); pdfToken++;
  const gap = 20, add = [], ph = pageH(), [qMax, qF, qJ] = PDF_Q[pdfQ];
  let bytes = 0;
  const cb = unionBox(els);
  // tatsächliche Seitenanfänge (inkl. verschobener Umbrüche), nach unten fortgesetzt
  const starts = [0, ...pageBreaks()];
  const pageOf = yy => { while (starts[starts.length - 1] + ph <= yy) starts.push(starts[starts.length - 1] + ph);
    let i = starts.length - 1; while (starts[i] > yy) i--; return [starts[i], starts[i + 1] !== undefined ? starts[i + 1] : starts[i] + ph]; };
  let y = cb ? cb.y + cb.h + gap : 0;
  if (pageFmt === 'landscape' && cb) { const [a, e] = pageOf(cb.y + cb.h); y = e; }   // Querformat: neue Druckseite
  for (const [k, n] of pages.entries()) {
    toast(`Importiere Seite ${n} (${k + 1}/${pages.length}) …`, 60000);
    const page = await pdfDoc.getPage(n), v1 = page.getViewport({ scale: 1 });
    const ratio = v1.height / v1.width;
    // linke Hälfte; im Querformat zusätzlich auf eine Druckseitenhöhe begrenzt
    const w = pageFmt === 'landscape' ? Math.min(W / 2, (ph - 4) / ratio) : W / 2, h = w * ratio;
    // Seite nie über einen Umbruch legen: sonst an den nächsten Seitenanfang
    { const [a, e] = pageOf(y); if (h < ph && y + h > e) y = e; }
    const vp = page.getViewport({ scale: Math.min(qMax, Math.round(w * qF)) / v1.width });
    const cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    ctx.strokeStyle = '#b0b0b0'; ctx.lineWidth = 2; ctx.strokeRect(1, 1, cv.width - 2, cv.height - 2);
    // Textseiten werden als PNG oft deutlich kleiner als als JPEG (und schärfer) – die kleinere Fassung gewinnt
    const jpg = cv.toDataURL('image/jpeg', qJ), png = cv.toDataURL('image/png'), href = png.length < jpg.length ? png : jpg;
    add.push({ id: nid(), t: 'i', x: 0, y: r1(y + (pageFmt === 'landscape' ? 2 : 0)), w: r1(w), h: r1(h), href });
    bytes += href.length;
    y = pageFmt === 'landscape' ? pageOf(y)[1] : y + h + gap;
  }
  const last = add[add.length - 1];
  // Fläche bis zum Ende der letzten Druckseite verlängern
  change([...els, ...add], Math.max(H, Math.ceil(pageOf(last.y + last.h - 1)[1])));
  sel.clear(); drawUi();
  cont.scrollTop = add[0].y * scale() - 10;
  toast(`${pages.length} Seite${pages.length > 1 ? 'n' : ''} importiert (${fmtSize(bytes)})`, 2500);
}
$('pdfInput').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) openPdf(f); });
$('pdfAll').addEventListener('click', () => { pdfSel = new Set(Array.from({ length: pdfDoc ? pdfDoc.numPages : 0 }, (_, i) => i + 1)); pdfSync(); });
$('pdfNone').addEventListener('click', () => { pdfSel.clear(); pdfSync(); });
$('pdfRange').addEventListener('input', e => { if (pdfDoc && e.target.value.trim()) { pdfSel = parseRange(e.target.value, pdfDoc.numPages); pdfSync(); } });
$('pdfRange').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); importPdfPages(); } });
$('pdfGo').addEventListener('click', importPdfPages);

// ===================================================================== HTML-Import (v9.5)
// HTML-Datei als lebendes HTML (<foreignObject>) einfügen – wie PDF-Seiten: unter dem bisherigen Inhalt,
// linke Hälfte, je Druckseite ein Abschnitt, Fläche wird nach unten verlängert. Text bleibt scharf.
// Bereinigt: Skripte, Ereignis-Attribute, externe Stylesheets/Frames. Das CSS der Datei wird auf eine eigene
// Klasse (wbh-…) begrenzt und Medienabfragen werden einmal für die Satzbreite ausgewertet – so verändert es
// weder das Board noch andere Abschnitte, und der Umbruch bleibt bei jeder Fenstergröße gleich.
const HTML_BASE = 'font:16px/1.45 system-ui,"Segoe UI",Arial,sans-serif;color:#000;text-align:left;white-space:normal;letter-spacing:normal;word-spacing:normal;';
const isHtmlFile = f => /\.x?html?$/i.test(f.name) || f.type === 'text/html';
function htmlBox(el) {                          // Abschnitt: bei Breite bw gesetzt, Ausschnitt oy/oh, auf w×h skaliert
  const box = document.createElementNS(XH, 'div'), inner = document.createElementNS(XH, 'div');
  const sx = +(el.w / el.bw).toFixed(5), sy = +(el.h / el.oh).toFixed(5);
  box.setAttribute('class', 'wbh');
  box.setAttribute('style', `display:flow-root;position:relative;overflow:hidden;width:${el.bw}px;height:${el.oh}px;background:#fff;`
    + `outline:1px solid #b0b0b0;outline-offset:-1px;transform-origin:0 0;transform:scale(${sx},${sy});${HTML_BASE}`);
  inner.setAttribute('style', `position:relative;top:${-el.oy}px`);
  inner.innerHTML = el.html;
  box.appendChild(inner);
  return box;
}
async function readHtmlFile(file) {             // Zeichensatz aus BOM bzw. <meta charset> (sonst UTF-8)
  const buf = new Uint8Array(await file.arrayBuffer());
  let cs = 'utf-8';
  if (!(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF)) {
    const m = new TextDecoder('windows-1252').decode(buf.subarray(0, 4096)).match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i);
    if (m) cs = m[1].toLowerCase();
  }
  try { return new TextDecoder(cs).decode(buf); } catch (e) { return new TextDecoder('utf-8').decode(buf); }
}
function splitSelectors(s) {                    // Kommas nur auf oberster Ebene trennen (nicht in :is(…), [a=","])
  const out = []; let d = 0, cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[') d++; else if (ch === ')' || ch === ']') d--;
    if (ch === ',' && !d) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}
function scopeSelector(s, sc) {                 // html/:root/body -> eigene Klasse, alles andere darunter
  s = s.replace(/^(?::root|html)(?![\w-])\s*/i, '').replace(/^>\s*/, '');
  if (/^body(?![\w-])/i.test(s)) s = s.slice(4);
  else if (s) return `.${sc} ${s}`;
  return `.${sc}${s}`;
}
function scopeCss(rules, sc, mm) {
  let out = '';
  for (const r of rules) {
    if (r instanceof CSSStyleRule) out += splitSelectors(r.selectorText).map(s => scopeSelector(s, sc)).join(',') + '{' + r.style.cssText + '}';
    else if (r instanceof CSSMediaRule) { if (mm(r.media.mediaText)) out += scopeCss(r.cssRules, sc, mm); }   // passende Regeln fest übernehmen
    else if (r instanceof CSSSupportsRule) out += `@supports ${r.conditionText}{${scopeCss(r.cssRules, sc, mm)}}`;
    else if (window.CSSLayerBlockRule && r instanceof CSSLayerBlockRule) out += `@layer ${r.name}{${scopeCss(r.cssRules, sc, mm)}}`;
    else if (r instanceof CSSImportRule || r instanceof CSSPageRule) continue;    // @page würde den Board-Druck verändern
    else out += r.cssText;                                                         // @font-face, @keyframes …
  }
  return out;
}
function cleanHtml(text, pics, mm) {            // -> { html, missing }
  text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');                         // in XML (SVG-Datei) nicht erlaubt
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const sc = 'wbh-' + Math.random().toString(36).slice(2, 8);
  // Browser-Grundwerte nachbilden (das Board setzt box-sizing:border-box für alles; Seitenrand wie <body>)
  let css = `.${sc},.${sc} *{box-sizing:content-box}.${sc}{margin:8px}`;
  for (const st of doc.querySelectorAll('style')) {
    try { const sh = new CSSStyleSheet(); sh.replaceSync(st.textContent); css += scopeCss(sh.cssRules, sc, mm); } catch (e) { /* CSS nicht lesbar */ }
    st.remove();
  }
  doc.querySelectorAll('script,noscript,iframe,frame,frameset,object,embed,applet,link,meta,base,title,template,dialog').forEach(n => n.remove());
  const cw = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT), cm = [];
  for (let c; (c = cw.nextNode());) cm.push(c);
  cm.forEach(c => c.remove());
  let missing = 0;
  for (const n of doc.body.querySelectorAll('*')) {
    for (const a of [...n.attributes]) {
      const nm = a.name.toLowerCase();
      if (nm.startsWith('on') || nm === 'srcset' || nm === 'loading' || nm === 'autofocus'
          || (!a.namespaceURI && !/^[a-zA-Z_][\w.-]*$/.test(a.name))               // z. B. @click – in XML ungültig
          || (/^(href|src|action|formaction|xlink:href)$/.test(nm) && /^\s*(javascript|vbscript):/i.test(a.value))) n.removeAttribute(a.name);
    }
    if (n.localName === 'img') {
      const src = (n.getAttribute('src') || '').trim();
      if (/^(data:image\/|https?:)/i.test(src)) continue;
      let key = '';
      try { key = decodeURIComponent(src.split(/[?#]/)[0].split(/[\\/]/).pop()).toLowerCase(); } catch (e) {}
      if (key && pics.has(key)) n.setAttribute('src', pics.get(key)); else { n.remove(); missing++; }
    }
  }
  const b = doc.body, cls = (b.getAttribute('class') || '').trim(), bst = b.getAttribute('style') || '';
  return { missing, html: `<style>${css.replace(/</g, '\\3c ')}</style><div class="${sc}${cls ? ' ' + escHTML(cls) : ''}"`
    + `${bst ? ` style="${escHTML(bst)}"` : ''}>${b.innerHTML}</div>` };
}
async function measureHtml(html, bw) {          // Gesamthöhe und Zeilen-/Bildkanten (für saubere Schnitte)
  const box = htmlBox({ bw, oh: 1, w: bw, h: 1, oy: 0, html });
  Object.assign(box.style, { height: 'auto', position: 'absolute', left: '-30000px', top: '0', visibility: 'hidden', transform: 'none' });
  document.body.appendChild(box);
  try {
    const imgs = [...box.querySelectorAll('img')];
    await Promise.race([Promise.all(imgs.map(im => im.complete ? null : new Promise(r => { im.addEventListener('load', r); im.addEventListener('error', r); }))),
                        new Promise(r => setTimeout(r, 5000))]);
    try { await document.fonts.ready; } catch (e) {}
    await nextFrame();
    const top = box.getBoundingClientRect().top, rects = [];
    let hc = box.getBoundingClientRect().height;
    const tw = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), rg = document.createRange();
    for (let t; (t = tw.nextNode());) {
      if (!t.data.trim() || (t.parentNode && t.parentNode.localName === 'style')) continue;
      rg.selectNodeContents(t);
      for (const r of rg.getClientRects()) if (r.height > 0) rects.push([r.top - top, r.bottom - top]);
    }
    for (const n of box.querySelectorAll('img,svg,video,canvas,hr,math,input,textarea,select,button')) {
      const r = n.getBoundingClientRect(); if (r.height > 0) rects.push([r.top - top, r.bottom - top]);
    }
    for (const q of rects) if (q[1] > hc) hc = q[1];
    return { h: Math.ceil(hc), rects };
  } finally { box.remove(); }
}
function htmlCut(rects, limit, min) {           // höchste Schnittkante <= limit, die keine Zeile/kein Bild zerteilt
  let y = limit;
  for (let guard = 0; guard < 2000; guard++) {
    let moved = false;
    for (const [a, b] of rects) if (a < y - .5 && b > y + .5) { y = a; moved = true; }
    if (!moved || y < min) break;
  }
  return y < min ? limit : Math.floor(y);
}
async function importHtmlFiles(list) {
  const files = [...list], main = files.find(isHtmlFile);
  if (!main) return toast('Keine HTML-Datei ausgewählt');
  const pics = new Map();                       // mit ausgewählte Bilder ersetzen relative <img src="…">
  for (const f of files) if (f !== main && /^image\//.test(f.type)) { try { pics.set(f.name.toLowerCase(), await readAsDataURL(f)); } catch (e) {} }
  let text;
  try { text = await readHtmlFile(main); } catch (e) { return toast('HTML-Datei konnte nicht gelesen werden', 3000); }
  return importHtmlText(text, pics);
}
async function importHtmlText(text, pics = new Map()) {   // v9.6: auch für HTML aus der Zwischenablage
  if (editing) commitEdit();
  toast('HTML-Seite wird gesetzt …', 60000);
  const bw = Math.round(W / 2), w = r1(W / 2), k = w / bw, ph = pageH();
  const fr = document.createElement('iframe');  // Medienabfragen für die Satzbreite auswerten, nicht für das Fenster
  fr.style.cssText = `position:absolute;left:-30000px;top:0;width:${bw}px;height:${Math.round(ph)}px;border:0;visibility:hidden`;
  document.body.appendChild(fr);
  let res, m;
  try {
    const mm = q => { try { return fr.contentWindow.matchMedia(q).matches; } catch (e) { return !/print/i.test(q); } };
    res = cleanHtml(text, pics, mm);
    m = await measureHtml(res.html, bw);
  } catch (err) { console.warn(err); return toast('HTML-Seite konnte nicht gesetzt werden', 3000); }
  finally { fr.remove(); }
  if (m.h < 2) return toast('Die HTML-Datei hat keinen sichtbaren Inhalt', 2500);
  // Platzierung wie beim PDF-Import: tatsächliche Seitenanfänge, nach unten fortgesetzt
  const starts = [0, ...pageBreaks()];
  const pageOf = yy => { while (starts[starts.length - 1] + ph <= yy) starts.push(starts[starts.length - 1] + ph);
    let i = starts.length - 1; while (starts[i] > yy) i--; return [starts[i], starts[i + 1] !== undefined ? starts[i + 1] : starts[i] + ph]; };
  const cb = unionBox(els), add = [];
  let y = cb ? cb.y + cb.h + 20 : 0, oy = 0;
  if (pageFmt === 'landscape' && cb) y = pageOf(cb.y + cb.h)[1] + 2;              // Querformat: neue Druckseite
  while (oy < m.h - .5 && add.length < 500) {
    const [a, e] = pageOf(y), room = (e - y - 4) / k, rest = m.h - oy;
    if (rest > room && room < ph * .25 / k && y > a + 3) { y = e + 2; continue; } // zu wenig Platz: nächste Druckseite
    let oh = rest <= room ? rest : htmlCut(m.rects, oy + room, oy + room * .5) - oy;
    if (!(oh >= 1)) oh = Math.min(rest, room);
    add.push({ id: nid(), t: 'h', x: 0, y: r1(y), w, h: r1(oh * k), bw, oy: r1(oy), oh: r1(oh), html: res.html });
    oy += oh; y = e + 2;                                                            // nächster Abschnitt: nächste Druckseite
  }
  const last = add[add.length - 1];
  change([...els, ...add], Math.max(H, Math.ceil(pageOf(last.y + last.h - 1)[1])));
  sel.clear(); drawUi();
  cont.scrollTop = add[0].y * scale() - 10;
  toast(`HTML-Seite eingefügt (${add.length} Abschnitt${add.length > 1 ? 'e' : ''})`
    + (res.missing ? ` · ${res.missing} Bild(er) fehlen – beim Einfügen die Bilddateien mit auswählen` : ''), res.missing ? 6000 : 2500);
}
// ---- v9.6: HTML aus der Zwischenablage (Strg+Shift+V bzw. „Einfügen → HTML aus Zwischenablage“)
// Strg+V bleibt unverändert (Text -> Textfeld). Steht HTML-Quelltext als Text in der Zwischenablage
// (z. B. aus einem KI-Chat, auch mit ```html-Zeilen), wird dieser gesetzt, sonst der kopierte formatierte Inhalt.
const HTML_SRC = /^\s*(```html?[^\n]*\n)?\s*(<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]|<style[\s>])/i;
function htmlFromClip(html, txt) {              // -> HTML-Text oder ''
  html = html || ''; txt = txt || '';
  if (HTML_SRC.test(txt)) return txt.replace(/^\s*```html?[^\n]*\n/i, '').replace(/\n?```\s*$/, '');
  if (html.trim()) return html;
  if (/<([a-z][\w-]*)[\s>][\s\S]*<\/\1\s*>/i.test(txt)) return txt;              // HTML-Schnipsel als Text
  return '';
}
let htmlPasteAt = 0;                            // Strg+Shift+V gedrückt -> nächstes paste-Ereignis als HTML
async function pasteHtmlClipboard() {           // Panel-Knopf bzw. Ersatz, wenn das paste-Ereignis kein HTML liefert
  htmlPasteAt = 0;
  let html = '', txt = '';
  try {
    for (const it of await navigator.clipboard.read()) {
      if (!html && it.types.includes('text/html')) html = await (await it.getType('text/html')).text();
      if (!txt && it.types.includes('text/plain')) txt = await (await it.getType('text/plain')).text();
    }
  } catch (err) { return toast('Kein Zugriff auf die Zwischenablage – Strg+Shift+V direkt auf der Tafel verwenden', 3500); }
  const src = htmlFromClip(html, txt);
  if (!src) return toast('Kein HTML in der Zwischenablage', 2000);
  importHtmlText(src);
}

// ===================================================================== Als Bild kopieren (v9.6)
// Auswahl bzw. ganzer Inhalt (auf den Inhalt zugeschnitten) -> PNG in die Zwischenablage. Browser erlauben dort
// nur PNG; Word, PowerPoint usw. erhalten beim Einfügen ein normales Bild. Klappt das nicht: JPG-Download.
const SNAP_CSS = '.wbt .katex-display{display:block;margin:.2em 0}.wbt math{font-size:1.05em}';
const canvasBlob = (cv, type, q) => new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('leer')), type, q));
async function boardCanvas() {                  // -> Canvas oder null (nichts da)
  if (editing) commitEdit();
  const list = sel.size ? selList() : els;
  if (!list.length) return null;
  const b = unionBox(list), pad = 12;
  const x0 = Math.max(0, Math.floor(b.x - pad)), y0 = Math.max(0, Math.floor(b.y - pad));
  const w = Math.max(1, Math.min(W, Math.ceil(b.x + b.w + pad)) - x0), h = Math.max(1, Math.ceil(b.y + b.h + pad) - y0);
  const f = Math.min(2, 16000 / w, 16000 / h, Math.sqrt(1.2e8 / (w * h)));     // doppelte Auflösung, Grenzen der Browser-Canvas
  const cw = Math.max(1, Math.round(w * f)), ch = Math.max(1, Math.round(h * f));
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', `${x0} ${y0} ${w} ${h}`); s.setAttribute('width', cw); s.setAttribute('height', ch);
  mk('style', null, s).textContent = SNAP_CSS;
  mk('rect', { x: x0, y: y0, width: w, height: h, fill: '#fff' }, s);
  const ids = new Set(list.map(e => e.id));
  for (const layer of [gInk, gTxt]) {
    const g = mk('g', null, s);
    for (const n of layer.children) if (n._el && ids.has(n._el.id)) { const c = n.cloneNode(true); c.style.visibility = ''; g.appendChild(c); }
  }
  // data:-URL statt Blob-URL: Chrome sperrt die Canvas bei Blob-URLs mit <foreignObject> (Texte, HTML) für den Export
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(s));
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('SVG nicht darstellbar')); img.src = url; });
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch); ctx.drawImage(img, 0, 0, cw, ch);
  return cv;
}
async function copyBoardImage() {
  const what = sel.size ? 'Auswahl' : 'Board';
  const cvP = boardCanvas();
  cvP.catch(() => {});
  try {
    if (!navigator.clipboard || !navigator.clipboard.write || !window.ClipboardItem) throw new Error('keine Zwischenablage');
    // Promise direkt übergeben: der Schreibzugriff beginnt noch innerhalb der Benutzeraktion
    const pngP = cvP.then(cv => { if (!cv) throw new Error('leer'); return canvasBlob(cv, 'image/png'); });
    pngP.catch(() => {});                       // Fehler werden unten behandelt
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngP })]);
    const cv = await cvP;
    toast(`${what} als Bild kopiert (${cv.width} × ${cv.height} px) – mit Strg+V z. B. in Word oder PowerPoint einfügen`, 3000);
  } catch (err) {
    let cv = null;
    try { cv = await cvP; } catch (e) { console.warn(e); return toast('Bild konnte nicht erzeugt werden', 3000); }
    if (!cv) return toast('Nichts zu kopieren');
    try {
      const url = URL.createObjectURL(await canvasBlob(cv, 'image/jpeg', .9)), name = (fileName || 'terbiboard').replace(/\.svg$/i, '') + `_${stamp()}.jpg`;
      const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast(`Zwischenablage nicht verfügbar – Bild als JPG heruntergeladen (${name})`, 3500);
    } catch (e) { toast('Bild konnte nicht erzeugt werden (Sicherheitssperre des Browsers)', 3500); }
  }
}

$('htmlInput').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importHtmlFiles(fs); });

// ===================================================================== Zweites Fenster (Live-Spiegelung)
// Kopplung per postMessage (funktioniert auch bei file://). Elemente sind unveränderlich:
// gesendet werden nur neue/geänderte Objekte plus die Reihenfolge der ids.
let peer = null, awaitingFull = false, followView = IS_MIRROR, applyingRemote = false;   // 2. Fenster folgt von Anfang an
let suppressScroll = 0;                    // verhindert Ping-Pong beim gegenseitigen Scrollen
let knownByPeer = new WeakSet(), lastSent = {}, syncTimer = 0, viewRaf = 0;
function post(msg) {
  if (!peer) return;
  if (peer.closed) { peer = null; syncPanel(); toast('Verbindung zum anderen Fenster getrennt', 2000); return; }
  try { peer.postMessage({ tb: 1, ...msg }, '*'); } catch (e) { /* Fenster weg */ }
}
function scheduleSync() {
  if (!peer || applyingRemote || awaitingFull) return;
  if (lastSent.els === els && lastSent.H === H && lastSent.mb === mb && lastSent.fmt === pageFmt && lastSent.W === W) return;
  clearTimeout(syncTimer); syncTimer = setTimeout(() => sendState(false), 30);
}
function sendState(full) {
  const add = full ? els : els.filter(e => !knownByPeer.has(e));
  add.forEach(e => knownByPeer.add(e));
  post({ type: 'state', full, bid: IS_MIRROR ? remoteBid : cur.id, order: els.map(e => e.id), add, W, H, mb, fmt: pageFmt, fileName });
  lastSent = { els, H, mb, fmt: pageFmt, W };
}
function sendView() { post({ type: 'view', y: cont.scrollTop / scale() }); }
function applyRemote(m) {
  if (!IS_MIRROR && m.bid && m.bid !== cur.id) {       // v10.6: Nachzügler zu einem eben verlassenen Board
    const b = boards.find(x => x.id === m.bid); if (!b) return;
    const all = new Map([...b.els, ...m.add].map(e => [e.id, e]));
    b.undo.push({ els: b.els, H: b.H, mb: b.mb, fmt: b.fmt }); b.redo = [];
    Object.assign(b, { els: m.order.map(id => all.get(id)).filter(Boolean), mb: m.mb || [], H: m.H, dirty: true });
    renderBoards(); schedulePersist(); return;
  }
  if (IS_MIRROR && m.full && m.bid !== remoteBid) {     // Hauptfenster hat gewechselt
    if (editing) commitEdit();
    if (remoteBid && lastSent.els !== els) { clearTimeout(syncTimer); sendState(false); }
    remoteBid = m.bid; clearView(); fileHandle = null;
  }
  const map = new Map(els.map(e => [e.id, e]));
  for (const e of m.add) { map.set(e.id, e); knownByPeer.add(e); }
  const newEls = m.order.map(id => map.get(id)).filter(Boolean);
  if (m.full) { undoStack = []; redoStack = []; } else { undoStack.push(snapshot()); redoStack = []; }   // gemeinsamer Verlauf
  applyingRemote = true;
  els = newEls; mb = m.mb || []; breakCache = null;
  if (m.fmt && m.fmt !== pageFmt) { pageFmt = m.fmt; setPageStyle(); }
  if (m.fileName !== undefined && (IS_MIRROR || !fileName)) fileName = m.fileName;
  if (m.W !== W || m.H !== H) { W = m.W; H = m.H; applySize(); }
  pruneSel(); render(); syncPanel();
  lastSent = { els, H, mb, fmt: pageFmt, W };
  applyingRemote = false;
  for (const [id, p] of previews) if (p.done) dropPreview(id);
  if (m.full) { awaitingFull = false; const a = (remoteList || []).find(b => b.active); setDirty(!!(a && a.dirty)); } else setDirty(true);
}
window.addEventListener('message', e => {
  const m = e.data;
  if (!m || m.tb !== 1) return;
  if (m.type === 'hello') {                       // ein (neues) zweites Fenster meldet sich
    peer = e.source; knownByPeer = new WeakSet(); awaitingFull = false; followView = true;
    sendState(true); post({ type: 'boards', list: boardList() }); sendView(); post({ type: 'follow', on: true }); syncPanel(); toast('Zweites Fenster verbunden', 1500); return;
  }
  if (e.source !== peer) return;
  if (m.type === 'state') applyRemote(m);
  else if (m.type === 'view') {
    if (followView) {
      const target = m.y * scale();
      if (Math.abs(cont.scrollTop - target) > 1) { suppressScroll = performance.now() + 150; cont.scrollTop = target; }
    }
  }
  else if (m.type === 'follow') { followView = !!m.on; syncPanel(); }
  else if (m.type === 'boards' && IS_MIRROR) {
    remoteList = m.list; const a = m.list.find(b => b.active);
    if (a) { fileName = a.name || null; setDirty(a.dirty); }
  }
  else if (m.type === 'cmd' && !IS_MIRROR) { if (m.c === 'switch') switchTo(m.id); else if (m.c === 'close') closeBoard(m.id, true); else if (m.c === 'new') newBoard(); }
  else if (m.type === 'open' && !IS_MIRROR) { if (m.handle) openHandles([m.handle]); else loadText(m.text, m.name, null, m.mod); }
  else if (m.type === 'needView') sendView();
  else if (m.type === 'editPreview') showPreview(m);
  else if (m.type === 'bye') { peer = null; syncPanel(); toast('Anderes Fenster wurde geschlossen', 2000); }
});
cont.addEventListener('scroll', () => {
  if (!peer || viewRaf || !followView) return;
  if (performance.now() < suppressScroll) return;   // dieses Scrollen kam vom anderen Fenster -> nicht zurückschicken
  viewRaf = requestAnimationFrame(() => { viewRaf = 0; sendView(); });
});
setInterval(() => { if (peer && peer.closed) { peer = null; syncPanel(); toast('Verbindung zum anderen Fenster getrennt', 2000); } }, 1500);
function openMirror() {
  if (IS_MIRROR) return toast('Das ist bereits das zweite Fenster');
  if (peer && !peer.closed) { peer.focus(); return toast('Zweites Fenster ist schon offen'); }
  if (editing) commitEdit();
  const w = window.open(location.href.split('#')[0] + '#mirror', 'terbiboard_mirror', 'popup,width=1200,height=800');
  if (!w) toast('Popup blockiert – bitte für diese Seite erlauben', 3000);
  else toast('Fenster auf das zweite Display ziehen, dann F11 für Vollbild', 3500);
}

// ===================================================================== Start
window.addEventListener('resize', () => requestAnimationFrame(applySize));
if ('ResizeObserver' in window) new ResizeObserver(() => applySize()).observe(cont);

let ready = Promise.resolve();              // v10.6: erst wiederherstellen, dann per Doppelklick übergebene Dateien öffnen
function init() {
  buildPanel(); setPageStyle();
  try { if (!barH && innerWidth < 700 && localStorage.getItem('wb2.collapsed') === null) { document.body.classList.add('collapsed'); $('collapse').textContent = '›'; } } catch (e) {}
  freshSize();
  setMode('draw'); applySize(); render(); setDirty(false);
  ready = restoreBoards().catch(err => console.warn('Boards nicht wiederhergestellt:', err));
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol))
    navigator.serviceWorker.register('sw.js').catch(() => {});
  if (IS_MIRROR && window.opener) { peer = window.opener; awaitingFull = true; post({ type: 'hello' }); syncPanel(); }
  else try { if (!localStorage.getItem('wb2.seen')) { localStorage.setItem('wb2.seen', '1'); openDialog('dlgHelp'); } } catch (e) {}
}
init();
// v9.8: Als App installiert, kann TERBiBOARD .svg-Dateien direkt öffnen (Doppelklick / „Öffnen mit“).
// Der Dateizugriff (handle) bleibt erhalten, Strg+S speichert also in dieselbe Datei.
// v10.6: weitere Dateien kommen ins laufende Fenster (launch_handler im Manifest); das 2. Fenster reicht sie weiter.
if ('launchQueue' in window) launchQueue.setConsumer(async params => {
  if (!params.files || !params.files.length) return;
  await ready; await openHandles(params.files);
});
// für Tests/Debugging
window.WB2 = { get els() { return els; }, get H() { return H; }, get W() { return W; }, serialize, loadText, insertText, setMode, ACTIONS, get boards() { return boardList(); }, switchTo, closeBoard };
})();
