/* =====================================================================
   Muster Tour (2026-11-28). Kai: "a mode that is even more zoomed in, where you can really see
   individual people. Have the new tour mode go around muster points."

   Sibling of Zone Tour (unchanged default sweep). Visits every Faction Commander muster camp
   at a close zoom (every squad drawn separately), dwells with a slow orbit, and captions the
   camp, its faction, and the live headcount within 50 m. Key M; arrows skip camps.
   ===================================================================== */
(function () {
  "use strict";
  if (typeof L === "undefined" || typeof map === "undefined" || window.MusterTour) return;


  /* Shared chrome: fold Live / Alerts / Full columns while a tour runs. Does not persist those prefs. */
  window.zhTourChrome = window.zhTourChrome || {
    held: false, saved: null, _fit: null, _apply: null,
    occupy() {
      const first = !this.held;
      if (first) {
        this.held = true;
        this.saved = {
          lv: (typeof LV !== "undefined") ? !!LV.min : null,
          zpa: (typeof ZPA !== "undefined") ? !!ZPA.min : null,
          cols: !!(document.body && document.body.classList.contains("zh-cols"))
        };
        // Close Full-columns by class only: zhColsApply() also calls fitOverview and would yank the camera.
        try { if (this.saved.cols && document.body) document.body.classList.remove("zh-cols"); } catch (e) {}
        try { if (typeof LV !== "undefined") { LV.min = true; if (typeof renderLivePanel === "function") renderLivePanel(); } } catch (e) {}
        try { if (typeof ZPA !== "undefined") { ZPA.min = true; if (window.zpaRender) window.zpaRender(); } } catch (e) {}
      }
      this.armCamera();
    },
    armCamera() {
      try { S._zhNoClamp = true; S.ovFit = false; } catch (e) {}
      if (typeof map !== "undefined" && map && !this._fit) {
        this._fit = map.fitBounds.bind(map);
        const self = this;
        map.fitBounds = function () {
          if (self.held) return map;           // fitOverview / zhColsApply must not steal the camera
          return self._fit.apply(map, arguments);
        };
      }
      if (!this._apply && typeof zhApplyMaxBounds === "function") {
        this._apply = window.zhApplyMaxBounds;
        window.zhApplyMaxBounds = function () {
          try { map.setMaxBounds(zhImageBounds().pad(1.5)); } catch (e) {}
        };
      }
      try { map.setMaxBounds(zhImageBounds().pad(1.5)); } catch (e) {}
      const bump = () => { if (this.held) { try { S.ovFit = false; S._zhNoClamp = true; } catch (e) {} } };
      setTimeout(bump, 80);
      setTimeout(bump, 320);
    },
    release() {
      if (!this.held) return;
      if ((window.ZoneTour && ZoneTour.on) || (window.MusterTour && MusterTour.on)) { this.armCamera(); return; }
      this.held = false;
      try { S._zhNoClamp = false; } catch (e) {}
      if (this._fit && typeof map !== "undefined" && map) { map.fitBounds = this._fit; this._fit = null; }
      if (this._apply) { window.zhApplyMaxBounds = this._apply; try { this._apply(); } catch (e) {} this._apply = null; }
      const sv = this.saved || {};
      try { if (sv.lv != null && typeof LV !== "undefined") { LV.min = sv.lv; if (typeof renderLivePanel === "function") renderLivePanel(); } } catch (e) {}
      try { if (sv.zpa != null && typeof ZPA !== "undefined") { ZPA.min = sv.zpa; if (window.zpaRender) window.zpaRender(); } } catch (e) {}
      try {
        if (sv.cols && document.body) {
          document.body.classList.add("zh-cols");
          if (typeof zhColsSyncTop === "function") zhColsSyncTop();
        }
      } catch (e) {}
      this.saved = null;
    }
  };

  const SPEEDS = [{ k: "slow", n: "Slow", f: 0.7 }, { k: "med", n: "Med", f: 1 }, { k: "fast", n: "Fast", f: 1.55 }];
  const DWELL = [15, 11, 8];                                 // seconds at rest, scaled by speed (slow/med/fast)
  const ORBIT_T = 12;                                        // seconds per gentle orbit
  const MIN_Z = 3;                                           // BBP spreads every squad at maxZoom-1 (3)

  const pref = {
    get(k, d) { try { const v = localStorage.getItem("zhMusterTour." + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("zhMusterTour." + k, JSON.stringify(v)); } catch (e) {} }
  };
  const EN = {
    Neutrals: "Loners", Neutral: "Loners", Loner: "Loners", Varta: "Ward",
    Militaries: "Military", Army: "Military", Iskra: "Spark", Corpus: "Corps", Korpus: "Corps",
    Noon: "Noontide", Merc: "Mercenaries", Mercs: "Mercenaries", Mercenary: "Mercenaries",
    Bandit: "Bandits", SultanBandits: "Bandits", Ecologists: "Scientists", Ecologist: "Scientists",
    Scientist: "Scientists"
  };
  function facLabel(name) {
    if (window.MusterLayer && typeof MusterLayer === "object") { /* labels live on the pins already */ }
    if (!name) return "Unknown";
    if (name === "Noon") return "Noontide";
    return EN[name] || name;
  }

  const M = window.MusterTour = {
    on: false, paused: false, pauseWhy: "", i: 0, n: 0, loop: [],
    speed: Math.min(2, Math.max(0, pref.get("speed", 1))),
    phase: "idle", hop: null, dwellLeft: 0, orbitA: 0, zoom: 0, uv: null,
    flyId: 0, own: 0, busy: false, last: 0, raf: 0, lastEnd: 0, lastHud: 0,
    timeScale: 1, instant: false, resizeUntil: 0, count: { squads: 0, people: 0 }
  };

  const CM_PX = 812900 / 4096;
  const DRAW_A_FB = [[2.6852416669615606, 2.7215561066982584e-05, 70.50689885041429],
                     [-1.431933762208025e-05, 2.6832150694737193, 457.8912822915556]];
  function campUV(c) {
    if (window.MusterLayer && MusterLayer._marks) {
      const mk = MusterLayer._marks.find(m => m.c && (m.c.sid === c.sid || m.c === c));
      if (mk && mk.home) return [mk.home.lng / (S.scale || 1), -mk.home.lat / (S.scale || 1)];
    }
    if (typeof roadCmToData === "function") {
      const p = roadCmToData(c.x * 100, c.y * 100);
      if (p && isFinite(p.u)) return [p.u, p.v];
    }
    const u4 = c.x * 100 / CM_PX - 0.5, v4 = c.y * 100 / CM_PX - 0.5;
    const a = (typeof DRAW_A !== "undefined") ? DRAW_A : DRAW_A_FB;
    const det = a[0][0] * a[1][1] - a[0][1] * a[1][0];
    const du = u4 - a[0][2], dv = v4 - a[1][2];
    return [(a[1][1] * du - a[0][1] * dv) / det, (-a[1][0] * du + a[0][0] * dv) / det];
  }

  function camps() {
    const list = (window.MusterLayer && Array.isArray(MusterLayer.camps) && MusterLayer.camps.length)
      ? MusterLayer.camps
      : [];
    return list.filter(c => c && isFinite(c.x) && isFinite(c.y)).map((c, i) => {
      const uv = campUV(c);
      return { c, i, u: uv[0], v: uv[1], name: c.name || "Muster camp", faction: facLabel(c.faction), region: c.region || "", sid: c.sid || c.sid8 || String(i) };
    });
  }

  // short loop: nearest-neighbour from Rookie Village (or the first Cordon camp), then 2-opt
  function buildLoop(pts) {
    if (!pts.length) return [];
    const start = pts.find(p => /rookie/i.test(p.name)) || pts.find(p => /cordon/i.test(p.region)) || pts[0];
    const left = pts.slice();
    const out = [left.splice(left.indexOf(start), 1)[0]];
    while (left.length) {
      const last = out[out.length - 1];
      let bi = 0, bd = Infinity;
      for (let i = 0; i < left.length; i++) {
        const d = Math.hypot(left[i].u - last.u, left[i].v - last.v);
        if (d < bd) { bd = d; bi = i; }
      }
      out.push(left.splice(bi, 1)[0]);
    }
    const dist = (a, b) => Math.hypot(a.u - b.u, a.v - b.v);
    const cycle = (arr) => { let s = dist(arr[arr.length - 1], arr[0]); for (let i = 1; i < arr.length; i++) s += dist(arr[i - 1], arr[i]); return s; };
    let improved = true, guard = 0;
    while (improved && guard++ < 40) {
      improved = false;
      for (let i = 1; i < out.length - 1; i++) for (let k = i + 1; k < out.length; k++) {
        const a = out[i - 1], b = out[i], c = out[k], d = out[(k + 1) % out.length];
        if (dist(a, b) + dist(c, d) > dist(a, c) + dist(b, d) + 0.01) {
          const mid = out.slice(i, k + 1).reverse();
          out.splice(i, k - i + 1, ...mid);
          improved = true;
        }
      }
    }
    return out;
  }

  function hudRect() {
    const h = document.getElementById("zh-mtour");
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
  const upx = z => Math.pow(2, z);
  function ppm() { return (typeof pixelsPerMeter === "function" && pixelsPerMeter()) || 0.175; }

  // close enough that a ~90 m circle fills most of the short axis, but never below the uncluster zoom and never above max
  function musterZoom(vw) {
    const short = Math.max(160, Math.min(vw.uw, vw.uh));
    const units = 90 * ppm();                                  // ~90 m in map units
    let z = Math.log2(short / Math.max(8, units * 1.15));
    z = Math.round(z * 4) / 4;
    const zMax = (typeof map.getMaxZoom === "function") ? map.getMaxZoom() : 4;
    return Math.max(MIN_Z, Math.min(zMax, z));
  }

  function paneOrigin() { return map.getPixelOrigin(); }
  function panePosFor(u, v, z, vw) {
    const wp = map.project(ll(u, v), z);
    const o = paneOrigin();
    return [vw.cx - (wp.x - o.x), vw.cy - (wp.y - o.y)];
  }
  function setPane(x, y) { L.DomUtil.setPosition(map.getPane("mapPane"), L.point(x, y)); }
  function getPane() { const p = L.DomUtil.getPosition(map.getPane("mapPane")) || L.point(0, 0); return [p.x, p.y]; }
  function centerUV() {
    const vw = usable(), p = getPane(), o = paneOrigin();
    const ln = map.unproject(L.point(vw.cx - p[0] + o.x, vw.cy - p[1] + o.y), map.getZoom());
    return [ln.lng / (S.scale || 1), -ln.lat / (S.scale || 1)];
  }
  function centerLatLngFor(u, v, z, vw) {
    const wp = map.project(ll(u, v), z);
    return map.unproject(L.point(wp.x + (vw.W / 2 - vw.cx), wp.y + (vw.H / 2 - vw.cy)), z);
  }
  function fireMoveEnd() { M.lastEnd = performance.now(); map.fire("moveend"); }
  const easeIO = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function ownSetView(center, z, animate, onDone, dur) {
    const id = ++M.flyId;
    M.own = 1; M.busy = true;
    const snap = map.options.zoomSnap;
    map.options.zoomSnap = 0;                 // before stop(): stop() would otherwise snap the current zoom and animate back
    try { map.stop(); } catch (e) {}
    let done = false;
    const finish = () => {
      if (done) return; done = true; map.off("moveend", onEnd);
      map.options.zoomSnap = snap;
      if (id !== M.flyId) return;
      M.own = 0; M.busy = false; M.last = performance.now(); M.resizeUntil = M.last + 200;
      if (typeof onDone === "function") onDone();
    };
    const onEnd = () => {
      if (Math.abs(map.getZoom() - z) > 0.05) return;
      const a = map.project(map.getCenter(), z), b = map.project(center, z);
      if (Math.hypot(a.x - b.x, a.y - b.y) < 6) finish();
    };
    const instant = animate === false || M.instant || M.timeScale >= 4 || (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
    if (instant) {
      map.setView(center, z, { animate: false }); finish();
    } else {
      const d = Math.max(0.7, Math.min(2.2, dur || 1.15));
      map.flyTo(center, z, { duration: d, easeLinearity: 0.25 });
      map.on("moveend", onEnd);
      setTimeout(finish, d * 1000 + 1600);
    }
  }

  function countNear(u, v) {
    const r = 50 * ppm();
    let squads = 0, people = 0;
    const rows = (window.BBP && Array.isArray(BBP.rows)) ? BBP.rows : [];
    for (const row of rows) {
      if (row.u == null || row.v == null) continue;
      if (Math.hypot(row.u - u, row.v - v) <= r) { squads++; people += (row.n || 1); }
    }
    return { squads, people };
  }

  function current() { return M.loop[M.i] || null; }

  function beginDwell() {
    const c = current(); if (!c) return;
    M.phase = "dwell";
    M.hop = null;
    M.dwellLeft = DWELL[M.speed];
    M.orbitA = 0;
    M.uv = [c.u, c.v];
    M.count = countNear(c.u, c.v);
    M.zoom = musterZoom(usable());
    const vw = usable(), want = panePosFor(c.u, c.v, M.zoom, vw);
    if (Math.abs(map.getZoom() - M.zoom) < 0.02) setPane(want[0], want[1]);
    syncUi();
  }

  function startHop(i) {
    const c = M.loop[i]; if (!c) return;
    M.i = i;
    const vw = usable(), z1 = musterZoom(vw);
    const src = centerUV();
    const dist = Math.hypot(c.u - src[0], c.v - src[1]);
    const dur = Math.max(0.8, Math.min(2.0, 0.55 + dist / 200));
    M.phase = "hop";
    M.hop = null;
    M.zoom = z1;
    M.count = countNear(c.u, c.v);
    syncUi();
    ownSetView(centerLatLngFor(c.u, c.v, z1, vw), z1, true, () => {
      if (M.on && M.i === i && !M.paused) beginDwell();
    }, dur);
  }

  function orbitPoint(c, a, vw) {
    const half = Math.min(vw.uw, vw.uh) / 2 / upx(M.zoom);
    const r = Math.min(20 * ppm(), Math.max(0.9, half * 0.16));  // ~10–20% of the short half-view, capped at 20 m
    return [c.u + Math.cos(a) * r, c.v + Math.sin(a) * r * 0.85];
  }

  function start() {
    if (M.on) return;
    if (typeof closeTheaters === "function" && S.focusedTheater) closeTheaters();
    try { map.closePopup(); } catch (e) {}
    try { S._zhNoClamp = true; S.ovFit = false; } catch (e) {}
    const pts = buildLoop(camps());
    if (!pts.length) { if (typeof showBanner === "function") showBanner("Muster camps haven't loaded yet. Try again in a moment."); return; }
    M.on = true; M.paused = false; M.pauseWhy = ""; M.loop = pts; M.n = pts.length; M.i = 0;
    M.hop = null; M.phase = "hop";
    document.body.classList.add("zh-mtour-on");
    try { if (window.ZoneTour && ZoneTour.on) ZoneTour.stop(); } catch (e) {}
    if (S.layers && S.layers.musters === false) { S.layers.musters = true; try { if (window.MusterLayer && MusterLayer.sync) MusterLayer.sync(); } catch (e) {} }
    if (window.zhTourChrome) zhTourChrome.occupy();
    showHud(true);
    S._zhNoClamp = true;
    try { map.setMaxBounds(typeof zhImageBounds === "function" ? zhImageBounds().pad(1.5) : map.getBounds()); } catch (e) {}
    const vw = usable(); M.zoom = musterZoom(vw);
    startHop(0);
    M.last = performance.now();
    cancelAnimationFrame(M.raf); M.raf = requestAnimationFrame(frame);
    syncUi();
  }
  function stop() {
    if (!M.on) return;
    M.on = false; M.paused = false; cancelAnimationFrame(M.raf);
    M.hop = null; M.phase = "idle"; M.busy = false; M.own = 0;
    document.body.classList.remove("zh-mtour-on");
    showHud(false);
    S._zhNoClamp = false;
    try { if (typeof zhApplyMaxBounds === "function") zhApplyMaxBounds(); } catch (e) {}
    fireMoveEnd();
    if (window.zhTourChrome) zhTourChrome.release();
    syncUi();
  }
  function toggle() { M.on ? stop() : start(); }
  function pause(why) {
    if (!M.on) return;
    M.paused = true; M.pauseWhy = why || "button";
    if (why === "user") { M.hop = null; M.phase = "dwell"; M.busy = false; M.own = 0; }
    syncUi();
  }
  function resume() {
    if (!M.on) return;
    const c = current();
    if (c && M.pauseWhy === "user") {
      const vw = usable(), z = musterZoom(vw);
      M.zoom = z;
      if (Math.abs(map.getZoom() - z) > 0.03) {
        M.own = 1; M.busy = true;
        ownSetView(centerLatLngFor(c.u, c.v, z, vw), z, true);
        map.once("moveend", () => { if (M.on) beginDwell(); });
      } else {
        const have = getPane(), want = panePosFor(c.u, c.v, z, vw);
        if (Math.hypot(have[0] - want[0], have[1] - want[1]) > 2) {
          // brief ease back; startHop with zero dip handles it if we just beginDwell after a short hop
          startHop(M.i);
        }
      }
    }
    M.paused = false; M.pauseWhy = ""; M.last = performance.now();
    syncUi();
  }
  function togglePause() { if (!M.on) { start(); return; } M.paused ? resume() : pause("button"); }
  function skip(dir) {
    if (!M.on || !M.n) return;
    const i = (M.i + dir + M.n) % M.n;
    if (M.paused && M.pauseWhy === "user") { M.paused = false; M.pauseWhy = ""; }
    startHop(i);
  }
  function setSpeed(i) {
    M.speed = ((i % 3) + 3) % 3; pref.set("speed", M.speed);
    if (M.phase === "dwell" && !M.paused) M.dwellLeft = Math.min(M.dwellLeft, DWELL[M.speed]);
    syncUi();
  }

  function frame(ts) {
    if (!M.on) return;
    M.raf = requestAnimationFrame(frame);
    const now = ts || performance.now();
    let dt = Math.min(0.05, Math.max(0, (now - M.last) / 1000)) * M.timeScale; M.last = now;
    if (M.paused && M.pauseWhy === "user") { if (now - M.lastHud > 160) { M.lastHud = now; hudTick(); } return; }
    if (M.phase === "hop") { /* flyTo in progress; beginDwell on arrival */ }
    else if (M.phase === "dwell" && !M.busy) {
      const c = current(); if (!c) return;
      const vw = usable();
      if (Math.abs(map.getZoom() - M.zoom) > 0.05) { /* user zoom will have paused us */ }
      if (!M.paused) {
        M.orbitA += dt * (Math.PI * 2 / ORBIT_T);
        M.dwellLeft -= dt;
        const p = orbitPoint(c, M.orbitA, vw);
        M.uv = p;
        if (Math.abs(map.getZoom() - M.zoom) < 0.05) {
          const want = panePosFor(p[0], p[1], M.zoom, vw);
          setPane(want[0], want[1]);
        }
        if (now - M.lastEnd > 280) fireMoveEnd();
        if (now - (M._countAt || 0) > 1000) { M._countAt = now; M.count = countNear(c.u, c.v); }
        if (M.dwellLeft <= 0) startHop((M.i + 1) % M.n);
      }
    }
    if (now - M.lastHud > 160) { M.lastHud = now; hudTick(); }
  }

  const mapEl = map.getContainer();
  ["pointerdown", "wheel", "touchstart", "dblclick"].forEach(ev => mapEl.addEventListener(ev, () => {
    if (!M.on) return;
    if (M.busy) { M.flyId++; try { map.stop(); } catch (x) {} M.busy = false; M.own = 0; }
    pause("user");
  }, { passive: true, capture: true }));
  map.on("movestart zoomstart dragstart", () => {
    if (!M.on || M.own || performance.now() < M.resizeUntil) return;
    pause("user");
  });
  window.addEventListener("resize", () => {
    if (!M.on) return;
    M.resizeUntil = performance.now() + 800;
    clearTimeout(M._rt);
    M._rt = setTimeout(() => {
      if (!M.on || M.paused) return;
      const c = current(); if (!c) return;
      const vw = usable(); M.zoom = musterZoom(vw);
      if (M.phase === "dwell") {
        const snap = map.options.zoomSnap; map.options.zoomSnap = 0;
        try { map.setView(centerLatLngFor(c.u, c.v, M.zoom, vw), M.zoom, { animate: false }); }
        finally { map.options.zoomSnap = snap; }
      }
    }, 250);
  });

  const css = `
#btn-mtour svg { width: 22px; height: 22px; display: block; margin: auto; }
html.short #btn-mtour svg { width: 19px; height: 19px; }
#zh-mtour { position: fixed; z-index: 805; left: 50%; transform: translateX(-50%); bottom: calc(var(--peek) + 14px + var(--safe-b));
  width: min(640px, calc(100vw / var(--z, 1) - 230px)); box-sizing: border-box; padding: 8px 10px 9px; border-radius: 10px;
  background: var(--panel); border: 1px solid var(--line); border-top: 2px solid var(--accent); color: var(--text);
  box-shadow: 0 10px 28px rgba(0,0,0,.55); font-family: var(--display, system-ui); user-select: none; -webkit-user-select: none; touch-action: manipulation; }
#zh-mtour[hidden] { display: none; }
@media (min-width: 700px) { #zh-mtour { zoom: var(--z, 1); } }
@media (max-width: 699px) { #zh-mtour { left: 10px; right: 66px; width: auto; transform: none; bottom: calc(var(--peek) + 62px + var(--safe-b)); padding: 7px 8px 8px; } }
#zh-mtour .zt-row { display: flex; align-items: center; gap: 6px; }
#zh-mtour .zt-b { appearance: none; flex: 0 0 auto; width: 40px; height: 40px; border-radius: 8px; border: 1px solid var(--line); background: rgba(255,255,255,.04);
  color: var(--text); padding: 0; display: grid; place-items: center; cursor: pointer; -webkit-tap-highlight-color: transparent; }
#zh-mtour .zt-b svg { width: 20px; height: 20px; display: block; }
#zh-mtour .zt-b:hover { border-color: var(--accent); }
#zh-mtour .zt-b:focus-visible, #zh-mtour .zt-seg button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
#zh-mtour .zt-play { background: rgba(255,255,255,.07); }
#zh-mtour.is-paused .zt-play { background: var(--accent); color: #1a1406; border-color: var(--accent); }
#zh-mtour .zt-info { flex: 1 1 auto; min-width: 0; padding: 0 4px; }
#zh-mtour .zt-region { font: 700 15px/1.15 var(--display, system-ui); letter-spacing: .02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-transform: uppercase; }
#zh-mtour .zt-sub { font: 600 10.5px/1.25 var(--mono, monospace); letter-spacing: .06em; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-transform: uppercase; margin-top: 2px; }
#zh-mtour.is-paused .zt-sub { color: var(--accent); }
#zh-mtour .zt-bar { height: 3px; margin: 7px 2px 0; background: rgba(255,255,255,.1); border-radius: 2px; overflow: hidden; }
#zh-mtour .zt-bar i { display: block; height: 100%; width: 0; background: var(--accent); border-radius: 2px; }
#zh-mtour .zt-opts { margin-top: 8px; }
#zh-mtour .zt-grp { display: flex; align-items: center; gap: 6px; }
#zh-mtour .zt-grp > span { font: 700 10px/1 var(--mono, monospace); letter-spacing: .12em; color: var(--muted); text-transform: uppercase; }
#zh-mtour .zt-seg { display: inline-flex; border: 1px solid var(--line); border-radius: 7px; overflow: hidden; }
#zh-mtour .zt-seg button { appearance: none; border: 0; background: transparent; color: var(--text); font: 700 12px/1 var(--mono, monospace); letter-spacing: .04em;
  padding: 0 11px; min-height: 36px; cursor: pointer; -webkit-tap-highlight-color: transparent; }
#zh-mtour .zt-seg button + button { border-left: 1px solid var(--line); }
#zh-mtour .zt-seg button[aria-pressed="true"] { background: var(--accent); color: #1a1406; }
@media (max-width: 699px) { #zh-mtour .zt-b { width: 42px; height: 42px; } #zh-mtour .zt-seg button { min-height: 40px; padding: 0 10px; } #zh-mtour .zt-region { font-size: 14px; } }
html.short #zh-mtour .zt-b { width: 36px; height: 36px; }
html.short #zh-mtour .zt-seg button { min-height: 32px; }
body.zh-mtour-on #legend:not(.collapsed) { display: none; }
body.zh-mtour-on #zh-tour { display: none; }
`;
  const ICON = {
    prev: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4.5v16H6zM13.5 4H18v16h-4.5z"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    camp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 21V4"/><path d="M6 5h11l-2.6 4.2L17 13.5H6" fill="currentColor" stroke="none"/><path d="M6 5h11l-2.6 4.2L17 13.5H6"/></svg>'
  };
  let hud = null;
  function mount() {
    if (document.getElementById("zh-mtour")) return;
    if (!document.getElementById("zh-mtour-css")) {
      const st = document.createElement("style"); st.id = "zh-mtour-css"; st.textContent = css; document.head.appendChild(st);
    }
    const fabs = document.getElementById("fabs");
    if (fabs && !document.getElementById("btn-mtour")) {
      const b = document.createElement("button");
      b.id = "btn-mtour"; b.className = "fab"; b.type = "button"; b.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-label", "Muster tour (M)"); b.title = "Muster tour: close-up of every muster camp (M)";
      b.innerHTML = ICON.camp;
      const after = document.getElementById("btn-tour") || document.getElementById("btn-fit");
      if (after && after.nextSibling) fabs.insertBefore(b, after.nextSibling); else if (after) fabs.appendChild(b); else fabs.appendChild(b);
      b.addEventListener("click", () => { toggle(); b.blur(); });
    }
    hud = document.createElement("div");
    hud.id = "zh-mtour"; hud.hidden = true; hud.setAttribute("role", "region"); hud.setAttribute("aria-label", "Muster tour controls");
    hud.innerHTML = `
      <div class="zt-row zt-main">
        <button type="button" class="zt-b" data-a="prev" aria-label="Previous camp (Left arrow)" title="Previous camp (←)">${ICON.prev}</button>
        <button type="button" class="zt-b zt-play" data-a="play" aria-label="Pause tour (Space)" title="Pause / resume (Space)">${ICON.pause}</button>
        <button type="button" class="zt-b" data-a="next" aria-label="Next camp (Right arrow)" title="Next camp (→)">${ICON.next}</button>
        <div class="zt-info"><div class="zt-region">Muster tour</div><div class="zt-sub">Starting…</div></div>
        <button type="button" class="zt-b" data-a="close" aria-label="End tour (Esc)" title="End tour (Esc)">${ICON.close}</button>
      </div>
      <div class="zt-bar" role="progressbar" aria-label="Camps visited" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
      <div class="zt-row zt-opts">
        <div class="zt-grp"><span>Speed</span><div class="zt-seg" data-g="speed" role="group" aria-label="Speed">${SPEEDS.map((s, i) => `<button type="button" data-i="${i}" aria-pressed="false" title="${s.n} (S cycles)">${s.n}</button>`).join("")}</div></div>
      </div>`;
    document.body.appendChild(hud);
    hud.addEventListener("click", ev => {
      const el = ev.target.closest("button"); if (!el) return;
      const a = el.dataset.a, g = el.parentElement && el.parentElement.dataset.g;
      if (a === "prev") skip(-1); else if (a === "next") skip(1);
      else if (a === "play") togglePause(); else if (a === "close") stop();
      else if (g === "speed") setSpeed(+el.dataset.i);
      if (ev.detail > 0) el.blur();
    });
    syncUi();
  }
  function showHud(on) { if (!hud) return; hud.hidden = !on; if (on) syncUi(); }
  function syncUi() {
    const b = document.getElementById("btn-mtour");
    if (b) { b.classList.toggle("on", M.on); b.setAttribute("aria-pressed", String(M.on)); }
    if (!hud) return;
    hud.classList.toggle("is-paused", M.on && M.paused);
    const pb = hud.querySelector(".zt-play");
    pb.innerHTML = M.paused ? ICON.play : ICON.pause;
    pb.setAttribute("aria-label", M.paused ? "Resume tour (Space)" : "Pause tour (Space)");
    hud.querySelectorAll('[data-g="speed"] button').forEach((x, i) => x.setAttribute("aria-pressed", String(i === M.speed)));
    hudTick(true);
  }
  function hudTick() {
    if (!hud || hud.hidden) return;
    const c = current();
    const title = c ? c.name : "Muster tour";
    const fac = c ? c.faction : "";
    const cnt = M.count || { squads: 0, people: 0 };
    const people = cnt.people === 1 ? "1 person" : cnt.people + " people";
    const squads = cnt.squads === 1 ? "1 squad" : cnt.squads + " squads";
    const head = c ? (fac + " · " + squads + ", " + people) : "";
    const n = M.n, i = M.n ? M.i + 1 : 0;
    const narrow = window.innerWidth < 700;
    let sub = head;
    if (M.paused) sub = (narrow ? "" : head + " · ") + (M.pauseWhy === "user" && !narrow ? "paused · Space to resume" : "paused");
    else if (c && c.region && !narrow) sub = head + " · " + c.region;
    const reg = hud.querySelector(".zt-region"), sm = hud.querySelector(".zt-sub"), bar = hud.querySelector(".zt-bar");
    if (reg.textContent !== title) reg.textContent = title;
    const txt = (n ? i + " / " + n : "") + (sub ? " · " + sub : "");
    if (sm.textContent !== txt) sm.textContent = txt;
    const pct = n ? Math.round(100 * (M.i + (M.phase === "dwell" ? 1 - Math.max(0, M.dwellLeft) / DWELL[M.speed] : 0)) / n) : 0;
    bar.firstElementChild.style.width = Math.min(100, pct) + "%";
    bar.setAttribute("aria-valuenow", String(Math.min(100, pct)));
    bar.setAttribute("aria-valuemax", "100");
  }

  document.addEventListener("keydown", ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const t = ev.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (typing) return;
    const k = ev.key, onBtn = t && t.tagName === "BUTTON";
    if (k === "m" || k === "M") { ev.preventDefault(); toggle(); return; }
    if (!M.on) return;
    if (k === " " || k === "Spacebar") { ev.preventDefault(); ev.stopPropagation(); togglePause(); }
    else if (k === "ArrowRight") { ev.preventDefault(); ev.stopPropagation(); skip(1); }
    else if (k === "ArrowLeft") { ev.preventDefault(); ev.stopPropagation(); skip(-1); }
    else if (k === "s" || k === "S") { ev.preventDefault(); ev.stopPropagation(); setSpeed(M.speed + 1); }
    else if (k === "Escape") { ev.preventDefault(); ev.stopPropagation(); stop(); }
  }, true);

  Object.assign(M, {
    start, stop, toggle, pause, resume, togglePause, skip, setSpeed,
    camps, buildLoop, musterZoom, countNear, usableRect: usable, centerUV,
    loopInfo() { return M.loop.map(c => ({ name: c.name, faction: c.faction, region: c.region, u: c.u, v: c.v, sid: c.sid })); }
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();
