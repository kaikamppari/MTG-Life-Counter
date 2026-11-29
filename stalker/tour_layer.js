/* =====================================================================
   Zone Tour (2026-11-28). Kai: "a mode on the map where from a zoomed in perspective the view of the
   zone moves around the entire map such that the entire map is covered".

   A zoomed-in, eased, serpentine (lawnmower) sweep over the playable Zone. The camera is the map
   pane itself, moved with L.DomUtil.setPosition at sub-pixel precision, so the single hi-res
   imageOverlay and every marker ride the same transform: terrain cannot slide against markers, and
   the zoom is set once (never animated or "pumped") while the sweep runs.
   Self-contained: injects its own CSS/HUD/FAB, touches no game or server file. If this file is
   missing the page works exactly as before.
   Keys: T start/stop, Space pause/resume, <-/-> previous/next region, S speed, 1/2/3 zoom,
   D smart dwell, R scope (Whole map / My region), Esc end.
   ===================================================================== */
(function () {
  "use strict";
  if (typeof L === "undefined" || typeof map === "undefined" || typeof THEATERS === "undefined" || window.ZoneTour) return;

  const CS = 14;                                        // coverage cell, map units (map.jpg is 1500x1314)
  const SPEEDS = [{ k: "slow", n: "Slow", f: 0.07 }, { k: "med", n: "Med", f: 0.15 }, { k: "fast", n: "Fast", f: 0.30 }];
  const ZOOMS = [{ k: "wide", n: "Wide", span: 700 }, { k: "mid", n: "Mid", span: 460 }, { k: "close", n: "Close", span: 300 }];
  const SHRINK = 0.04, OVERLAP = 0.10, TAU_UP = 0.55, TAU_DN = 0.35, MOVEEND_MS = 350;

  /* ---------------- prefs ---------------- */
  const pref = {
    get(k, d) { try { const v = localStorage.getItem("zhTour." + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("zhTour." + k, JSON.stringify(v)); } catch (e) {} }
  };

  const T = window.ZoneTour = {
    on: false, paused: false, pauseWhy: "", s: 0, dir: 1, v: 0, len: 0, pass: 1,
    speed: Math.min(2, Math.max(0, pref.get("speed", 1))), zoomIdx: Math.min(2, Math.max(0, pref.get("zoom", 1))),
    smart: !!pref.get("smart", false), optsOpen: pref.get("opts", null),
    path: null, zoom: 0, own: 0, busy: false, glide: null, pull: null, dwell: null, dwelled: new Set(),
    region: null, regionShown: null, regionSince: 0, cov: null, covN: 0, maskN: 0, timeScale: 1,
    scopeWanted: pref.get("scope", "whole") === "region" ? "region" : "whole",   // MY REGION
    scope: "whole", scopeId: null, scopeTheater: null, scopeNote: "", lastScopeCheck: 0,
    flyId: 0, lastPassPct: 0, passLog: [], last: 0, raf: 0, lastEnd: 0, lastHud: 0, resizeUntil: 0, _model: null, frames: 0
  };

  /* ===== MY REGION scope (Tour scope toggle: Whole map default / My region; button + key R) =====
     Player position = the same S.data.player the page's "You" marker is drawn from (render(), layer.player),
     falling back to the last point of S.data.trail. Region = page's theaterOf() over THEATERS rings.
     Region changes must hold for SCOPE_CONFIRM_MS before the sweep restarts (no flapping on borders);
     a restart re-plans for the new scope and glides to a point well inside the new region
     (first sweep sample inside the ring with margin, or the ring's visual centre). */
  const SCOPE_CHECK_MS = 900, SCOPE_CONFIRM_MS = 1800;
  // At the stock Tour zooms (view spans 700/460/300 map units) most regions fit in ONE view, so the "sweep" is a still
  // framing. REGION_SPAN_FRAC > 0 zooms in (never out) in My region so the view's short side spans that fraction of the
  // region's short side, giving a real serpentine. 0 = keep the current Tour zoom exactly (spec default).
  const REGION_SPAN_FRAC = 0.5;
  function scopeZoom(vw, z) {
    const frac = T.regionSpanFrac != null ? +T.regionSpanFrac : REGION_SPAN_FRAC;   // runtime override for tests / tuning
    if (!(frac > 0) || T.scope !== "region" || !T.scopeTheater) return z;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const p of T.scopeTheater.ring) { a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); }
    const span = Math.max(60, Math.min(c - a, d - b) * frac), ref = Math.max(240, Math.min(vw.uw, vw.uh));
    const zr = Math.round(Math.log2(ref / span) * 4) / 4;
    return Math.max(z, Math.min(map.getMaxZoom(), zr));
  }
  function playerUV() {
    const d = (typeof S !== "undefined" && S.data) || null;
    const p = d && d.player;
    if (p && p.u != null && p.v != null && isFinite(+p.u) && isFinite(+p.v)) return [+p.u, +p.v];
    const tr = d && Array.isArray(d.trail) ? d.trail : null, q = tr && tr.length ? tr[tr.length - 1] : null;
    if (q && q[0] != null && q[1] != null && isFinite(+q[0]) && isFinite(+q[1])) return [+q[0], +q[1]];
    return null;
  }
  function scopeKey() { return (T.scope === "region" && T.scopeId) ? "region:" + T.scopeId : "whole"; }
  // what the scope SHOULD be right now (pure: does not change T)
  function wantedScope() {
    if (T.scopeWanted !== "region") return { key: "whole", th: null, note: "" };
    const p = playerUV();
    const th = p && typeof theaterOf === "function" ? theaterOf(p[0], p[1]) : null;
    if (!th) return { key: "whole", th: null, note: "no position" };
    return { key: "region:" + th.id, th, note: "" };
  }
  function applyScope(forceWhole) {
    const w = forceWhole ? { key: "whole", th: null, note: "" } : wantedScope();
    T.scope = w.th ? "region" : "whole"; T.scopeTheater = w.th; T.scopeId = w.th ? w.th.id : null; T.scopeNote = w.note;
    T._scopePend = null;
    return w.key;
  }
  // Signed distance from (u,v) to the ring boundary: + inside, - outside.
  function ringDist(u, v, ring) {
    function distSeg(px, py, ax, ay, bx, by) {
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-15;
      let t = ((px - ax) * dx + (py - ay) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }
    let d = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
      d = Math.min(d, distSeg(u, v, ring[j][0], ring[j][1], ring[i][0], ring[i][1]));
    return (typeof pointInRing === "function" && pointInRing(u, v, ring)) ? d : -d;
  }
  // Visual centre = pole of inaccessibility (point inside the ring farthest from the boundary).
  const _poleCache = new Map();
  function poleOfRing(ring, id) {
    if (id && _poleCache.has(id)) return _poleCache.get(id);
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const p of ring) { a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); }
    let best = [(a + c) / 2, (b + d) / 2], bd = -Infinity;
    const n = 40;
    for (let i = 1; i < n; i++) for (let j = 1; j < n; j++) {
      const u = a + (c - a) * i / n, v = b + (d - b) * j / n;
      const dist = ringDist(u, v, ring);
      if (dist > bd) { bd = dist; best = [u, v]; }
    }
    const su = (c - a) / n, sv = (d - b) / n;
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
      if (!i && !j) continue;
      const u = best[0] + i * su / 4, v = best[1] + j * sv / 4;
      const dist = ringDist(u, v, ring);
      if (dist > bd) { bd = dist; best = [u, v]; }
    }
    const out = { u: best[0], v: best[1], uv: best, d: bd };
    if (id) _poleCache.set(id, out);
    return out;
  }
  function regionMargin(theater, vw, z) {
    const pole = poleOfRing(theater.ring, theater.id);
    const k = typeof upx === "function" ? upx(z) : Math.pow(2, z);
    const viewShort = Math.min(vw.uw, vw.uh) / Math.max(1e-6, k);
    // Comfortably inside the ring, but never more than the region (or a slice of the view) can offer.
    return Math.max(6, Math.min(18, pole.d * 0.45, viewShort * 0.15));
  }
  // First arc-length s on the sweep whose point sits inside the scoped ring with margin.
  // Still framing (path length < 1) or a path that never enters deeply enough: use the pole.
  function regionStartAt(tbl, theater, vw, z) {
    const pole = poleOfRing(theater.ring, theater.id);
    const margin = regionMargin(theater, vw, z);
    if (!tbl || tbl.len < 1) return { s: 0, u: pole.u, v: pole.v, how: "pole-still", margin, pole: pole.d, d: pole.d };
    let found = null, best = { s: 0, d: -Infinity, p: pathAtTbl(tbl, 0) };
    const step = Math.max(4, Math.min(12, tbl.len / 80));
    for (let s = 0; s <= tbl.len + 0.01; s += step) {
      const p = pathAtTbl(tbl, Math.min(s, tbl.len));
      const dist = ringDist(p[0], p[1], theater.ring);
      const th = typeof theaterOf === "function" ? theaterOf(p[0], p[1]) : null;
      if (dist > best.d) best = { s: Math.min(s, tbl.len), d: dist, p };
      if (found == null && dist >= margin && (!th || th.id === theater.id))
        found = { s: Math.min(s, tbl.len), p, d: dist };
    }
    if (found) return { s: found.s, u: found.p[0], v: found.p[1], how: "path", margin, pole: pole.d, d: found.d };
    if (best.d > 0 && best.d >= pole.d * 0.5)
      return { s: best.s, u: best.p[0], v: best.p[1], how: "path-best", margin, pole: pole.d, d: best.d };
    const ns = nearestS(tbl, pole.u, pole.v);
    return { s: ns, u: pole.u, v: pole.v, how: "pole", margin, pole: pole.d, d: pole.d };
  }
  // Mark coverage along a skipped prefix so a late start does not drop first-pass coverage of the padded edge.
  function markPrefix(sTo) {
    if (!(sTo > 0) || !T.path || !T.cov || !T.eff) return;
    const M = buildModel();
    for (let q = 0; q < sTo; q += 3) {
      const c = pathAtTbl(T.path.tbl, q);
      T.covN += markRect(T.cov, M, c[0], c[1], T.eff[0], T.eff[1]);
    }
    T.covS = sTo;
  }
  // Choose the landing point for a My-region start / restart and set T.s to it.
  // Whole-map tours still start at s = 0.
  function regionLanding(vw, z) {
    if (T.scope === "region" && T.scopeTheater && T.path) {
      const st = regionStartAt(T.path.tbl, T.scopeTheater, vw, z);
      // Still framing: the single path point may be a padded-bbox centre that sits on a border — pin it to the pole
      // so the frame loop (which follows the path, not the fly target) cannot snap back to the edge.
      if (T.path.tbl.len < 1) {
        T.path.tbl.P[0] = [st.u, st.v];
        st.s = 0;
      }
      T.s = st.s;
      markPrefix(st.s);
      T._regionLanding = st;
      return st;
    }
    T.s = 0;
    const p = pathAtTbl(T.path.tbl, 0);
    const st = { s: 0, u: p[0], v: p[1], how: "s0" };
    T._regionLanding = st;
    return st;
  }
  // re-plan for the current scope and glide to a landing inside the new sweep (fresh coverage, sweep 1)
  function scopeRestart(flyMs) {
    T._model = null; T.path = null;
    const was = T.paused, why = T.pauseWhy;
    const { vw, z } = compute(false);
    T.dir = 1; T.v = 0; T.pass = 1; T.covS = null; T.glide = null; T.pull = null; T.dwell = null; T.dwelled.clear();
    T.region = null; T.regionShown = null;
    const st = regionLanding(vw, z);
    ownFly(centerLatLngFor(st.u, st.v, z, vw), z, flyMs);
    T.paused = was && why !== "user" ? was : false; T.pauseWhy = T.paused ? why : "";
    T.scopeRestarts = (T.scopeRestarts || 0) + 1;
  }
  function watchScope(now) {
    if (!T.on || T.scopeWanted !== "region" || T.busy || T.paused) return;   // never pull the camera away from a paused / user-held view
    if (now - (T.lastScopeCheck || 0) < SCOPE_CHECK_MS) return;
    T.lastScopeCheck = now;
    const w = wantedScope();
    if (w.key === scopeKey()) { T._scopePend = null; if (T.scopeNote !== w.note) { T.scopeNote = w.note; hudTick(true); } return; }
    if (!T._scopePend || T._scopePend.key !== w.key) { T._scopePend = { key: w.key, since: now }; return; }
    if (now - T._scopePend.since < SCOPE_CONFIRM_MS / Math.max(0.0001, T.timeScale)) return;
    const before = scopeKey();
    applyScope(false);
    scopeRestart(before.slice(0, 7) === "region:" && T.scope === "region" ? 1300 : 1500);   // region -> region: glide over
    syncUi();
  }
  function setScope(which) {
    T.scopeWanted = which === "region" ? "region" : "whole";
    pref.set("scope", T.scopeWanted);
    const before = scopeKey(), after = applyScope(false);
    if (T.on && (after !== before || !T.path)) scopeRestart(1100);
    syncUi();
    return after;
  }
  /* ===== end MY REGION scope ===== */

  /* ---------------- model: playable bounds + coverage mask ---------------- */
  function buildModel() {
    const key = (T.scope === "region" && T.scopeTheater) ? "r:" + T.scopeTheater.id : "whole";   // MY REGION
    if (T._model && T._model.key === key) return T._model;
    const theaters = (T.scope === "region" && T.scopeTheater) ? [T.scopeTheater] : THEATERS;
    let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
    for (const t of theaters) for (const p of t.ring) {
      if (p[0] < minU) minU = p[0]; if (p[0] > maxU) maxU = p[0];
      if (p[1] < minV) minV = p[1]; if (p[1] > maxV) maxV = p[1];
    }
    const PAD = 18, W = S.imgW || 1500, H = S.imgH || 1314;
    const b = { u0: Math.max(0, minU - PAD), u1: Math.min(W, maxU + PAD), v0: Math.max(0, minV - PAD), v1: Math.min(H, maxV + PAD) };
    const gu0 = Math.floor(b.u0 / CS) * CS, gv0 = Math.floor(b.v0 / CS) * CS;
    const nx = Math.ceil((b.u1 - gu0) / CS), ny = Math.ceil((b.v1 - gv0) / CS);
    const mask = new Uint8Array(nx * ny);
    const rb = theaters.map(t => {
      let a = Infinity, c = Infinity, d = -Infinity, e = -Infinity;
      for (const p of t.ring) { if (p[0] < a) a = p[0]; if (p[0] > d) d = p[0]; if (p[1] < c) c = p[1]; if (p[1] > e) e = p[1]; }
      return { t, a: a - 24, b: d + 24, c: c - 24, d: e + 24 };
    });
    const R = 18;
    let n = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const cu = gu0 + (i + 0.5) * CS, cv = gv0 + (j + 0.5) * CS;
      let hit = false;
      for (const r of rb) {
        if (cu < r.a || cu > r.b || cv < r.c || cv > r.d) continue;
        const ring = r.t.ring;
        if (pointInRing(cu, cv, ring) || pointInRing(cu + R, cv, ring) || pointInRing(cu - R, cv, ring) ||
            pointInRing(cu, cv + R, ring) || pointInRing(cu, cv - R, ring)) { hit = true; break; }
      }
      if (hit) { mask[j * nx + i] = 1; n++; }
    }
    return (T._model = { key, b, gu0, gv0, nx, ny, mask, n, theater: T.scopeTheater || null });
  }

  /* ---------------- view geometry (usable rect = map area not under the chrome) ---------------- */
  function hudRect() {
    const h = document.getElementById("zh-tour");
    return h && !h.hidden ? h.getBoundingClientRect() : null;
  }
  function usable() {
    const sz = map.getSize(), W = sz.x, H = sz.y;
    let o = null;
    try { o = overviewFitOptions(false); } catch (e) {}
    let L0 = 8, T0 = 8, R0 = 8, B0 = 8;
    if (o) { L0 = o.paddingTopLeft[0]; T0 = o.paddingTopLeft[1]; R0 = o.paddingBottomRight[0]; B0 = o.paddingBottomRight[1]; }
    const hr = hudRect();
    if (hr && hr.height) B0 = Math.max(B0, window.innerHeight - hr.top + 8);
    if (T0 + B0 + 160 > H) B0 = Math.max(8, H - T0 - 160);
    if (L0 + R0 + 160 > W) R0 = Math.max(8, W - L0 - 160);
    const uw = W - L0 - R0, uh = H - T0 - B0;
    return { W, H, L: L0, T: T0, uw, uh, cx: L0 + uw / 2, cy: T0 + uh / 2 };
  }
  function zoomFor(vw, idx) {
    const ref = Math.max(240, Math.min(vw.uw, vw.uh));
    let z = Math.log2(ref / ZOOMS[idx].span);
    z = Math.round(z * 4) / 4;
    return Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z));
  }
  const upx = z => Math.pow(2, z);                      // screen px per map unit (CRS.Simple, scale 1)

  /* ---------------- path: serpentine rows + smooth turns ---------------- */
  // axes: "h" rows run along u (east-west), "v" rows run along v.
  function makeRows(M, axis, effAlong, effAcross) {
    const along0 = axis === "h" ? M.gu0 : M.gv0, across0 = axis === "h" ? M.gv0 : M.gu0;
    const nA = axis === "h" ? M.nx : M.ny, nC = axis === "h" ? M.ny : M.nx;
    const at = (a, c) => axis === "h" ? M.mask[c * M.nx + a] : M.mask[a * M.nx + c];
    let c0 = nC, c1 = -1;
    for (let c = 0; c < nC; c++) for (let a = 0; a < nA; a++) if (at(a, c)) { if (c < c0) c0 = c; if (c > c1) c1 = c; break; }
    const lo = across0 + c0 * CS, hi = across0 + (c1 + 1) * CS;
    const range = hi - lo - effAcross;
    const nRows = range <= 1 ? 1 : Math.ceil(range / (effAcross * (1 - OVERLAP))) + 1;
    const rows = [];
    for (let r = 0; r < nRows; r++) {
      const y = nRows === 1 ? (lo + hi) / 2 : lo + effAcross / 2 + range * r / (nRows - 1);
      const cA = Math.max(0, Math.floor((y - effAcross / 2 - across0) / CS)), cB = Math.min(nC - 1, Math.ceil((y + effAcross / 2 - across0) / CS) - 1);
      let am = nA, aM = -1;
      for (let c = cA; c <= cB; c++) for (let a = 0; a < nA; a++) if (at(a, c)) { if (a < am) am = a; break; }
      for (let c = cA; c <= cB; c++) for (let a = nA - 1; a >= 0; a--) if (at(a, c)) { if (a > aM) aM = a; break; }
      if (aM < 0) continue;
      const alo = along0 + am * CS, ahi = along0 + (aM + 1) * CS;
      let s = alo + effAlong / 2, e = ahi - effAlong / 2;
      if (s > e) s = e = (alo + ahi) / 2;
      rows.push({ y, a: s, b: e });
    }
    return rows;
  }
  function serpentine(rows, startHigh, ext) {
    const V = [];
    let high = startHigh;                               // true: this row is traversed from high to low
    const n = rows.length;
    const first = rows[0];
    V.push([high ? first.b + ext : first.a - ext, first.y]);
    for (let i = 0; i < n; i++) {
      const r = rows[i], nx = rows[i + 1];
      // this row ends on the low side when travelling high->low
      const endLow = high;
      let X;
      if (nx) X = endLow ? Math.min(r.a, nx.a) - ext : Math.max(r.b, nx.b) + ext;
      else X = endLow ? r.a - ext : r.b + ext;
      V.push([X, r.y]);
      if (nx) V.push([X, nx.y]);
      high = !high;
    }
    return V;
  }
  function dedupe(P) {
    const o = [];
    for (const p of P) { const q = o[o.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.75) o.push(p); }
    return o;
  }
  function roundCorners(P, dmax) {
    if (P.length < 3) return P.slice();
    const out = [P[0]];
    for (let i = 1; i < P.length - 1; i++) {
      const a = P[i - 1], v = P[i], b = P[i + 1];
      const l1 = Math.hypot(v[0] - a[0], v[1] - a[1]), l2 = Math.hypot(b[0] - v[0], b[1] - v[1]);
      const d = Math.min(dmax, l1 * 0.5, l2 * 0.5);
      const A = [v[0] + (a[0] - v[0]) * d / l1, v[1] + (a[1] - v[1]) * d / l1];
      const B = [v[0] + (b[0] - v[0]) * d / l2, v[1] + (b[1] - v[1]) * d / l2];
      out.push(A);
      const steps = Math.max(8, Math.min(48, Math.ceil(d / 3)));
      for (let k = 1; k < steps; k++) {
        const t = k / steps, m = 1 - t;
        out.push([m * m * A[0] + 2 * m * t * v[0] + t * t * B[0], m * m * A[1] + 2 * m * t * v[1] + t * t * B[1]]);
      }
      out.push(B);
    }
    out.push(P[P.length - 1]);
    return out;
  }
  function toUV(V, axis) { return axis === "h" ? V : V.map(p => [p[1], p[0]]); }
  function arcTable(P) {
    const cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    return { P, cum, len: cum[cum.length - 1] };
  }
  function coverageOf(tbl, M, effW, effH) {
    const cov = new Uint8Array(M.mask.length);
    let c = 0;
    const step = 5;
    for (let s = 0; s <= tbl.len + 0.01; s += step) {
      const p = pathAtTbl(tbl, Math.min(s, tbl.len));
      c += markRect(cov, M, p[0], p[1], effW, effH);
    }
    return { cov, covered: c };
  }
  function markRect(cov, M, u, v, w, h) {
    const i0 = Math.max(0, Math.ceil((u - w / 2 - M.gu0) / CS - 0.5)), i1 = Math.min(M.nx - 1, Math.floor((u + w / 2 - M.gu0) / CS - 0.5));
    const j0 = Math.max(0, Math.ceil((v - h / 2 - M.gv0) / CS - 0.5)), j1 = Math.min(M.ny - 1, Math.floor((v + h / 2 - M.gv0) / CS - 0.5));
    let n = 0;
    for (let j = j0; j <= j1; j++) { const o = j * M.nx; for (let i = i0; i <= i1; i++) { const k = o + i; if (M.mask[k] && !cov[k]) { cov[k] = 1; n++; } } }
    return n;
  }
  function pathAtTbl(tbl, s) {
    const { P, cum } = tbl;
    if (s <= 0) return [P[0][0], P[0][1], 0];
    if (s >= tbl.len) { const n = P.length; return [P[n - 1][0], P[n - 1][1], 0]; }
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const seg = cum[hi] - cum[lo] || 1, t = (s - cum[lo]) / seg;
    return [P[lo][0] + (P[hi][0] - P[lo][0]) * t, P[lo][1] + (P[hi][1] - P[lo][1]) * t, Math.atan2(P[hi][1] - P[lo][1], P[hi][0] - P[lo][0])];
  }

  // Build the whole sweep for a given effective view size (map units). `from` = current view centre (to pick the nearest start corner).
  function buildPath(effW, effH, from) {
    const M = buildModel();
    let best = null;
    for (const axis of ["h", "v"]) {
      const eA = axis === "h" ? effW : effH, eC = axis === "h" ? effH : effW;
      const rows = makeRows(M, axis, eA, eC);
      if (!rows.length) continue;
      for (const rev of [false, true]) for (const startHigh of [false, true]) {
        const rr = rev ? rows.slice().reverse() : rows;
        let ext = 0, tbl = null, cv = null;
        for (let iter = 0; iter < 8; iter++) {
          const V = dedupe(toUV(serpentine(rr, startHigh, ext), axis));
          const dmax = Math.max(24, (eC * (1 - OVERLAP)) / 2);
          tbl = arcTable(roundCorners(V, dmax));
          cv = coverageOf(tbl, M, effW, effH);
          if (cv.covered >= M.n) break;
          ext += Math.max(6, eA * 0.04);
        }
        const st = tbl.P[0];
        const dist = from ? Math.hypot(st[0] - from[0], st[1] - from[1]) : 0;
        let borderPen = 0;
        if (T.scopeTheater) {                                 // MY REGION: prefer a start that is already inside the ring
          const rd = ringDist(st[0], st[1], T.scopeTheater.ring);
          const th = typeof theaterOf === "function" ? theaterOf(st[0], st[1]) : null;
          if (rd < 12 || (th && th.id !== T.scopeTheater.id)) borderPen = 5e4 + (12 - rd) * 400;
        }
        const score = tbl.len + dist * 0.6 + (cv.covered < M.n ? 1e6 : 0) + borderPen;
        if (!best || score < best.score) best = { score, tbl, axis, rev, startHigh, ext, covered: cv.covered, rows: rr.length };
      }
    }
    return best;
  }

  // region runs along the path (for skip next/previous and for tests)
  function regionRuns(tbl) {
    const runs = [];
    for (let s = 0; s <= tbl.len; s += 8) {
      const p = pathAtTbl(tbl, s), th = theaterOf(p[0], p[1]);
      const id = th ? th.id : null;
      const last = runs[runs.length - 1];
      if (last && last.id === id) last.end = s; else runs.push({ id, name: th ? th.name : "", start: s, end: s });
    }
    // fold runs shorter than ~70 units into their neighbour so skipping never lands on a sliver
    const out = [];
    for (const r of runs) {
      const last = out[out.length - 1];
      if (last && (r.end - r.start < 70 || last.id === r.id)) last.end = r.end; else out.push(Object.assign({}, r));
    }
    if (out.length > 1 && out[0].end - out[0].start < 70) { out[1].start = 0; out.shift(); }
    return out;
  }

  /* ---------------- camera ---------------- */
  function paneOrigin() { return map.getPixelOrigin(); }
  // pane position (px) that puts map point (u,v) on the usable centre
  function panePosFor(u, v, z, vw) {
    const wp = map.project(ll(u, v), z);                // fractional world pixel
    const o = paneOrigin();
    return [vw.cx - (wp.x - o.x), vw.cy - (wp.y - o.y)];
  }
  function setPane(x, y) { L.DomUtil.setPosition(map.getPane("mapPane"), L.point(x, y)); }
  function getPane() { const p = L.DomUtil.getPosition(map.getPane("mapPane")) || L.point(0, 0); return [p.x, p.y]; }
  function centerUV() {            // map point under the usable centre right now (no pane-origin rounding)
    const vw = usable(), p = getPane(), o = paneOrigin();
    const wx = vw.cx - p[0] + o.x, wy = vw.cy - p[1] + o.y;
    const ln = map.unproject(L.point(wx, wy), map.getZoom());
    return [ln.lng / (S.scale || 1), -ln.lat / (S.scale || 1)];
  }
  function fireMoveEnd() { T.lastEnd = performance.now(); map.fire("moveend"); }

  /* ---------------- engine ---------------- */
  function compute(keepCov) {
    const vw = usable();
    const z = scopeZoom(vw, zoomFor(vw, T.zoomIdx));   // MY REGION (identity unless REGION_SPAN_FRAC > 0)
    const k = upx(z);
    const effW = vw.uw / k * (1 - 2 * SHRINK), effH = vw.uh / k * (1 - 2 * SHRINK);
    const from = T.path ? null : centerUV();
    const frac = 0;
    const best = buildPath(effW, effH, from);
    T.path = best; T.len = best.tbl.len; T.zoom = z; T.eff = [effW, effH];
    if (T.scope === "region" && T.scopeTheater && best.tbl.len < 1) {   // MY REGION: still framing → visual centre, not bbox/border
      const pole = poleOfRing(T.scopeTheater.ring, T.scopeTheater.id);
      best.tbl.P[0] = [pole.u, pole.v];
    }
    T.runs = regionRuns(best.tbl);
    T.s = Math.min(T.len, frac * T.len);
    const M = buildModel();
    if (!keepCov || !T.cov) { T.cov = new Uint8Array(M.mask.length); T.covN = 0; }
    T.maskN = M.n; T.covS = null; T.vw0 = vw;
    return { vw, z };
  }
  function tourBounds() { return zhImageBounds().pad(1.5); }
  const origApplyMax = window.zhApplyMaxBounds;
  function patchedApplyMax() { if (T.on) { try { map.setMaxBounds(tourBounds()); } catch (e) {} } else if (origApplyMax) origApplyMax(); }

  function ownFly(center, z, ms) {
    const id = ++T.flyId;
    T.own = 1; T.busy = true;
    try { map.stop(); } catch (e) {}                      // flush any stale animation first (its events fire now, flagged as ours)
    let done = false;
    const finish = () => {
      if (done) return; done = true; map.off("moveend", onEnd);
      if (id !== T.flyId) return;
      T.own = 0; T.busy = false; T.last = performance.now(); T.resizeUntil = T.last + 250;
    };
    // only OUR flight's arrival counts: right zoom and the target centred (another feature's moveend mid-flight is ignored)
    const onEnd = () => {
      if (Math.abs(map.getZoom() - z) > 0.01) return;
      const a = map.project(map.getCenter(), z), b = map.project(center, z);
      if (Math.hypot(a.x - b.x, a.y - b.y) < 2.5) finish();
    };
    const reduced = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) { map.setView(center, z, { animate: false }); finish(); return; }
    map.flyTo(center, z, { duration: ms / 1000, easeLinearity: 0.25 });
    map.on("moveend", onEnd);
    setTimeout(finish, ms + 1800);
  }
  function centerLatLngFor(u, v, z, vw) {   // map centre so that (u,v) lands on the usable centre
    const wp = map.project(ll(u, v), z);
    return map.unproject(L.point(wp.x + (vw.W / 2 - vw.cx), wp.y + (vw.H / 2 - vw.cy)), z);
  }

  function start() {
    if (T.on) return;
    if (typeof closeTheaters === "function" && S.focusedTheater) closeTheaters();
    try { map.closePopup(); } catch (e) {}
    T.on = true; T.paused = false; T.pauseWhy = ""; T.v = 0; T.dir = 1; T.pass = 1; T.glide = null; T.pull = null; T.dwell = null; T.dwelled.clear();
    T.path = null; T.region = null; T.regionShown = null; T.regionName = "";
    T._model = null; applyScope(false);   // MY REGION
    try { if (window.MusterTour && MusterTour.on) MusterTour.stop(); } catch (e) {}
    if (window.zhTourChrome) zhTourChrome.occupy();
    S._zhNoClamp = true; window.zhApplyMaxBounds = patchedApplyMax;
    document.body.classList.add("zh-tour-on");
    showHud(true);
    try { map.setMaxBounds(tourBounds()); } catch (e) {}
    const cur = centerUV();
    const { vw, z } = compute(false);
    const st = regionLanding(vw, z);
    const d = Math.hypot(cur[0] - st.u, cur[1] - st.v);
    ownFly(centerLatLngFor(st.u, st.v, z, vw), z, Math.max(900, Math.min(2200, 700 + d * 1.4 + Math.abs(map.getZoom() - z) * 350)));
    T.last = performance.now(); T.lastEnd = T.last;
    cancelAnimationFrame(T.raf); T.raf = requestAnimationFrame(frame);
    syncUi();
    window.dispatchEvent(new CustomEvent("zhtour", { detail: { on: true } }));
  }
  function stop() {
    if (!T.on) return;
    T.on = false; T.paused = false; cancelAnimationFrame(T.raf);
    T.glide = null; T.pull = null; T.dwell = null;
    S._zhNoClamp = false; window.zhApplyMaxBounds = origApplyMax;
    document.body.classList.remove("zh-tour-on");
    showHud(false);
    fireMoveEnd();
    if (window.zhTourChrome) zhTourChrome.release();
    try { if (origApplyMax) origApplyMax(); } catch (e) {}
    syncUi();
    window.dispatchEvent(new CustomEvent("zhtour", { detail: { on: false } }));
  }
  function toggle() { T.on ? stop() : start(); }

  function pause(why) {
    if (!T.on) return;
    T.paused = true; T.pauseWhy = why || "button";
    if (why === "user") { T.v = 0; T.glide = null; T.pull = null; T.dwell = null; }
    syncUi();
  }
  function resume() {
    if (!T.on) return;
    if (T.paused && T.pauseWhy === "user") {
      // glide back to where Tour stopped, then carry on
      const vw = usable(), z = T.zoom;
      const p = pathAtTbl(T.path.tbl, T.s);
      if (Math.abs(map.getZoom() - z) > 0.01) {
        const cur = centerUV(), d = Math.hypot(cur[0] - p[0], cur[1] - p[1]);
        ownFly(centerLatLngFor(p[0], p[1], z, vw), z, Math.max(900, Math.min(2200, 700 + d * 1.2 + Math.abs(map.getZoom() - z) * 350)));
      } else {
        const want = panePosFor(p[0], p[1], z, vw), have = getPane();
        const dx = have[0] - want[0], dy = have[1] - want[1], dist = Math.hypot(dx, dy);
        if (dist > 1.5) T.pull = { dx, dy, t: 0, dur: Math.max(0.7, Math.min(1.8, dist / 900 + 0.5)) };
      }
    }
    T.paused = false; T.pauseWhy = ""; T.last = performance.now();
    syncUi();
  }
  function togglePause() { if (!T.on) { start(); return; } T.paused ? resume() : pause("button"); }

  function runIndexAt(s) {
    const r = T.runs; for (let i = 0; i < r.length; i++) if (s <= r[i].end + 0.001) return i; return r.length - 1;
  }
  // next / previous region in the direction the sweep is travelling
  function skip(dirn) {
    if (!T.on || !T.runs || !T.path || T.busy) return;
    const R = T.runs, n = R.length, i = runIndexAt(T.s), cur = R[i];
    let target;
    if (T.dir > 0) {
      if (dirn > 0) target = i + 1 < n ? R[i + 1].start : R[0].start;
      else target = T.s - cur.start > 60 ? cur.start : (i > 0 ? R[i - 1].start : cur.start);
    } else {
      if (dirn > 0) target = i > 0 ? R[i - 1].end : R[n - 1].end;
      else target = cur.end - T.s > 60 ? cur.end : (i + 1 < n ? R[i + 1].end : cur.end);
    }
    if (Math.abs(map.getZoom() - T.zoom) > 0.01) { T.s = target; resume(); return; }
    const vw = usable(), a = pathAtTbl(T.path.tbl, T.s), have = getPane(), was = panePosFor(a[0], a[1], T.zoom, vw);
    const dur = Math.max(0.9, Math.min(2.6, 0.7 + Math.abs(target - T.s) / (Math.max(1, T.speedUnits || 60) * 7)));
    T.dwell = null; T.v = 0;
    T.glide = { s0: T.s, s1: target, t: 0, dur };
    const dx = have[0] - was[0], dy = have[1] - was[1];
    T.pull = Math.hypot(dx, dy) > 1.5 ? { dx, dy, t: 0, dur, noCov: true } : null;
    syncUi();
  }

  function speedUnits(vw) {
    const ref = Math.max(300, Math.min(1000, Math.min(vw.uw, vw.uh)));
    return SPEEDS[T.speed].f * ref / upx(T.zoom);
  }
  const easeIO = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function candidates() {
    const c = [];
    try {
      if (typeof LV !== "undefined" && LV.on) for (const [id, rec] of LV.markers) {
        const f = rec.fight; if (!f || f.u == null || rec.goneAt) continue;
        const st = rec.st || (typeof lvState === "function" ? lvState(rec) : null);
        if (st && st.active === false) continue;
        const th = theaterOf(f.u, f.v);
        c.push({ key: "lv:" + id, u: f.u, v: f.v, label: "Live fight" + (th ? " · " + th.name : "") });
      }
      if (typeof window.zhHotspotList === "function") for (const h of window.zhHotspotList().slice(0, 6)) {
        if (h.n6 > 0) c.push({ key: "hs:" + Math.round(h.u / 20) + ":" + Math.round(h.v / 20), u: h.u, v: h.v, label: "Hotspot · " + (h.name || "fights") });
      }
    } catch (e) {}
    return c;
  }

  function frame(ts) {
    if (!T.on) return;
    T.raf = requestAnimationFrame(frame);
    const now = ts || performance.now();
    let dt = Math.min(0.05, Math.max(0, (now - T.last) / 1000)) * T.timeScale; T.last = now;
    if (T.busy || !T.path) return;
    T.frames++;
    const vw = usable(), z = T.zoom;
    if (Math.abs(map.getZoom() - z) > 0.01) return;      // someone else owns the zoom (user gesture handler pauses us)
    const su = speedUnits(vw); T.speedUnits = su;
    if (T.vw0 && !T._rt && (Math.abs(vw.uw - T.vw0.uw) > 30 || Math.abs(vw.uh - T.vw0.uh) > 30)) scheduleRebuild();   // layout changed (drawer, panel, rotate): re-plan the sweep

    // 1) arc position
    if (T.glide) {
      const g = T.glide; g.t += dt / g.dur;
      const k = easeIO(Math.min(1, g.t));
      T.s = g.s0 + (g.s1 - g.s0) * k;
      if (g.t >= 1) { T.s = g.s1; T.glide = null; T.v = 0; }
    } else if (T.len < 1) { T.v = 0; T.s = 0;            // MY REGION: whole region fits in one view -> hold the framing, no pass spin
    } else {
      if (T.dwell && now >= T.dwell.until) T.dwell = null;
      let target = (T.paused || T.dwell) ? 0 : su;
      const remaining = T.dir > 0 ? T.len - T.s : T.s;
      const A = su / 0.7;                                        // never accelerate harder than this (units/s^2)
      if (!T.paused) target = Math.min(target, Math.max(su * 0.04, Math.sqrt(Math.max(0, 2 * A * 0.8 * remaining))));   // ease out into path ends (never quite stops short of the end)
      const tau = target > T.v ? TAU_UP : TAU_DN;
      const dv = (target - T.v) * (1 - Math.exp(-dt / tau));
      T.v += Math.max(-A * dt, Math.min(A * dt, dv));
      if (target === 0 && T.v < Math.max(0.05, su * 0.02)) T.v = 0;   // settle to a dead stop (paused / dwelling)
      T.s += T.dir * T.v * dt;
      if (T.dir > 0 && T.s >= T.len - 0.4) { T.s = T.len; markCoverage(pathAtTbl(T.path.tbl, T.s)); T.dir = -1; T.v = 0; endPass(); }
      else if (T.dir < 0 && T.s <= 0.4) { T.s = 0; markCoverage(pathAtTbl(T.path.tbl, T.s)); T.dir = 1; T.v = 0; endPass(); }
    }

    // 2) camera. While the user has taken over (dragged/zoomed and not yet resumed) the map is theirs: never touch it.
    const p = pathAtTbl(T.path.tbl, T.s);
    if (T.paused && T.pauseWhy === "user" && !T.glide && !T.pull) { if (now - T.lastHud > 120) { T.lastHud = now; hudTick(); } return; }
    const want = panePosFor(p[0], p[1], z, vw);
    let px = want[0], py = want[1];
    if (T.pull) {
      T.pull.t += dt / T.pull.dur;
      const k = 1 - easeIO(Math.min(1, T.pull.t));
      px += T.pull.dx * k; py += T.pull.dy * k;
      if (T.pull.t >= 1) T.pull = null;
    }
    setPane(px, py);

    // 3) coverage, region, smart dwell
    markCoverage(p);
    const th = theaterOf(p[0], p[1]);
    const rid = th ? th.id : null;
    if (rid !== T.region) { T.region = rid; T.regionSince = now; }
    if (T.regionShown == null || (T.region !== T.regionShown && now - T.regionSince > 550)) { T.regionShown = T.region; T.regionName = th ? th.name : ""; }
    if (T.smart && !T.paused && !T.glide && !T.dwell && T.v > 0) {
      for (const c of candidates()) {
        if (T.dwelled.has(c.key)) continue;
        const dd = Math.hypot(c.u - p[0], c.v - p[1]);
        if (Math.abs(c.u - p[0]) < T.eff[0] * 0.32 && Math.abs(c.v - p[1]) < T.eff[1] * 0.32 && dd < Math.min(T.eff[0], T.eff[1]) * 0.22) {
          T.dwelled.add(c.key); T.dwell = { until: now + 3200 / Math.max(0.0001, T.timeScale), label: c.label, key: c.key }; break;
        }
      }
    }
    watchScope(now);   // MY REGION
    if (now - T.lastEnd > MOVEEND_MS) fireMoveEnd();
    if (now - T.lastHud > 120) { T.lastHud = now; hudTick(); }
  }
  function markCoverage(p) {
    if ((!T.paused || T.glide) && !(T.pull && T.pull.noCov)) {
      // mark every spot passed since the last frame (not just where we are now), so a dropped frame never leaves a gap
      const M = buildModel(), s0 = T.covS == null ? T.s : T.covS;
      const a = Math.min(s0, T.s), bb = Math.max(s0, T.s);
      for (let q = a; q < bb; q += 3) { const c = pathAtTbl(T.path.tbl, q); T.covN += markRect(T.cov, M, c[0], c[1], T.eff[0], T.eff[1]); }
      const cu = T.pull ? centerUV() : p;
      T.covN += markRect(T.cov, M, cu[0], cu[1], T.eff[0], T.eff[1]);
    }
    T.covS = T.s;
  }
  function endPass() {
    T.covS = null; T.lastPassPct = T.percent(); T.passLog.push(Math.round(T.lastPassPct * 100) / 100); T.pass++; T.cov.fill(0); T.covN = 0; T.dwelled.clear(); fireMoveEnd();
  }

  /* ---------------- user interaction => pause ---------------- */
  const mapEl = map.getContainer();
  ["pointerdown", "wheel", "touchstart", "dblclick"].forEach(ev => mapEl.addEventListener(ev, e => { if (T.on) { if (T.busy) { T.flyId++; try { map.stop(); } catch (x) {} T.busy = false; T.own = 0; } pause("user"); } }, { passive: true, capture: true }));
  map.on("movestart zoomstart dragstart", e => {
    if (!T.on || T.own || performance.now() < T.resizeUntil) return;
    pause("user");
  });
  function nearestS(tbl, u, v) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < tbl.P.length; i++) { const d = (tbl.P[i][0] - u) ** 2 + (tbl.P[i][1] - v) ** 2; if (d < bd) { bd = d; best = i; } }
    return tbl.cum[best];
  }
  // rebuild the sweep for a new view size / zoom and stay at the same spot of the Zone
  function rebuild(flyMs, keepCov) {
    const p0 = T.path ? pathAtTbl(T.path.tbl, T.s) : centerUV(), dir = T.dir, was = T.paused, why = T.pauseWhy;
    const { vw, z } = compute(!!keepCov);
    T.s = nearestS(T.path.tbl, p0[0], p0[1]); T.dir = dir;
    T.glide = null; T.pull = null; T.v = 0;
    const p = pathAtTbl(T.path.tbl, T.s);
    if (flyMs || Math.abs(map.getZoom() - z) > 0.01) ownFly(centerLatLngFor(p[0], p[1], z, vw), z, flyMs || 700);
    else {                                              // same zoom: ease the camera to its new spot instead of snapping
      const w = panePosFor(p[0], p[1], z, vw), h = getPane(), dx = h[0] - w[0], dy = h[1] - w[1];
      setPane(h[0], h[1]);
      if (Math.hypot(dx, dy) > 0.5) T.pull = { dx, dy, t: 0, dur: 0.6, noCov: false };
    }
    T.paused = was; T.pauseWhy = why;
  }
  function scheduleRebuild() {
    if (!T.on) return;
    T.resizeUntil = performance.now() + 900;
    clearTimeout(T._rt); T._rt = setTimeout(() => { T._rt = null; if (T.on && !T.busy) rebuild(0, true); }, 250);
  }
  window.addEventListener("resize", scheduleRebuild);
  window.addEventListener("orientationchange", scheduleRebuild);

  /* ---------------- HUD + FAB ---------------- */
  const css = `
#btn-tour svg { width: 22px; height: 22px; display: block; margin: auto; }
html.short #btn-tour svg { width: 19px; height: 19px; }
#zh-tour { position: fixed; z-index: 805; left: 50%; transform: translateX(-50%); bottom: calc(var(--peek) + 14px + var(--safe-b));
  width: min(640px, calc(100vw / var(--z, 1) - 230px)); box-sizing: border-box; padding: 8px 10px 9px; border-radius: 10px;
  background: var(--panel); border: 1px solid var(--line); border-top: 2px solid var(--accent); color: var(--text);
  box-shadow: 0 10px 28px rgba(0,0,0,.55); font-family: var(--display, system-ui); user-select: none; -webkit-user-select: none; touch-action: manipulation; }
#zh-tour[hidden] { display: none; }
@media (min-width: 700px) { #zh-tour { zoom: var(--z, 1); } }
@media (max-width: 699px) { #zh-tour { left: 10px; right: 66px; width: auto; transform: none; bottom: calc(var(--peek) + 62px + var(--safe-b)); padding: 7px 8px 8px; } }
#zh-tour .zt-row { display: flex; align-items: center; gap: 6px; }
#zh-tour .zt-b { appearance: none; flex: 0 0 auto; width: 40px; height: 40px; border-radius: 8px; border: 1px solid var(--line); background: rgba(255,255,255,.04);
  color: var(--text); padding: 0; display: grid; place-items: center; cursor: pointer; -webkit-tap-highlight-color: transparent; }
#zh-tour .zt-b svg { width: 20px; height: 20px; display: block; }
#zh-tour .zt-b:hover { border-color: var(--accent); }
#zh-tour .zt-b:focus-visible, #zh-tour .zt-seg button:focus-visible, #zh-tour .zt-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
#zh-tour .zt-play { background: rgba(255,255,255,.07); }
#zh-tour.is-paused .zt-play { background: var(--accent); color: #1a1406; border-color: var(--accent); }
#zh-tour .zt-b[aria-expanded="true"] { border-color: var(--accent); color: var(--accent); }
#zh-tour .zt-info { flex: 1 1 auto; min-width: 0; padding: 0 4px; }
#zh-tour .zt-region { font: 700 15px/1.15 var(--display, system-ui); letter-spacing: .02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-transform: uppercase; }
#zh-tour .zt-scope { margin: 6px 2px 0; }
#zh-tour .zt-scope .zt-seg { width: 100%; }
#zh-tour .zt-scope .zt-seg button { flex: 1 1 0; }
#zh-tour .zt-sub { font: 600 10.5px/1.25 var(--mono, monospace); letter-spacing: .06em; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-transform: uppercase; margin-top: 2px; }
#zh-tour.is-paused .zt-sub { color: var(--accent); }
#zh-tour .zt-bar { height: 3px; margin: 7px 2px 0; background: rgba(255,255,255,.1); border-radius: 2px; overflow: hidden; }
#zh-tour .zt-bar i { display: block; height: 100%; width: 0; background: var(--accent); border-radius: 2px; }
#zh-tour .zt-opts { margin-top: 8px; flex-wrap: wrap; gap: 8px 12px; }
#zh-tour .zt-opts[hidden] { display: none; }
#zh-tour .zt-grp { display: flex; align-items: center; gap: 6px; }
#zh-tour .zt-grp > span { font: 700 10px/1 var(--mono, monospace); letter-spacing: .12em; color: var(--muted); text-transform: uppercase; }
#zh-tour .zt-seg { display: inline-flex; border: 1px solid var(--line); border-radius: 7px; overflow: hidden; }
#zh-tour .zt-seg button, #zh-tour .zt-chip { appearance: none; border: 0; background: transparent; color: var(--text); font: 700 12px/1 var(--mono, monospace); letter-spacing: .04em;
  padding: 0 11px; min-height: 36px; cursor: pointer; -webkit-tap-highlight-color: transparent; }
#zh-tour .zt-seg button + button { border-left: 1px solid var(--line); }
#zh-tour .zt-seg button[aria-pressed="true"] { background: var(--accent); color: #1a1406; }
#zh-tour .zt-chip { border: 1px solid var(--line); border-radius: 7px; }
#zh-tour .zt-chip[aria-pressed="true"] { background: var(--accent); color: #1a1406; border-color: var(--accent); }
@media (max-width: 699px) { #zh-tour .zt-b { width: 42px; height: 42px; } #zh-tour .zt-seg button, #zh-tour .zt-chip { min-height: 40px; padding: 0 10px; } #zh-tour .zt-region { font-size: 14px; } }
html.short #zh-tour .zt-b { width: 36px; height: 36px; }
html.short #zh-tour .zt-seg button, html.short #zh-tour .zt-chip { min-height: 32px; }
body.zh-tour-on #legend:not(.collapsed) { display: none; }
`;
  const ICON = {
    prev: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4.5v16H6zM13.5 4H18v16h-4.5z"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    tour: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5h13a3 3 0 0 1 0 6H6a3 3 0 0 0 0 6h11"/><path d="M15 14l3 3-3 3"/></svg>'
  };
  let hud = null;
  function mount() {
    if (document.getElementById("zh-tour")) return;
    const st = document.createElement("style"); st.id = "zh-tour-css"; st.textContent = css; document.head.appendChild(st);
    const fabs = document.getElementById("fabs");
    if (fabs) {
      const b = document.createElement("button");
      b.id = "btn-tour"; b.className = "fab"; b.type = "button"; b.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-label", "Zone tour (T)"); b.title = "Zone tour: zoomed sweep of the whole Zone (T)";
      b.innerHTML = ICON.tour;
      const fit = document.getElementById("btn-fit");
      fabs.insertBefore(b, fit ? fit.nextSibling : null);
      b.addEventListener("click", () => { toggle(); b.blur(); });
    }
    hud = document.createElement("div");
    hud.id = "zh-tour"; hud.hidden = true; hud.setAttribute("role", "region"); hud.setAttribute("aria-label", "Zone tour controls");
    hud.innerHTML = `
      <div class="zt-row zt-main">
        <button type="button" class="zt-b" data-a="prev" aria-label="Previous region (Left arrow)" title="Previous region (←)">${ICON.prev}</button>
        <button type="button" class="zt-b zt-play" data-a="play" aria-label="Pause tour (Space)" title="Pause / resume (Space)">${ICON.pause}</button>
        <button type="button" class="zt-b" data-a="next" aria-label="Next region (Right arrow)" title="Next region (→)">${ICON.next}</button>
        <div class="zt-info" aria-live="off"><div class="zt-region">Zone tour</div><div class="zt-sub">Starting…</div></div>
        <button type="button" class="zt-b" data-a="opts" aria-label="Tour options" aria-expanded="false" title="Speed, zoom, smart dwell">${ICON.gear}</button>
        <button type="button" class="zt-b" data-a="close" aria-label="End tour (Esc)" title="End tour (Esc)">${ICON.close}</button>
      </div>
      <div class="zt-row zt-scope">
        <div class="zt-seg" data-g="scope" role="group" aria-label="Tour scope">
          <button type="button" data-s="whole" aria-pressed="true" title="Sweep the whole Zone (R)">Whole map</button>
          <button type="button" data-s="region" aria-pressed="false" title="Sweep the region you are in (R)">My region</button>
        </div>
      </div>
      <div class="zt-bar" role="progressbar" aria-label="Map covered" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
      <div class="zt-row zt-opts" hidden>
        <div class="zt-grp"><span>Speed</span><div class="zt-seg" data-g="speed" role="group" aria-label="Speed">${SPEEDS.map((s, i) => `<button type="button" data-i="${i}" aria-pressed="false" title="${s.n} (S cycles)">${s.n}</button>`).join("")}</div></div>
        <div class="zt-grp"><span>Zoom</span><div class="zt-seg" data-g="zoom" role="group" aria-label="Zoom level">${ZOOMS.map((s, i) => `<button type="button" data-i="${i}" aria-pressed="false" title="${s.n} (${i + 1})">${s.n}</button>`).join("")}</div></div>
        <button type="button" class="zt-chip" data-a="smart" aria-pressed="false" title="Pause briefly on live fights and hotspots it passes (D)">Smart</button>
      </div>`;
    document.body.appendChild(hud);
    if (window.ResizeObserver) { let lastH = 0; new ResizeObserver(es => { const h = Math.round(es[0].contentRect.height); if (lastH && Math.abs(h - lastH) > 2 && T.on) scheduleRebuild(); if (h) lastH = h; }).observe(hud); }
    hud.addEventListener("click", ev => {
      const el = ev.target.closest("button"); if (!el) return;
      const a = el.dataset.a, g = el.parentElement && el.parentElement.dataset.g;
      if (a === "prev") skip(-1); else if (a === "next") skip(1);
      else if (a === "play") togglePause(); else if (a === "close") stop();
      else if (a === "opts") { T.optsOpen = !T.optsOpen; pref.set("opts", T.optsOpen); syncUi(); }
      else if (a === "smart") setSmart(!T.smart);
      else if (g === "scope") setScope(el.dataset.s);
      else if (g === "speed") setSpeed(+el.dataset.i); else if (g === "zoom") setZoom(+el.dataset.i);
      if (ev.detail > 0) el.blur();
    });
    syncUi();
  }
  function showHud(on) {
    if (!hud) return;
    hud.hidden = !on;
    if (on && T.optsOpen == null) T.optsOpen = window.innerWidth >= 1000 && window.innerHeight >= 600;
    if (on) syncUi();
  }
  function setSpeed(i) { T.speed = ((i % 3) + 3) % 3; pref.set("speed", T.speed); syncUi(); }
  function setSmart(b) { T.smart = !!b; pref.set("smart", T.smart); if (!T.smart) T.dwell = null; syncUi(); }
  function setZoom(i) {
    T.zoomIdx = Math.max(0, Math.min(2, i)); pref.set("zoom", T.zoomIdx); syncUi();
    if (T.on && T.path) rebuild(1100);
  }
  function syncUi() {
    const b = document.getElementById("btn-tour");
    if (b) { b.classList.toggle("on", T.on); b.setAttribute("aria-pressed", String(T.on)); }
    if (!hud) return;
    hud.classList.toggle("is-paused", T.on && T.paused);
    const pb = hud.querySelector(".zt-play");
    pb.innerHTML = T.paused ? ICON.play : ICON.pause;
    pb.setAttribute("aria-label", T.paused ? "Resume tour (Space)" : "Pause tour (Space)");
    pb.title = T.paused ? "Resume from where it stopped (Space)" : "Pause (Space)";
    hud.querySelectorAll('[data-g="speed"] button').forEach((x, i) => x.setAttribute("aria-pressed", String(i === T.speed)));
    hud.querySelectorAll('[data-g="zoom"] button').forEach((x, i) => x.setAttribute("aria-pressed", String(i === T.zoomIdx)));
    hud.querySelector('[data-a="smart"]').setAttribute("aria-pressed", String(T.smart));
    hud.querySelectorAll('[data-g="scope"] button').forEach(x => x.setAttribute("aria-pressed", String(x.dataset.s === T.scopeWanted)));
    const ob = hud.querySelector('[data-a="opts"]'); ob.setAttribute("aria-expanded", String(!!T.optsOpen));
    hud.querySelector(".zt-opts").hidden = !T.optsOpen;
    hudTick(true);
  }
  function hudTick(force) {
    if (!hud || hud.hidden) return;
    const reg = hud.querySelector(".zt-region"), sub = hud.querySelector(".zt-sub"), bar = hud.querySelector(".zt-bar");
    const pct = T.maskN ? Math.min(100, Math.floor(100 * T.covN / T.maskN + 0.0001)) : 0;
    const scoped = T.scope === "region" && T.scopeTheater;
    const name = T.dwell ? T.dwell.label : (scoped ? T.scopeTheater.name : (T.regionName || "Zone"));
    const narrow = window.innerWidth < 700;
    let txt;
    if (T.scopeWanted === "region" && T.scopeNote === "no position") txt = "no position · whole map";
    else if (T.paused) txt = pct + "%" + (narrow ? "" : " covered") + " · " + (T.pauseWhy === "user" && !narrow ? "paused · Space to resume" : "paused");
    else if (T.dwell) txt = pct + "% · dwelling";
    else txt = pct + "% covered" + (scoped && !narrow ? " · my region" : "") + (narrow ? "" : " · sweep " + T.pass + (T.dir < 0 ? " (back)" : ""));
    if (reg.textContent !== name) reg.textContent = name;
    if (sub.textContent !== txt) sub.textContent = txt;
    bar.firstElementChild.style.width = pct + "%";
    bar.setAttribute("aria-valuenow", String(pct));
  }

  /* ---------------- keyboard ---------------- */
  document.addEventListener("keydown", ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const t = ev.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (typing) return;
    const k = ev.key, onBtn = t && t.tagName === "BUTTON";
    if (k === "t" || k === "T") { ev.preventDefault(); toggle(); return; }
    if ((k === "r" || k === "R") && !T.on) { ev.preventDefault(); T.scopeWanted = "region"; pref.set("scope", "region"); start(); return; }
    if (!T.on) return;
    if (k === " " || k === "Spacebar") { if (onBtn) return; ev.preventDefault(); togglePause(); }
    else if (k === "ArrowRight") { ev.preventDefault(); ev.stopPropagation(); skip(1); }
    else if (k === "ArrowLeft") { ev.preventDefault(); ev.stopPropagation(); skip(-1); }
    else if (k === "s" || k === "S") { setSpeed(T.speed + 1); }
    else if (k === "r" || k === "R") { ev.preventDefault(); setScope(T.scopeWanted === "region" ? "whole" : "region"); }
    else if (k === "d" || k === "D") { setSmart(!T.smart); }
    else if (k === "1" || k === "2" || k === "3") { setZoom(+k - 1); }
    else if (k === "Escape") { stop(); }
  }, true);

  /* ---------------- public API (also used by the tests) ---------------- */
  Object.assign(T, {
    start, stop, toggle, pause, resume, togglePause, skip, setSpeed, setZoom, setSmart, setScope, playerUV, applyScope, wantedScope, scopeZoom,
    ringDist, poleOfRing, regionStartAt, regionLanding, regionMargin,
    percent() { return T.maskN ? 100 * T.covN / T.maskN : 0; },
    // Pure-math check: build the sweep for a view size and return its coverage of the playable mask.
    plan(effW, effH, from) {
      const b = buildPath(effW, effH, from || null), M = buildModel();
      return { len: b.tbl.len, covered: b.covered, mask: M.n, pct: 100 * b.covered / M.n, rows: b.rows, axis: b.axis, ext: b.ext, bounds: M.b };
    },
    pathPoint(s) { return T.path ? pathAtTbl(T.path.tbl, s) : null; },
    usableRect: usable, centerUV, paneOf: getPane, model: buildModel, runsInfo() { return T.runs; }
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();
