/* Zone Heat WAR MAP v3 (Voynich, 29 Nov 2026). Redesign after Gray's Claude + Grok advice
   (/workspace/stalker2/proposals/war_map_advice). Map-side only: everything is computed in the browser from what the
   logger already serves. Nothing here writes to the PC, the logger or the game.
   Inputs: camps_static.json (all 1,133 lairs of the installed stack, config owners, exact positions), ral_fronts.json
   (Real A-Life's 11 front areas), data.json (S.data: conflicts, wars, census), squads_live.json + live.json (home only).
   Layers: territory (50 m influence raster, contested hatch, hysteresis), fronts (marching-squares zero contours per
   hostile pair, pressure barbs), allied/neutral borders, camps (HELD / CONTESTED / VACANT / STALE / OFF, UNDER ATTACK),
   mutant lairs (grey hatched), battles (150 m / 3 min clusters, active -> cooling -> ended scars), forces (NATO boxes,
   heading, trail, axis of advance), lettered 1 km grid, online ring. Panels: SITREP, status bar, layer sheet, replay.
   War tour: slow pan along the hottest fronts with a persistent card; FightCam-ranked battle cut-ins. */
(function () {
  "use strict";
  if (window.WarLayer) return;
  /* ---------------- constants ---------------- */
  const PPM = 0.18772, MAP_W = 1500, MAP_H = 1314;           // map.jpg px per metre, map size
  const CELL_M = 50, CELL = CELL_M * PPM, GW = Math.ceil(MAP_W / CELL), GH = Math.ceil(MAP_H / CELL);
  const POLL_MS = 5000, TERR_MS = 30000;
  const SIGMA_CAMP_M = 350, SIGMA_BASE_M = 500, EPS = 0.15, CONTEST_MARGIN = 0.2, FLIP_MARGIN = 1.10;
  const W_KIND = { base: 3, camp: 1, hub: 0.6 };
  const R_OCC_M = 75, R_CAMP_M = 200, HOLD_S = 120, VACANT_S = 1200, CONF_TAU_S = 1800;
  const B_R_M = 150, B_GAP_S = 180, B_ACTIVE_S = 120, B_COOL_S = 600, SCAR_KEEP_S = 86400;
  const F_MIN_N = 8, F_MIN_SPEED = 1.0, F_TELEPORT = 10, F_TRAIL_S = 300, F_CONE = 30, F_AXIS_M = 2000;
  const POP_CAP = 5500, SAT_FRAC = 0.95, ONLINE_R_M = 250;
  const EN = { Neutrals: "Loners", Neutral: "Loners", Stalker: "Loners", Stalkers: "Loners", Varta: "Ward", Militaries: "Military",
    Army: "Military", Iskra: "Spark", Corpus: "Corps", Noon: "Noontide", Mercs: "Mercenaries", Merc: "Mercenaries", Bandit: "Bandits",
    SultanBandits: "Bandits", Ecologists: "Scientists", Scientist: "Scientists", IkarVarta: "Ward", Diggers: "Loners",
    NeutralMSOP: "Loners", ShevchenkoStalkers: "Loners", Mutant: "Mutants", Mutants: "Mutants" };
  // advised palette (Claude), no blue / teal / cyan. Ward is khaki. Duty and Freedom differ in lightness and are always labelled.
  const PAL = { Duty: "#C8352E", Freedom: "#7FB02E", Loners: "#E0B43A", Bandits: "#A0683A", Military: "#6E7B3A", Ward: "#9C8A55",
    Mercenaries: "#D04A7A", Monolith: "#E8E2D0", Spark: "#F07A1A", Noontide: "#8A4FA8", Corps: "#C89B6D", Scientists: "#D9A6A0",
    Mutants: "#6B6B6B", Unknown: "#8A8A80" };
  // Real A-Life FactionDoctrine AttackLairRestrictions pairs (RAL_Core 2.2.2.72), plus live evidence from data.json wars
  const DOCTRINE = [["Bandits", "Loners"], ["Duty", "Freedom"], ["Ward", "Bandits"], ["Spark", "Bandits"], ["Mercenaries", "Bandits"],
    ["Noontide", "Monolith"], ["Bandits", "Duty"], ["Bandits", "Freedom"], ["Monolith", "Duty"], ["Monolith", "Freedom"],
    ["Ward", "Mercenaries"], ["Military", "Bandits"]];
  const LS = "zhWar3:";

  /* ---------------- helpers ---------------- */
  const M = () => (typeof map !== "undefined" ? map : window.map);
  const LLf = (u, v) => (typeof ll === "function" ? ll(u, v) : L.latLng(-v, u));
  const name = (f) => { if (!f) return "Unknown"; f = String(f); return EN[f] || f; };
  const color = (f) => PAL[name(f)] || "#9a9a90";
  const now = () => Date.now() / 1000;
  const dpx = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const m2px = (m) => m * PPM;
  const ago = (s) => { s = Math.max(0, Math.round(s)); return s < 60 ? s + "s" : s < 3600 ? Math.floor(s / 60) + "m" : Math.floor(s / 3600) + "h" + (Math.floor(s / 60) % 60 ? String(Math.floor(s / 60) % 60).padStart(2, "0") : ""); };
  const mmss = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const gridRef = (u, v) => String.fromCharCode(65 + clamp(Math.floor(u / m2px(1000)), 0, 25)) + (1 + Math.floor(v / m2px(1000)));
  const store = { get(k, d) { try { const v = localStorage.getItem(LS + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch (e) { /* quota: skip */ } } };
  async function getJSON(u) { const r = await fetch(u + (u.includes("?") ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" }); if (!r.ok) throw new Error(r.status); return r.json(); }
  const keyPair = (a, b) => (a < b ? a + "|" + b : b + "|" + a);

  const W = window.WarLayer = {
    camps: [], byId: new Map(), raf: [], fronts: [], battles: [], forces: new Map(), tracks: new Map(),
    sq: null, live: null, data: null, rows: [], status: {}, fails: {}, hostile: new Set(), captures: store.get("captures", []),
    pins: store.get("pins", []), pinKeys: new Set(), snaps: store.get("snaps", []), terr: null, lines: [], borders: [],
    dHist: [], replayT: null, layers: Object.assign({ territory: true, contested: true, fronts: true, borders: true, camps: true,
      mutants: true, battles: true, scars: true, forces: true, grid: false, ring: true, look: true, ral: false }, store.get("layers", {})),
    lastTerr: 0, prevRows: new Map(), lossesQ: []
  };
  W.pins.forEach((p) => W.pinKeys.add(p.k));
  const isHostile = (a, b) => a !== b && a !== "Mutants" && b !== "Mutants" && W.hostile.has(keyPair(a, b));

  /* ---------------- live data -> rows ---------------- */
  function bbRows() {
    const d = W.sq; if (!d || !Array.isArray(d.squads)) return [];
    const ci = (k) => d.cols.indexOf(k), I = { id: ci("id"), u: ci("u"), v: ci("v"), fac: ci("fac"), n: ci("n"), reg: ci("region"), act: ci("act"), mv: ci("moving") };
    return d.squads.map((r) => {
      const fa = (d.facs || [])[r[I.fac]] || {}, ac = (d.acts || [])[r[I.act]] || null;
      return { id: String(r[I.id]), u: r[I.u], v: r[I.v], n: r[I.n] || 0, fac: fa.m ? "Mutants" : name(fa.f), mut: !!fa.m, kind: fa.kind || "",
        region: (d.regions || {})[String(r[I.reg])] || "", act: ac ? ac.a : "", moving: !!r[I.mv] };
    });
  }
  const sqFresh = () => W.sq && W.status.sq && W.status.sq.ok && (now() - (W.sq.wall_epoch || W.sq.now || 0)) < 180;
  function dataObj() { return (typeof S !== "undefined" && S.data) ? S.data : W.data; }

  /* ---------------- hostility: RAL doctrine + live war evidence ---------------- */
  function updateHostility() {
    const h = new Set(DOCTRINE.map(([a, b]) => keyPair(a, b))), T = now(), D = dataObj();
    W.warEvidence = [];
    for (const w of (D && D.wars) || []) {
      const p = String(w.pair || "").split(/\s+vs\s+/i).map(name);
      if (p.length === 2 && p[0] !== "Mutants" && p[1] !== "Mutants" && PAL[p[0]] && PAL[p[1]] && (w.dead || 0) >= 10 && T - (w.last || 0) < 6 * 3600) {
        h.add(keyPair(p[0], p[1])); W.warEvidence.push(p.join("–"));
      }
    }
    W.hostile = h;
  }

  /* ---------------- pins (fight evidence) ---------------- */
  function addPin(p) {
    if (W.pinKeys.has(p.k)) return false;
    W.pinKeys.add(p.k); W.pins.push(p); return true;
  }
  function ingestPins() {
    const T = now(), D = dataObj();
    // 1) data.json conflicts with a real position (Zone Messages / Zone Wanderers); region-only chronicle stays in the ticker
    for (const c of (D && D.conflicts) || []) {
      if (c.u == null || c.kind === "chronicle" || T - c.t > SCAR_KEEP_S) continue;
      addPin({ k: "c:" + (c.id || (c.t + ":" + c.u)), t: c.t, u: c.u, v: c.v, f: (c.factions || []).map(name), lost: c.dead || 0, src: c.source || "report" });
    }
    // 2) Zone Wanderers live fights (home): one pin per change in losses
    for (const f of (W.live && W.live.fights) || []) {
      if (f.u == null) continue;
      addPin({ k: "z:" + f.id + ":" + (f.lost || 0) + ":" + Math.round(f.last || 0), t: f.last, u: f.u, v: f.v,
        f: (f.sides || []).map((s) => name(s.faction)), lost: 0, src: "Zone Wanderers", n: f.fielded || 0 });
    }
    // 3) Black Box: member drops between ticks (people only) and squads marked fighting
    for (const x of W.lossesQ) addPin(x);
    W.lossesQ = [];
    const minute = Math.floor(T / 60);
    for (const r of W.rows) if (r.act === "fighting" && !r.mut) addPin({ k: "f:" + r.id + ":" + minute, t: T, u: r.u, v: r.v, f: [r.fac], lost: 0, src: "Black Box", n: r.n });
    W.pins = W.pins.filter((p) => T - p.t < SCAR_KEEP_S).slice(-4000);
    if (W.pins.length < W.pinKeys.size - 500) { W.pinKeys = new Set(W.pins.map((p) => p.k)); }
  }
  function tickRows() {
    const rows = sqFresh() ? bbRows() : [], t = (W.sq && (W.sq.wall_epoch || W.sq.now)) || now(), cur = new Map();
    for (const r of rows) {
      cur.set(r.id, r);
      const p = W.prevRows.get(r.id);
      // casualties only from a member count dropping; a squad that vanishes may just be despawned (advice: despawned is not dead)
      if (p && r.n < p.n && !r.mut && dpx([r.u, r.v], [p.u, p.v]) < m2px(300))
        W.lossesQ.push({ k: "l:" + r.id + ":" + Math.round(t), t, u: r.u, v: r.v, f: [r.fac], lost: p.n - r.n, src: "Black Box losses" });
    }
    if (rows.length) { W.prevRows = cur; W.rows = rows; } else W.rows = [];
    trackForces(rows, t);
  }

  /* ---------------- battles: 150 m / 3 min clusters with a lifecycle ---------------- */
  function buildBattles(upto) {
    const T = upto || now(), pins = W.pins.filter((p) => p.t <= T).sort((a, b) => a.t - b.t), R = m2px(B_R_M), out = [];
    for (const p of pins) {
      let b = null, bd = 1e9;
      for (let i = out.length - 1; i >= 0; i--) {
        const c = out[i]; if (p.t - c.last > B_GAP_S) continue;
        const d = dpx([c.u, c.v], [p.u, p.v]); if (d <= R && d < bd) { b = c; bd = d; }
      }
      if (!b) { b = { id: "b" + Math.round(p.t) + ":" + Math.round(p.u) + ":" + Math.round(p.v), u: p.u, v: p.v, first: p.t, last: p.t, pins: 0, lost: 0, fs: new Map(), src: new Set(), deaths: [], times: [], men: 0 }; out.push(b); }
      b.pins++; b.u += (p.u - b.u) / b.pins; b.v += (p.v - b.v) / b.pins; b.last = Math.max(b.last, p.t); b.lost += p.lost || 0; b.src.add(p.src); b.times.push(p.t);
      if (p.lost) b.deaths.push([p.t, p.lost]);
      for (const f of p.f || []) { const e = b.fs.get(f) || { f, lost: 0, n: 0 }; if (p.f.length === 1) e.lost += p.lost || 0; e.n = Math.max(e.n, p.n || 0); b.fs.set(f, e); }
      b.men = Math.max(b.men, [...b.fs.values()].reduce((a, s) => a + s.n, 0));
    }
    for (const b of out) {
      const age = T - b.last;
      b.state = age < B_ACTIVE_S ? "active" : age < B_COOL_S ? "cooling" : "ended";
      b.sides = [...b.fs.values()].sort((a, c) => c.lost - a.lost || c.n - a.n);
      b.intensity = b.times.filter((t) => T - t < 300).length / 5;        // pins per minute, last 5 min
      b.grid = gridRef(b.u, b.v);
      b.src = [...b.src];
      b.camp = nearestCamp(b.u, b.v, R_CAMP_M * 2, (c) => c.kind !== "mutant");
    }
    return out.sort((a, b) => b.last - a.last);
  }
  function nearestCamp(u, v, maxM, pred) {
    let best = null, bd = m2px(maxM);
    for (const c of W.camps) { if (pred && !pred(c)) continue; const d = dpx([c.u, c.v], [u, v]); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  /* ---------------- forces: big moving squads ---------------- */
  function trackForces(rows, t) {
    const seen = new Set();
    for (const r of rows) {
      if (r.mut || r.n < 4) continue;
      let tr = W.tracks.get(r.id);
      if (!tr) { tr = { id: r.id, pts: [] }; W.tracks.set(r.id, tr); }
      const last = tr.pts[tr.pts.length - 1];
      if (last) {
        const sp = dpx([r.u, r.v], [last[1], last[2]]) / PPM / Math.max(1, t - last[0]);
        if (sp > F_TELEPORT) tr.pts = [];                                // teleport / respawn, not movement
      }
      if (!last || t - last[0] >= 4) tr.pts.push([t, r.u, r.v]);
      tr.pts = tr.pts.filter((p) => t - p[0] <= F_TRAIL_S);
      tr.fac = r.fac; tr.n = r.n; tr.u = r.u; tr.v = r.v; tr.region = r.region; tr.t = t;
      seen.add(r.id);
    }
    for (const [id, tr] of W.tracks) if (!seen.has(id) && t - (tr.t || 0) > 60) W.tracks.delete(id);
    // big = 8+ people or top 5 %, moving > 1 m/s over the last 60 s
    const ns = rows.filter((r) => !r.mut).map((r) => r.n).sort((a, b) => b - a), p95 = ns.length ? ns[Math.floor(ns.length * 0.05)] || F_MIN_N : F_MIN_N;
    const thr = Math.min(F_MIN_N, Math.max(4, p95));
    W.forceList = [];
    for (const tr of W.tracks.values()) {
      if (tr.n < thr || tr.t !== t) continue;
      const old = tr.pts.find((p) => t - p[0] <= 60) || tr.pts[0];
      if (!old || t - old[0] < 15) continue;
      const dm = dpx([tr.u, tr.v], [old[1], old[2]]) / PPM, sp = dm / (t - old[0]);
      if (sp < F_MIN_SPEED) continue;
      const hdg = Math.atan2(tr.v - old[2], tr.u - old[1]);
      tr.speed = sp; tr.hdg = hdg; tr.target = axisTarget(tr);
      W.forceList.push(tr);
    }
  }
  function axisTarget(tr) {   // nearest hostile-held camp within +/-30 degrees of heading
    let best = null, bd = m2px(F_AXIS_M);
    for (const c of W.camps) {
      if (c.kind === "mutant" || !c.st || !isHostile(tr.fac, c.st.owner) || c.st.state === "OFF") continue;
      const dx = c.u - tr.u, dy = c.v - tr.v, d = Math.hypot(dx, dy); if (d > bd || d < m2px(40)) continue;
      let da = Math.abs(Math.atan2(dy, dx) - tr.hdg) * 180 / Math.PI; if (da > 180) da = 360 - da;
      if (da <= F_CONE) { bd = d; best = c; }
    }
    return best;
  }

  /* ---------------- camps: state machine with hysteresis ---------------- */
  const FACS = Object.keys(PAL), STATES = ["HELD", "CONTESTED", "VACANT", "STALE", "OFF", "CONFIG"];
  function initCamps(js) {
    const saved = store.get("campState", {});
    W.camps = (js.camps || []).filter((c) => c.u != null);
    for (const c of W.camps) {
      c.owner0 = name(c.owner);
      const s = saved[c.id];
      c.st = s && s.owner ? Object.assign({}, s) : { owner: c.owner0, state: c.start_on ? "CONFIG" : "OFF", since: 0, lastObs: 0, conf: c.start_on ? 0.35 : 0 };
      if (c.kind === "mutant") c.st.owner = "Mutants";
      W.byId.set(c.id, c);
    }
  }
  function spatial(rows, cellPx) {
    const h = new Map();
    for (const r of rows) { const k = Math.floor(r.u / cellPx) + "," + Math.floor(r.v / cellPx); (h.get(k) || h.set(k, []).get(k)).push(r); }
    return { h, cellPx, near(u, v, rad) {
      const out = [], cx = Math.floor(u / cellPx), cy = Math.floor(v / cellPx), k = Math.ceil(rad / cellPx);
      for (let x = cx - k; x <= cx + k; x++) for (let y = cy - k; y <= cy + k; y++) for (const r of h.get(x + "," + y) || []) if (dpx([r.u, r.v], [u, v]) <= rad) out.push(r);
      return out; } };
  }
  function event(type, c, from, to, extra) {
    const e = Object.assign({ t: now(), type, id: c.id, name: c.name || c.region || gridRef(c.u, c.v), from, to, grid: gridRef(c.u, c.v), u: c.u, v: c.v }, extra || {});
    W.captures.unshift(e); W.captures = W.captures.slice(0, 80); store.set("captures", W.captures);
  }
  function updateCamps() {
    const T = now(), live = sqFresh(), idx = live ? spatial(W.rows, m2px(R_OCC_M)) : null;
    const active = W.battles.filter((b) => b.state === "active");
    for (const c of W.camps) {
      const st = c.st;
      // under attack: an active battle within R_camp
      const bt = active.find((b) => dpx([b.u, b.v], [c.u, c.v]) <= m2px(R_CAMP_M));
      st.underAttack = !!bt; st.battle = bt ? bt.id : null;
      if (c.kind === "mutant") {
        if (live) { const occ = idx.near(c.u, c.v, m2px(R_OCC_M)); st.mut = occ.filter((r) => r.mut).reduce((a, r) => a + r.n, 0); st.lastObs = T; st.state = st.mut ? "HELD" : "VACANT"; st.conf = 1; }
        continue;
      }
      if (!live) {   // GitHub copy or feed down: keep last owner, fade
        if (st.lastObs) { st.conf = Math.exp(-(T - st.lastObs) / CONF_TAU_S); if (T - st.lastObs > CONF_TAU_S && st.state !== "OFF") st.state = "STALE"; }
        if (st.underAttack && st.state !== "OFF") { if (st.state !== "CONTESTED") st.prevState = st.state; st.state = "CONTESTED"; st.lastPin = T; st.vs = bt.sides.map((s) => s.f).filter((f) => f !== st.owner)[0] || "?"; }
        else if (st.state === "CONTESTED" && T - (st.lastPin || 0) > B_GAP_S) st.state = st.lastObs ? "STALE" : (st.prevState && st.prevState !== "CONTESTED" ? st.prevState : "CONFIG");   // quiet for 3 min: revert
        continue;
      }
      const occ = new Map();
      for (const r of idx.near(c.u, c.v, m2px(R_OCC_M))) if (!r.mut) occ.set(r.fac, (occ.get(r.fac) || 0) + r.n);
      st.occ = [...occ.entries()].sort((a, b) => b[1] - a[1]);
      st.lastObs = T; st.conf = 1;
      const own = occ.get(st.owner) || 0, top = st.occ[0], others = st.occ.filter(([f, n]) => f !== st.owner && n >= 2);
      const first = !st.since;
      if (first) {   // first live look: take what is there, flag if it differs from the config owner
        if (top && top[1] >= 3 && !own) { st.owner = top[0]; st.observedDiffers = st.owner !== c.owner0; }
        st.state = (top || own) ? "HELD" : (c.start_on ? "VACANT" : "OFF"); st.since = T; if (st.state === "VACANT") { st.vacantSince = T; st.vacGuess = true; }
        continue;
      }
      if (st.state === "OFF") { if (top && top[1] >= 2) { st.pend = st.pend && st.pend.f === top[0] ? st.pend : { f: top[0], t: T }; if (T - st.pend.t >= HOLD_S) { event("activated", c, null, top[0]); st.owner = top[0]; st.state = "HELD"; st.since = T; st.pend = null; } } continue; }
      if (st.underAttack) {
        const vs = bt.sides.map((s) => s.f).filter((f) => f !== st.owner && f !== "Mutants");
        if (st.state !== "CONTESTED") { st.state = "CONTESTED"; st.since = T; event("attack", c, st.owner, vs[0] || "?"); }
        st.vs = vs[0] || st.vs || "?"; st.lastPin = T; continue;
      }
      if (st.state === "CONTESTED" && T - (st.lastPin || st.since) < B_GAP_S) continue;   // wait 3 min of quiet
      if (st.state === "CONTESTED" || st.state === "HELD" || st.state === "STALE" || st.state === "CONFIG") {
        if (own) { st.pend = null; if (st.state !== "HELD") { st.state = "HELD"; st.since = T; } continue; }
        if (others.length) {   // someone else sits in the camp and the owner is gone: capture after HOLD_S (hysteresis)
          const g = others[0][0]; st.pend = st.pend && st.pend.f === g ? st.pend : { f: g, t: T };
          if (T - st.pend.t >= HOLD_S) { event("captured", c, st.owner, g); st.owner = g; st.state = "HELD"; st.since = T; st.pend = null; }
          continue;
        }
        st.pend = st.pend && st.pend.f === "-" ? st.pend : { f: "-", t: T };
        if (T - st.pend.t >= HOLD_S) { event("vacant", c, st.owner, null); st.state = "VACANT"; st.vacantSince = T; st.vacGuess = false; st.since = T; st.pend = null; }
        continue;
      }
      if (st.state === "VACANT") {
        if (top && top[1] >= 2) {
          st.pend = st.pend && st.pend.f === top[0] ? st.pend : { f: top[0], t: T };
          if (T - st.pend.t >= HOLD_S) { if (top[0] !== st.owner) event("captured", c, st.owner, top[0]); st.owner = top[0]; st.state = "HELD"; st.since = T; st.pend = null; }
        } else st.pend = null;
      }
    }
  }
  function saveCamps() {
    const o = {}; for (const c of W.camps) if (c.st.since || c.st.lastObs) o[c.id] = { owner: c.st.owner, state: c.st.state, since: c.st.since, lastObs: c.st.lastObs, vacantSince: c.st.vacantSince, vacGuess: c.st.vacGuess, observedDiffers: c.st.observedDiffers };
    store.set("campState", o);
    const T = now(), last = W.snaps[W.snaps.length - 1];
    if (!last || T - last.t >= 300) {   // replay snapshot: one char owner + one char state per camp, every 5 min, 12 h
      let s = ""; for (const c of W.camps) s += String.fromCharCode(65 + Math.max(0, FACS.indexOf(c.st.owner))) + STATES.indexOf(c.st.state);
      const fc = {}; for (const c of W.camps) if (c.kind !== "mutant" && (c.st.state === "HELD" || c.st.state === "CONTESTED")) fc[c.st.owner] = (fc[c.st.owner] || 0) + 1;
      W.snaps.push({ t: T, s, fc, live: sqFresh() }); W.snaps = W.snaps.slice(-144); store.set("snaps", W.snaps);
    }
    store.set("pins", W.pins.slice(-2500));
  }
  function campStatesAt(T) {   // for replay
    let snap = null; for (const s of W.snaps) if (s.t <= T) snap = s;
    if (!snap) return null;
    return W.camps.map((c, i) => ({ owner: FACS[snap.s.charCodeAt(i * 2) - 65] || c.owner0, state: STATES[+snap.s[i * 2 + 1]] || "CONFIG" }));
  }
  const holds = (st) => st && (st.state === "HELD" || st.state === "CONTESTED" || st.state === "CONFIG" || st.state === "STALE");

  /* ---------------- territory: 50 m influence raster ---------------- */
  function computeTerritory(states) {
    const n = GW * GH, inf = new Map(), live = sqFresh();
    for (let i = 0; i < W.camps.length; i++) {
      const c = W.camps[i], st = states ? states[i] : c.st;
      if (c.kind === "mutant" || !holds(st) || !PAL[st.owner] || st.owner === "Mutants" || (c.z < -15)) continue;   // labs (deep z) stay out
      const sig = m2px(c.kind === "base" ? SIGMA_BASE_M : SIGMA_CAMP_M) / CELL;
      let fill = 0.6;
      if (live && !states && st.occ) { const own = (st.occ.find(([f]) => f === st.owner) || [0, 0])[1]; fill = clamp(own / Math.max(4, c.size || 10), 0.25, 1); }
      const conf = states ? 0.8 : (st.state === "CONFIG" ? 0.5 : clamp(st.conf || 0.5, 0.2, 1));
      const s = (W_KIND[c.kind] || 1) * fill * conf;
      let a = inf.get(st.owner); if (!a) { a = new Float32Array(n); inf.set(st.owner, a); }
      const cx = c.u / CELL, cy = c.v / CELL, R = Math.ceil(sig * 3), x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(GW - 1, Math.ceil(cx + R)), y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(GH - 1, Math.ceil(cy + R));
      const k = -1 / (2 * sig * sig);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const dx = x + 0.5 - cx, dy = y + 0.5 - cy; a[y * GW + x] += s * Math.exp((dx * dx + dy * dy) * k); }
    }
    const facs = [...inf.keys()], own = new Int16Array(n).fill(-1), second = new Int16Array(n).fill(-1), contested = new Uint8Array(n);
    const prev = W.terr && !states ? W.terr.own : null, prevFacs = W.terr ? W.terr.facs : [];
    for (let i = 0; i < n; i++) {
      let b1 = -1, v1 = 0, b2 = -1, v2 = 0;
      for (let f = 0; f < facs.length; f++) { const v = inf.get(facs[f])[i]; if (v > v1) { b2 = b1; v2 = v1; b1 = f; v1 = v; } else if (v > v2) { b2 = f; v2 = v; } }
      if (v1 < EPS) continue;
      if (prev && prev[i] >= 0) {   // hysteresis: keep the old owner unless the new one wins by more than 10 %
        const pf = facs.indexOf(prevFacs[prev[i]]);
        if (pf >= 0 && pf !== b1) { const pv = inf.get(facs[pf])[i]; if (pv >= EPS && v1 < pv * FLIP_MARGIN) { b2 = b1; v2 = v1; b1 = pf; v1 = pv; } }
      }
      own[i] = b1; second[i] = b2;
      if (b2 >= 0 && v2 >= EPS && isHostile(facs[b1], facs[b2]) && (v1 - v2) / (v1 + v2) < CONTEST_MARGIN) contested[i] = 1;
    }
    const area = {}; for (let i = 0; i < n; i++) if (own[i] >= 0) area[facs[own[i]]] = (area[facs[own[i]]] || 0) + CELL_M * CELL_M / 1e6;
    return { inf, facs, own, second, contested, area, t: now() };
  }

  /* ---------------- fronts: marching squares on D = I_A - I_B ---------------- */
  function contours(D, mask) {   // D on cell centres; returns polylines in cell coords
    const segs = [];
    const P = (x, y) => D[y * GW + x];
    for (let y = 0; y < GH - 1; y++) for (let x = 0; x < GW - 1; x++) {
      const i = y * GW + x; if (!mask[i] || !mask[i + 1] || !mask[i + GW] || !mask[i + GW + 1]) continue;
      const a = P(x, y), b = P(x + 1, y), c = P(x + 1, y + 1), d = P(x, y + 1);
      const code = (a > 0 ? 8 : 0) | (b > 0 ? 4 : 0) | (c > 0 ? 2 : 0) | (d > 0 ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const lerp = (p, q) => p / (p - q);
      const T = [x + lerp(a, b), y], R = [x + 1, y + lerp(b, c)], B = [x + lerp(d, c), y + 1], Lf = [x, y + lerp(a, d)];
      const add = (p, q) => segs.push([p, q]);
      switch (code) {
        case 1: case 14: add(Lf, B); break; case 2: case 13: add(B, R); break; case 3: case 12: add(Lf, R); break;
        case 4: case 11: add(T, R); break; case 6: case 9: add(T, B); break; case 7: case 8: add(Lf, T); break;
        case 5: add(Lf, T); add(B, R); break; case 10: add(T, R); add(Lf, B); break;
      }
    }
    // join segments by shared endpoints
    const key = (p) => Math.round(p[0] * 1000) + "," + Math.round(p[1] * 1000), ends = new Map();
    segs.forEach((s, i) => { for (const e of [0, 1]) { const k = key(s[e]); (ends.get(k) || ends.set(k, []).get(k)).push(i); } });
    const used = new Uint8Array(segs.length), lines = [];
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue; used[i] = 1;
      const line = [segs[i][0], segs[i][1]];
      for (const dir of [1, 0]) {
        for (;;) {
          const tip = dir ? line[line.length - 1] : line[0], cand = (ends.get(key(tip)) || []).find((j) => !used[j]);
          if (cand == null) break; used[cand] = 1;
          const s = segs[cand], nx = key(s[0]) === key(tip) ? s[1] : s[0];
          if (dir) line.push(nx); else line.unshift(nx);
        }
      }
      lines.push(line);
    }
    return lines;
  }
  function chaikin(pts, it) { for (let k = 0; k < it; k++) { const o = [pts[0]]; for (let i = 0; i < pts.length - 1; i++) { const p = pts[i], q = pts[i + 1]; o.push([p[0] * .75 + q[0] * .25, p[1] * .75 + q[1] * .25], [p[0] * .25 + q[0] * .75, p[1] * .25 + q[1] * .75]); } o.push(pts[pts.length - 1]); pts = o; } return pts; }
  function dp(pts, tol) {
    if (pts.length < 3) return pts;
    let md = 0, mi = 0; const [a, b] = [pts[0], pts[pts.length - 1]], L2 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
    for (let i = 1; i < pts.length - 1; i++) { const d = Math.abs((b[1] - a[1]) * pts[i][0] - (b[0] - a[0]) * pts[i][1] + b[0] * a[1] - b[1] * a[0]) / L2; if (d > md) { md = d; mi = i; } }
    return md > tol ? dp(pts.slice(0, mi + 1), tol).slice(0, -1).concat(dp(pts.slice(mi), tol)) : [a, b];
  }
  const lenCells = (l) => l.reduce((s, p, i) => i ? s + dpx(p, l[i - 1]) : 0, 0);
  function computeFronts(terr) {
    const { inf, facs, own } = terr, adj = new Map();
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW - 1; x++) for (const j of [y * GW + x + 1, (y + 1) * GW + x]) {
      const i = y * GW + x; if (j >= GW * GH) continue; const a = own[i], b = own[j];
      if (a >= 0 && b >= 0 && a !== b) { const k = keyPair(facs[a], facs[b]); adj.set(k, (adj.get(k) || 0) + 1); }
    }
    const fronts = [], borders = [], T = now();
    for (const [k, cnt] of adj) {
      if (cnt < 3) continue;
      const [A, B] = k.split("|"), IA = inf.get(A), IB = inf.get(B), hostile = isHostile(A, B);
      const D = new Float32Array(GW * GH), mask = new Uint8Array(GW * GH);
      for (let i = 0; i < D.length; i++) {
        D[i] = IA[i] - IB[i];
        const o = own[i] >= 0 ? facs[own[i]] : null;
        mask[i] = (o === A || o === B) && IA[i] > EPS * 0.5 && IB[i] > EPS * 0.5 ? 1 : 0;
      }
      for (const raw of contours(D, mask)) {
        if (lenCells(raw) < 3) continue;
        const line = dp(chaikin(raw, 2), 0.35).map(([x, y]) => [x * CELL, y * CELL]);
        const f = { a: A, b: B, hostile, pts: line, lenM: lenCells(raw) * CELL_M, key: k };
        // pressure: D now vs the oldest stored D at least 5 (aim 10) minutes back
        const old = W.dHist.find((h) => T - h.t >= 300 && h.D.has(k));
        if (old) {
          const OD = old.D.get(k); let s = 0, nS = 0;
          for (const [x, y] of raw) { const i = clamp(Math.round(y), 0, GH - 1) * GW + clamp(Math.round(x), 0, GW - 1); s += D[i] - OD[i]; nS++; }
          const m = s / Math.max(1, nS); f.gain = Math.abs(m) > 0.02 ? (m > 0 ? A : B) : null; f.pressure = m; f.since = T - old.t;
        }
        f.mid = line[Math.floor(line.length / 2)];
        f.battles = W.battles.filter((b) => b.state !== "ended" && line.some((p) => dpx(p, [b.u, b.v]) < m2px(600)));
        (hostile ? fronts : borders).push(f);
      }
      if (hostile) { (W._dNow || (W._dNow = new Map())).set(k, D); }
    }
    if (W._dNow) { W.dHist.push({ t: T, D: W._dNow }); W._dNow = null; W.dHist = W.dHist.filter((h) => T - h.t < 1500); }
    return { fronts: fronts.sort((a, b) => b.lenM - a.lenM), borders };
  }

  /* ---------------- rendering ---------------- */
  const G = {};   // layer groups
  function panes() {
    const m = M();
    const mk = (n, z, pe) => { if (!m.getPane(n)) { m.createPane(n); m.getPane(n).style.zIndex = z; m.getPane(n).style.pointerEvents = pe ? "" : "none"; } };
    mk("warTerr", 260); mk("warLines", 430); mk("warCamps", 452, true); mk("warScars", 455, true); mk("warForce", 642, true); mk("warBattle", 648, true); mk("warTop", 652, true);
  }
  const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  const patCache = new Map();
  function stripe(ctx, c1, c2) {
    const k = c1 + c2; if (patCache.has(k)) return patCache.get(k);
    const p = document.createElement("canvas"); p.width = p.height = 12; const x = p.getContext("2d");
    x.fillStyle = hexA(c1, .30); x.fillRect(0, 0, 12, 12); x.strokeStyle = hexA(c2, .55); x.lineWidth = 3;
    for (const o of [-12, 0, 12]) { x.beginPath(); x.moveTo(o, 12); x.lineTo(o + 12, 0); x.stroke(); }
    const pat = ctx.createPattern(p, "repeat"); patCache.set(k, pat); return pat;
  }
  function drawTerritory(terr) {
    G.terr.clearLayers(); if (!terr || !W.layers.territory) return;
    // soft-edged fill (blurred), contested hatch masked by a blurred contested area; the hard lines are the computed fronts/borders
    const S_ = 8, w = GW * S_, h = GH * S_, mk = () => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
    const { own, second, contested, facs } = terr, fill = mk(), fx = fill.getContext("2d"), hat = mk(), hx = hat.getContext("2d"), msk = mk(), mx = msk.getContext("2d");
    for (let i = 0; i < own.length; i++) {
      if (own[i] < 0) continue; const cx = (i % GW) * S_, cy = Math.floor(i / GW) * S_, f = facs[own[i]];
      fx.fillStyle = color(f); fx.fillRect(cx, cy, S_, S_);
      if (contested[i] && W.layers.contested) { hx.fillStyle = stripe(hx, color(f), color(facs[second[i]])); hx.fillRect(cx - 1, cy - 1, S_ + 2, S_ + 2); mx.fillStyle = "#fff"; mx.fillRect(cx, cy, S_, S_); }
    }
    const out = mk(), o = out.getContext("2d");
    o.globalAlpha = .26; o.filter = "blur(6px)"; o.drawImage(fill, 0, 0); o.filter = "none"; o.globalAlpha = 1;
    if (W.layers.contested) {
      const m2 = mk(), m2x = m2.getContext("2d"); m2x.filter = "blur(5px)"; m2x.drawImage(msk, 0, 0);
      hx.globalCompositeOperation = "destination-in"; hx.drawImage(m2, 0, 0); o.drawImage(hat, 0, 0);
    }
    W._terrOv = L.imageOverlay(out.toDataURL("image/png"), [LLf(0, GH * CELL), LLf(GW * CELL, 0)], { pane: "warTerr", interactive: false, opacity: terrOpacity() }).addTo(G.terr);
  }
  function terrOpacity() {   // full at Zone zoom, lighter close in so the basemap reads
    const m = M(), z0 = (typeof S !== "undefined" && S.fitZoom) || m.getMinZoom();
    return clamp(1 - (m.getZoom() - z0 - 1) * 0.28, 0.38, 1);
  }
  function barbs(f) {   // WWI-style teeth, pointing the way the gaining side is pushing
    if (!f.gain) return [];
    const out = [], pts = f.pts, step = m2px(220), sz = m2px(55), toB = f.gain === f.a;   // A gaining -> teeth point into B
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], L0 = Math.hypot(x1 - x0, y1 - y0); if (!L0) continue;
      const ux = (x1 - x0) / L0, uy = (y1 - y0) / L0;
      for (let s = step - acc; s < L0; s += step) {
        const px = x0 + ux * s, py = y0 + uy * s;
        // which normal points into the loser? sample D direction using camps: test both sides against influence grid
        let nx = -uy, ny = ux;
        const t = W.terr, ci = (u, v) => clamp(Math.floor(v / CELL), 0, GH - 1) * GW + clamp(Math.floor(u / CELL), 0, GW - 1);
        if (t) { const IA = t.inf.get(f.a), IB = t.inf.get(f.b); if (IA && IB) { const j = ci(px + nx * m2px(120), py + ny * m2px(120)); const intoB = IB[j] > IA[j]; if (intoB !== toB) { nx = -nx; ny = -ny; } } }
        out.push([[px - ux * sz * .5, py - uy * sz * .5], [px + nx * sz, py + ny * sz], [px + ux * sz * .5, py + uy * sz * .5]]);
      }
      acc = (acc + L0) % step;
    }
    return out;
  }
  function drawLines() {
    G.lines.clearLayers();
    if (W.layers.borders) for (const b of W.borders) L.polyline(b.pts.map((p) => LLf(...p)), { pane: "warLines", color: "#cfc6a8", weight: 1, opacity: .55, dashArray: "1 5", interactive: false }).addTo(G.lines);
    if (!W.layers.fronts) return;
    const m_ = M(), zoomedIn = m_.getZoom() >= ((typeof S !== "undefined" && S.fitZoom) || m_.getMinZoom()) + 1.5;
    for (const f of W.fronts) {
      const ll_ = f.pts.map((p) => LLf(...p)), hot = f.battles.some((b) => b.state === "active");
      L.polyline(ll_, { pane: "warLines", color: "#0b0a08", weight: hot ? 6.5 : 5, opacity: .85, interactive: false }).addTo(G.lines);
      L.polyline(ll_, { pane: "warLines", color: hot ? "#ff5a3c" : "#E8D9A8", weight: 2.5, opacity: 1, interactive: false }).addTo(G.lines);
      for (const tri of barbs(f)) L.polygon(tri.map((p) => LLf(...p)), { pane: "warLines", color: "#0b0a08", weight: 1, fillColor: color(f.gain), fillOpacity: 1, interactive: false }).addTo(G.lines);
      if (f.lenM >= 500 && f.mid && (zoomedIn || hot || W.fronts.indexOf(f) < 5)) {
        L.marker(LLf(...f.mid), { pane: "warTop", interactive: false, keyboard: false, icon: L.divIcon({ className: "wm-flab", iconSize: [0, 0],
          html: `<span><b style="color:${color(f.a)}">${esc(f.a)}</b> ✕ <b style="color:${color(f.b)}">${esc(f.b)}</b>${f.gain ? ` <i>▶ ${esc(f.gain)}</i>` : ""}</span>` }) }).addTo(G.lines);
      }
    }
  }
  const campMk = new Map();
  function campIcon(c, st) {
    const T = now(), mut = c.kind === "mutant";
    if (mut) return { sig: "m" + (st.mut ? 1 : 0), html: `<div class="wm-mut${st.mut ? "" : " empty"}" title="Mutant lair"></div>`, size: 12 };
    const col = color(st.owner), op = st.state === "STALE" ? .35 + .5 * (st.conf || 0) : st.state === "CONFIG" ? .7 : st.state === "OFF" ? .5 : 1;
    let tag = "";
    if (st.underAttack) tag = `<span class="wm-tag atk">UNDER ATTACK</span>`;
    else if (st.state === "VACANT" && !st.vacGuess) { const left = VACANT_S - (T - (st.vacantSince || T)); tag = `<span class="wm-tag vac">VACANT${left > 0 ? " " + mmss(left) : ""}</span>`; }
    else if (st.state === "CONTESTED") tag = `<span class="wm-tag con">CONTESTED</span>`;
    const q = st.state === "STALE" ? `<em>?</em>` : "";
    const cls = `wm-camp k-${c.kind} s-${st.state}${st.underAttack ? " atk" : ""}`;
    const sig = [st.owner, st.state, st.underAttack ? 1 : 0, st.state === "VACANT" ? Math.floor((T - (st.vacantSince || T)) / 15) : 0, Math.round(op * 10)].join("|");
    return { sig, size: c.kind === "base" ? 16 : c.kind === "hub" ? 9 : 12, html: `<div class="${cls}" style="--c:${col};opacity:${op}">${q}</div>${tag}` };
  }
  function campVisible(c, st, z, z0) {
    if (c.kind === "mutant") return W.layers.mutants && z >= z0 + 1.5;
    if (!W.layers.camps) return false;
    if (st.underAttack || st.state === "CONTESTED" || (st.state === "VACANT" && !st.vacGuess && now() - (st.vacantSince || 0) < 3600)) return true;
    if (st.state === "OFF") return z >= z0 + 3;
    if (c.kind === "base") return true;
    if (c.kind === "hub") return z >= z0 + 2.5;
    return z >= z0 + 1.25;
  }
  function campPopup(c) {
    const st = c.st, T = now();
    return `<b>${esc(c.name || "Camp")} </b><span class="wm-dim">${esc(c.region || "")} · ${gridRef(c.u, c.v)} · ${c.kind}${c.size ? " · max " + c.size : ""}</span><br>` +
      `Owner <b style="color:${color(st.owner)}">${esc(st.owner)}</b> · ${st.state}${st.underAttack ? " · <b style='color:#ff5a3c'>UNDER ATTACK</b>" : ""}` +
      (st.state === "VACANT" ? ` · refill/capture window ${mmss(VACANT_S - (T - (st.vacantSince || T)))}` : "") +
      `<br>Config owner ${esc(c.owner0)}${st.observedDiffers ? " (live occupant differs)" : ""}` +
      (st.occ && st.occ.length ? `<br>Here now: ${st.occ.slice(0, 4).map(([f, n]) => `<span style="color:${color(f)}">${esc(f)} ${n}</span>`).join(" · ")}` : "") +
      `<br><span class="wm-dim">${st.lastObs ? "seen " + ago(T - st.lastObs) + " ago · confidence " + Math.round((st.conf || 0) * 100) + "%" : "not observed: config default"}${c.start_on ? "" : " · off at start (quest/director)"}</span>`;
  }
  function drawCamps(states) {
    const m = M(), z = m.getZoom(), z0 = (typeof S !== "undefined" && S.fitZoom) || m.getMinZoom();
    W.camps.forEach((c, i) => {
      const st = states ? Object.assign({}, c.st, states[i], { underAttack: false }) : c.st;
      let mk = campMk.get(c.id);
      if (!campVisible(c, st, z, z0)) { if (mk && G.camps.hasLayer(mk)) G.camps.removeLayer(mk); return; }
      const ic = campIcon(c, st);
      if (!mk) { mk = L.marker(LLf(c.u, c.v), { pane: "warCamps", keyboard: false }); mk.bindPopup(() => campPopup(c), { maxWidth: 290 }); campMk.set(c.id, mk); }
      if (mk._sig !== ic.sig) { mk.setIcon(L.divIcon({ className: "wm-ci", iconSize: [ic.size, ic.size], iconAnchor: [ic.size / 2, ic.size / 2], html: ic.html })); mk._sig = ic.sig; }
      if (!G.camps.hasLayer(mk)) mk.addTo(G.camps);
    });
  }
  function battleLabel(b) { return b.sides.length >= 2 ? `${b.sides[0].f.toUpperCase()} × ${b.sides[1].f.toUpperCase()}` : `${(b.sides[0] || { f: "?" }).f.toUpperCase()} × ?`; }
  function drawBattles(T) {
    G.battles.clearLayers(); G.scars.clearLayers(); T = T || now();
    for (const b of W.battles) {
      if (b.state === "ended") {
        if (!W.layers.scars) continue;
        const op = clamp(1 - (T - b.last) / SCAR_KEEP_S, .25, .9);
        L.marker(LLf(b.u, b.v), { pane: "warScars", keyboard: false, icon: L.divIcon({ className: "wm-scar", iconSize: [14, 14], iconAnchor: [7, 7], html: `<span style="opacity:${op}">✕</span>` }) })
          .bindPopup(`<b>Battle scar</b> · ${esc(battleLabel(b))}<br>${b.lost} lost · ${ago(T - b.first)} ago · lasted ${ago(b.last - b.first)} · ${b.grid}<br><span class="wm-dim">${esc(b.src.join(", "))}</span>`).addTo(G.scars);
        continue;
      }
      if (!W.layers.battles) continue;
      const act = b.state === "active", r = Math.round(clamp(26 + Math.sqrt(b.intensity * 4 + b.lost) * 6, 26, 70));
      const c1 = color((b.sides[0] || {}).f), c2 = color((b.sides[1] || b.sides[0] || {}).f);
      const mk = L.marker(LLf(b.u, b.v), { pane: "warBattle", keyboard: false, icon: L.divIcon({ className: "wm-bt", iconSize: [r, r], iconAnchor: [r / 2, r / 2],
        html: `<div class="ring${act ? " p" : ""}" style="width:${r}px;height:${r}px;background:conic-gradient(${c1} 0 50%,${c2} 50% 100%);opacity:${act ? 1 : .55}"></div><div class="core"></div><span>${esc(battleLabel(b))} · ${ago(T - b.first)}</span>` }) });
      mk.bindPopup(() => `<b>${esc(battleLabel(b))}</b> · ${b.state.toUpperCase()}<br>${b.sides.slice(0, 4).map((s) => `<span style="color:${color(s.f)}">${esc(s.f)}${s.n ? " " + s.n : ""}${s.lost ? " −" + s.lost : ""}</span>`).join(" · ")}` +
        `<br>${b.lost} lost · ${b.pins} reports · ${b.intensity.toFixed(1)}/min · started ${ago(T - b.first)} ago · ${b.grid}${b.camp ? " · near " + esc(b.camp.name || "camp") : ""}<br><span class="wm-dim">${esc(b.src.join(", "))}</span>`, { maxWidth: 290 });
      mk.addTo(G.battles); b._mk = mk;
    }
  }
  const SIZE_MARK = (n) => n >= 26 ? "|" : n >= 13 ? "•••" : n >= 8 ? "••" : "•";
  function drawForces() {
    G.forces.clearLayers(); if (!W.layers.forces || W.replayT) return;
    for (const tr of W.forceList || []) {
      const col = color(tr.fac), deg = tr.hdg * 180 / Math.PI;
      if (tr.pts.length > 1) L.polyline(tr.pts.map((p) => LLf(p[1], p[2])), { pane: "warForce", color: col, weight: 2.5, opacity: .45, dashArray: "2 4", interactive: false }).addTo(G.forces);
      if (tr.target) {
        L.polyline([LLf(tr.u, tr.v), LLf(tr.target.u, tr.target.v)], { pane: "warForce", color: col, weight: 2, opacity: .9, dashArray: "8 6", interactive: false }).addTo(G.forces);
        L.marker(LLf((tr.u + tr.target.u) / 2, (tr.v + tr.target.v) / 2), { pane: "warForce", interactive: false, icon: L.divIcon({ className: "wm-axis", iconSize: [0, 0], html: `<span style="color:${col}">→ ${esc(tr.target.name || tr.target.region || gridRef(tr.target.u, tr.target.v))}</span>` }) }).addTo(G.forces);
      }
      L.marker(LLf(tr.u, tr.v), { pane: "warForce", keyboard: false, icon: L.divIcon({ className: "wm-nato", iconSize: [30, 30], iconAnchor: [15, 15],
        html: `<i class="arr" style="transform:rotate(${deg}deg)"><b style="border-left-color:${col}"></b></i><div class="sz" style="color:${col}">${SIZE_MARK(tr.n)}</div><div class="box" style="--c:${col}"><svg viewBox="0 0 24 16"><path d="M1 1L23 15M23 1L1 15" stroke="${col}" stroke-width="1.6"/></svg></div>` }) })
        .bindPopup(`<b style="color:${col}">${esc(tr.fac)}</b> force · ${tr.n} men · ${tr.speed.toFixed(1)} m/s · heading ${Math.round((deg + 450) % 360)}°<br>${tr.target ? "Axis of advance → " + esc(tr.target.name || "camp") + " (" + esc(tr.target.st.owner) + ")" : "no hostile camp ahead within 2 km"}<br><span class="wm-dim">${esc(tr.region)} · ${gridRef(tr.u, tr.v)} · Black Box squad ${esc(tr.id)}</span>`).addTo(G.forces);
    }
  }
  function drawGrid() {
    G.grid.clearLayers(); if (!W.layers.grid) return;
    const k = m2px(1000);
    for (let x = 0; x <= MAP_W; x += k) L.polyline([LLf(x, 0), LLf(x, MAP_H)], { pane: "warLines", color: "#d8cfb0", weight: 1, opacity: .35, interactive: false }).addTo(G.grid);
    for (let y = 0; y <= MAP_H; y += k) L.polyline([LLf(0, y), LLf(MAP_W, y)], { pane: "warLines", color: "#d8cfb0", weight: 1, opacity: .35, interactive: false }).addTo(G.grid);
    for (let x = 0; x < MAP_W; x += k) for (let y = 0; y < MAP_H; y += k)
      L.marker(LLf(x + 3, y + 3), { pane: "warLines", interactive: false, icon: L.divIcon({ className: "wm-grid", iconSize: [0, 0], html: `<span>${gridRef(x + 1, y + 1)}</span>` }) }).addTo(G.grid);
  }
  function drawRing() {
    G.ring.clearLayers(); if (!W.layers.ring) return;
    const D = dataObj(), p = D && D.player;
    if (!p || p.u == null) return;
    L.circle(LLf(p.u, p.v), { pane: "warLines", radius: m2px(ONLINE_R_M) * ((typeof S !== "undefined" && S.scale) || 1), color: "#E8D9A8", weight: 1.5, dashArray: "4 4", fill: false, interactive: false }).addTo(G.ring);
  }
  function drawRAL() {
    G.ral.clearLayers(); if (!W.layers.ral) return;
    for (const f of W.ralFronts || []) L.marker(LLf(...f.center), { pane: "warTop", keyboard: false, icon: L.divIcon({ className: "wm-ral", iconSize: [26, 26], iconAnchor: [13, 13], html: `<div>${f.n}</div>` }) })
      .bindPopup(`<b>${esc(f.name)}</b> · Real A-Life front area (${f.status})<br>${esc(f.A)} vs ${esc(f.B)}`).addTo(G.ral);
  }
  function renderAll() {
    const T = W.replayT || now();
    drawTerritory(W.terr); drawLines(); drawCamps(W.replayStates); drawBattles(T); drawForces(); drawRing();
  }

  /* ---------------- css ---------------- */
  function css() {
    const st = document.createElement("style"); st.id = "war-map-css";
    st.textContent = `
html.war-look .zh-pop{display:none!important}
html.war-look .zh-base,html.war-look .zh-base img,html.war-look .leaflet-tile-pane,html.war-look .leaflet-image-layer.zh-basemap{filter:grayscale(1) sepia(.25) brightness(.6)!important}
.war-btn{position:fixed;right:calc(76px + env(safe-area-inset-right));bottom:calc(196px + env(safe-area-inset-bottom));z-index:1200;width:56px;height:56px;border-radius:50%;
 border:2px solid #C8352E;background:rgba(14,13,10,.94);color:#efe6cc;font:800 12px/1 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.6);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
.war-btn .n{font:800 11px/1 system-ui;color:#ff5a3c}.war-btn.on{background:#3a1410}
.wm-sheet{position:fixed;left:0;right:0;bottom:0;z-index:1250;max-height:62vh;display:none;flex-direction:column;background:rgba(16,15,12,.97);color:#e9e1c8;
 border-top:2px solid #C8352E;border-radius:14px 14px 0 0;padding-bottom:env(safe-area-inset-bottom);font:14px/1.35 system-ui,-apple-system,sans-serif}
@media(min-width:900px){.wm-sheet{left:auto;right:12px;bottom:12px;width:440px;border-radius:14px;border:2px solid #C8352E;max-height:78vh}}
.wm-sheet.open{display:flex}
.wm-hd{display:flex;gap:4px;padding:8px 8px 6px;align-items:center}
.wm-tab{flex:1;min-height:44px;border:1px solid #3b382e;background:#1d1b16;color:#e9e1c8;border-radius:10px;font:700 13.5px system-ui;padding:0 4px}
.wm-tab.on{background:#C8352E;border-color:#C8352E;color:#fff}
.wm-x{width:44px;height:44px;border:0;background:none;color:#aaa;font:700 22px system-ui}
.wm-body{overflow-y:auto;-webkit-overflow-scrolling:touch;padding:0 10px 10px}
.wm-row{display:flex;align-items:center;gap:10px;min-height:52px;padding:5px 0;border-bottom:1px solid #2a2820}
.wm-main{flex:1;min-width:0}.wm-t{font:700 14.5px system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wm-s{font:12.5px/1.3 system-ui;color:#b8b093}
.wm-go{flex:none;min-width:52px;min-height:44px;border-radius:10px;border:1px solid #C8352E;background:#2c120e;color:#fff;font:800 14px system-ui}
.wm-h{font:800 11.5px system-ui;letter-spacing:.08em;color:#9c8a55;margin:10px 0 4px;text-transform:uppercase}
.wm-dim{color:#8f8770;font-size:12px}
.wm-tbl{width:100%;border-collapse:collapse;font:12.5px system-ui}.wm-tbl td,.wm-tbl th{padding:4px 3px;border-bottom:1px solid #2a2820;text-align:right}.wm-tbl td:first-child,.wm-tbl th:first-child{text-align:left}
.wm-tbl th{color:#9c8a55;font-weight:700}
.wm-tick{font:12.5px/1.35 system-ui;color:#d8cfb0;max-height:130px;overflow:hidden}.wm-tick div{padding:2px 0;border-bottom:1px dotted #2a2820}
.wm-tg{display:flex;align-items:center;justify-content:space-between;min-height:44px;border-bottom:1px solid #2a2820}
.wm-tg input{width:24px;height:24px;accent-color:#C8352E}
.wm-btn{min-height:44px;border-radius:10px;border:1px solid #3b382e;background:#1d1b16;color:#e9e1c8;font:700 13.5px system-ui;padding:0 12px}
.wm-btn.on{border-color:#E0B43A;color:#E0B43A}
.wm-status{position:fixed;left:0;right:0;bottom:calc(150px + env(safe-area-inset-bottom));z-index:1230;display:none;gap:6px;align-items:center;padding:4px 8px;
 background:rgba(12,11,9,.92);border-top:1px solid #3b382e;border-bottom:1px solid #3b382e;color:#cfc6a8;font:700 11.5px/1.2 system-ui;white-space:nowrap;overflow:hidden}
.wm-status.on{display:flex}.wm-status .sat{background:#C8352E;color:#fff;padding:2px 6px;border-radius:4px}.wm-status .ok{color:#7FB02E}.wm-status .bad{color:#ff5a3c}
.wm-status .rp{background:#E0B43A;color:#141208;padding:2px 6px;border-radius:4px}
@media(min-width:900px){.wm-status{left:12px;right:auto;bottom:60px;border:1px solid #3b382e;border-radius:8px}}
.wm-card{position:fixed;left:calc(8px + env(safe-area-inset-left));right:calc(8px + env(safe-area-inset-right));bottom:calc(178px + env(safe-area-inset-bottom));z-index:1240;display:none;
 background:rgba(14,13,10,.95);color:#e9e1c8;border:2px solid #C8352E;border-radius:14px;padding:8px 10px 6px;font:13.5px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.6);max-height:36vh;overflow:hidden}
@media(min-width:900px){.wm-card{left:auto;right:84px;bottom:24px;width:410px}}
.wc-top{display:flex;align-items:center;gap:8px}.wc-t{flex:1;min-width:0;font:800 15.5px system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wc-nav{display:flex;gap:4px}.wc-nav button{width:44px;height:44px;border-radius:10px;border:1px solid #3b382e;background:#1d1b16;color:#fff;font:700 15px system-ui}
.wc-sides{display:flex;justify-content:space-between;gap:8px;margin-top:5px;font:700 14.5px system-ui}
.wc-bar{display:flex;height:6px;border-radius:3px;overflow:hidden;margin-top:4px;background:#333}
.wc-s{margin-top:3px;color:#d6cdb2}.wc-prog{height:3px;background:#2a2820;border-radius:2px;margin-top:6px;overflow:hidden}.wc-prog i{display:block;height:100%;background:#C8352E}
.wm-pill{display:inline-block;padding:1px 6px;border-radius:7px;font:800 11px system-ui;color:#12100b;background:var(--c);margin-right:4px}
.wm-ci{background:none!important;border:0!important}
.wm-camp{position:absolute;inset:0;background:var(--c);border:2px solid #0b0a08;box-shadow:0 0 0 1px rgba(0,0,0,.6)}
.wm-camp.k-camp{border-radius:50%}.wm-camp.k-hub{transform:rotate(45deg);border-width:1px}
.wm-camp.s-CONTESTED{border:2px dashed #ff5a3c}.wm-camp.s-VACANT{background:transparent;border:2px solid var(--c)}
.wm-camp.s-STALE{filter:grayscale(.8)}.wm-camp.s-OFF{background:transparent;border:1px dashed var(--c)}
.wm-camp.atk{box-shadow:0 0 0 2px #ff5a3c,0 0 8px #ff5a3c}
.wm-camp em{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:800 9px system-ui;color:#000;font-style:normal}
.wm-tag{position:absolute;left:50%;top:100%;transform:translate(-50%,2px);white-space:nowrap;font:800 9.5px/1 system-ui;padding:2px 4px;border-radius:3px;background:#0b0a08;color:#E8D9A8;letter-spacing:.03em}
.wm-tag.atk{background:#C8352E;color:#fff}.wm-tag.con{color:#ff9a6a}.wm-tag.vac{color:#E0B43A}
.wm-mut{position:absolute;inset:0;border-radius:50%;border:1.5px solid #8a8a8a;background:repeating-linear-gradient(45deg,#6B6B6B 0 2px,rgba(30,30,30,.5) 2px 4px)}.wm-mut.empty{opacity:.45}
.wm-flab,.wm-axis,.wm-grid{background:none!important;border:0!important}
.wm-flab span{position:absolute;transform:translate(-50%,-140%);white-space:nowrap;font:800 10.5px/1 system-ui;background:rgba(11,10,8,.85);color:#E8D9A8;padding:3px 5px;border-radius:4px;border:1px solid #3b382e}
.wm-flab i{color:#ff9a6a;font-style:normal}
.wm-axis span{position:absolute;transform:translate(-50%,-50%);white-space:nowrap;font:800 10.5px system-ui;text-shadow:0 0 3px #000,0 0 3px #000}
.wm-grid span{position:absolute;font:800 10px system-ui;color:rgba(232,217,168,.55);text-shadow:0 0 2px #000}
.wm-scar{background:none!important;border:0!important}.wm-scar span{display:block;font:800 13px/14px system-ui;color:#a07a5a;text-align:center;text-shadow:0 0 2px #000}
.wm-bt{background:none!important;border:0!important}
.wm-bt .ring{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:50%;-webkit-mask:radial-gradient(circle,transparent 52%,#000 54%);mask:radial-gradient(circle,transparent 52%,#000 54%)}
.wm-bt .ring.p{animation:wmp 1.6s ease-out infinite}
@keyframes wmp{0%{opacity:1;transform:translate(-50%,-50%) scale(.7)}100%{opacity:.15;transform:translate(-50%,-50%) scale(1.35)}}
.wm-bt .core{position:absolute;left:50%;top:50%;width:10px;height:10px;transform:translate(-50%,-50%) rotate(45deg);background:#ff5a3c;border:1.5px solid #0b0a08}
.wm-bt span{position:absolute;left:50%;top:100%;transform:translate(-50%,2px);white-space:nowrap;font:800 10px system-ui;color:#fff;background:rgba(11,10,8,.85);padding:2px 4px;border-radius:3px}
.wm-nato{background:none!important;border:0!important}
.wm-nato .box{position:absolute;left:3px;top:8px;width:24px;height:16px;border:2px solid var(--c);background:rgba(12,11,9,.75);box-sizing:border-box}
.wm-nato .box svg{position:absolute;inset:0;width:100%;height:100%}
.wm-nato .sz{position:absolute;left:0;right:0;top:-3px;text-align:center;font:900 10px/10px system-ui;text-shadow:0 0 2px #000}
.wm-nato .arr{position:absolute;left:15px;top:16px;width:0;height:0;transform-origin:0 0}
.wm-nato .arr b{position:absolute;left:14px;top:-5px;border-left:10px solid;border-top:5px solid transparent;border-bottom:5px solid transparent}
.wm-ral{background:none!important;border:0!important}.wm-ral div{width:26px;height:26px;border-radius:50%;border:2px dashed #E8D9A8;color:#E8D9A8;font:800 12px/22px system-ui;text-align:center;background:rgba(11,10,8,.7)}
.wm-replay{display:flex;gap:8px;align-items:center;margin:6px 0}.wm-replay input{flex:1;height:44px;accent-color:#E0B43A}
`;
    document.head.appendChild(st);
  }

  /* ---------------- war map mode (on/off) ---------------- */
  const PAGE_HIDE = ["groups", "actors", "fights", "fightdots", "hotspots", "territory", "fronts", "zpulse", "musters", "enemycamps", "campfires"];
  function setMode(on) {
    W.on = on; store.set("on", on);
    const m = M();
    for (const k of Object.keys(G)) { if (on) G[k].addTo(m); else m.removeLayer(G[k]); }
    document.documentElement.classList.toggle("war-look", on && W.layers.look);
    focusPage(on && W.layers.look);
    document.getElementById("war-btn").classList.toggle("on", on);
    document.getElementById("wm-status").classList.toggle("on", on);
    if (!on) { tourStop("off"); document.getElementById("wm-sheet").classList.remove("open"); }
    else { recompute(true); }
  }
  function focusPage(on) {   // hide the page's own busy layers in war mode, put them back after
    const saved = store.get("pageLayers", null);
    if (on) {
      const keep = saved || {};
      for (const k of PAGE_HIDE) { const i = document.querySelector(`input[data-layer="${k}"]`); if (!i) continue; if (!saved) keep[k] = i.checked; if (i.checked) i.click(); }
      if (!saved) store.set("pageLayers", keep);
    } else if (saved) {
      for (const k of Object.keys(saved)) { const i = document.querySelector(`input[data-layer="${k}"]`); if (i && i.checked !== saved[k]) i.click(); }
      store.set("pageLayers", null);
    }
  }

  /* ---------------- UI ---------------- */
  function ui() {
    const b = document.createElement("button"); b.className = "war-btn"; b.id = "war-btn"; b.innerHTML = `<span>WAR</span><span class="n" id="war-btn-n">–</span>`; document.body.appendChild(b);
    const s = document.createElement("div"); s.className = "wm-sheet"; s.id = "wm-sheet";
    s.innerHTML = `<div class="wm-hd"><button class="wm-tab on" data-t="sitrep">SITREP</button><button class="wm-tab" data-t="fronts">Fronts</button><button class="wm-tab" data-t="battles">Battles</button><button class="wm-tab" data-t="layers">Layers</button><button class="wm-x" aria-label="Close">×</button></div><div class="wm-body" id="wm-body"></div>`;
    document.body.appendChild(s);
    const st = document.createElement("div"); st.className = "wm-status"; st.id = "wm-status"; document.body.appendChild(st);
    const c = document.createElement("div"); c.id = "wm-card"; c.className = "wm-card"; document.body.appendChild(c);
    W.tab = "sitrep";
    b.onclick = () => { if (!W.on) setMode(true); s.classList.toggle("open"); renderSheet(); };
    s.querySelector(".wm-x").onclick = () => s.classList.remove("open");
    s.querySelectorAll(".wm-tab").forEach((t) => t.onclick = () => { W.tab = t.dataset.t; s.querySelectorAll(".wm-tab").forEach((x) => x.classList.toggle("on", x === t)); renderSheet(); });
    s.addEventListener("click", (e) => {
      const g = e.target.closest("[data-go]"); if (g) { const [k, i] = g.dataset.go.split(":"); goTo(k, i); return; }
      const a = e.target.closest("[data-act]"); if (!a) return;
      const act = a.dataset.act;
      if (act === "tour") { if (TOUR.on) tourStop("off"); else tourStart(); }
      else if (act === "exit") setMode(false);
      else if (act === "live") { setReplay(null); }
    });
    s.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.layer) { W.layers[t.dataset.layer] = t.checked; store.set("layers", W.layers);
        if (t.dataset.layer === "look") { document.documentElement.classList.toggle("war-look", t.checked); focusPage(t.checked); }
        if (t.dataset.layer === "grid") drawGrid(); else if (t.dataset.layer === "ral") drawRAL(); else renderAll(); }
    });
    s.addEventListener("input", (e) => { if (e.target.id === "wm-rp") { const v = +e.target.value; setReplay(v === 0 ? null : now() - v * 60); } });
    c.addEventListener("click", (e) => { const k = e.target.closest("[data-k]"); if (!k) return; if (k.dataset.k === "x") tourStop("off"); else tourStepKey(+k.dataset.k); });
    const m = M(), el = m.getContainer();
    const stop = () => { if (TOUR.on && now() - TOUR.startedAt > 0.6) tourStop("you moved the map"); };
    ["pointerdown", "touchstart", "wheel"].forEach((ev) => el.addEventListener(ev, stop, { passive: true }));
    m.on("dragstart", stop);
    let zl = 0; m.on("zoomend", () => { if (!W.on) return; drawCamps(W.replayStates); if (W._terrOv) W._terrOv.setOpacity(terrOpacity());
      const zi = m.getZoom() >= baseZ() + 1.5; if (zi !== zl) { zl = zi; drawLines(); } });
    document.addEventListener("keydown", (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || "")) return;
      if (e.key === "PageDown" || e.key === "PageUp") { e.preventDefault(); if (!W.on) setMode(true); tourStepKey(e.key === "PageDown" ? 1 : -1); }
      else if ((e.key === "End" || e.key === "Escape") && TOUR.on) { e.preventDefault(); tourStop("off"); }
    });
  }
  function spark(vals) {
    if (!vals.length) return "";
    const mx = Math.max(1, ...vals), w = 56, h = 14, st = w / Math.max(1, vals.length - 1);
    return `<svg width="${w}" height="${h}"><polyline fill="none" stroke="#E0B43A" stroke-width="1.5" points="${vals.map((v, i) => (i * st).toFixed(1) + "," + (h - 1 - (v / mx) * (h - 2)).toFixed(1)).join(" ")}"/></svg>`;
  }
  function censusByFaction() {
    const D = dataObj(), c = (W.sq && W.sq.census) || (D && D.census), out = {};
    for (const r of (c && c.regions) || []) for (const f of r.factions || []) out[name(f.name)] = (out[name(f.name)] || 0) + f.count;
    return out;
  }
  function census() { const D = dataObj(), c = D && D.census; return c && c.totals ? c.totals.alive : null; }
  function renderSheet() {
    const body = document.getElementById("wm-body"); if (!body || !document.getElementById("wm-sheet").classList.contains("open")) return;
    const T = W.replayT || now(); let h = "";
    const tourBtn = `<div style="display:flex;gap:6px;margin:4px 0 2px"><button class="wm-btn${TOUR.on ? " on" : ""}" data-act="tour" style="flex:1">${TOUR.on ? "■ Stop war tour" : "▶ War tour (fronts + fights)"}</button><button class="wm-btn" data-act="exit">Exit war map</button></div>`;
    if (W.tab === "sitrep") {
      const alive = census(), sat = alive && alive >= POP_CAP * SAT_FRAC;
      h += tourBtn;
      h += `<div class="wm-s">${alive ? `Census <b>${alive.toLocaleString()}</b> / ${POP_CAP.toLocaleString()} cap${sat ? ` · <b style="color:#ff5a3c">SATURATED</b>: refills and attacks can stall, so a still front may be frozen, not a stalemate` : ""}` : "Census not in feed"} · ${W.hostile.size} hostile pairs${W.warEvidence && W.warEvidence.length ? " (" + W.warEvidence.length + " from live war deaths)" : ""}</div>`;
      h += `<div class="wm-h">Recent captures</div>`;
      const caps = W.captures.filter((e) => e.type === "captured" || e.type === "vacant" || e.type === "activated").slice(0, 8);
      h += caps.length ? caps.map((e) => `<div class="wm-row" style="min-height:40px"><div class="wm-main"><div class="wm-t" style="font-size:13.5px">${esc(e.name)} <span class="wm-dim">${e.grid}</span></div><div class="wm-s">${e.type === "captured" ? `<span style="color:${color(e.from)}">${esc(e.from)}</span> → <b style="color:${color(e.to)}">${esc(e.to)}</b>` : e.type === "vacant" ? `<span style="color:${color(e.from)}">${esc(e.from)}</span> gone · VACANT` : `switched on · <b style="color:${color(e.to)}">${esc(e.to)}</b>`} · ${ago(now() - e.t)} ago</div></div><button class="wm-go" data-go="p:${e.u},${e.v}">Go</button></div>`).join("")
        : `<div class="wm-dim">No captures seen yet. Captures are worked out live from squads at camps (2 min hold), so they only build up while a home page is open.</div>`;
      h += `<div class="wm-h">Active battles</div>`;
      const act = W.battles.filter((b) => b.state !== "ended").slice(0, 5);
      h += act.length ? act.map((b) => `<div class="wm-row"><div class="wm-main"><div class="wm-t">${esc(battleLabel(b))}</div><div class="wm-s">${b.state.toUpperCase()} · ${b.lost} lost · ${b.grid}${b.camp ? " · " + esc(b.camp.name || "") : ""} · ${ago(T - b.last)} ago</div></div><button class="wm-go" data-go="b:${W.battles.indexOf(b)}">Go</button></div>`).join("")
        : `<div class="wm-dim">No active or cooling battles.</div>`;
      const fc = {}; for (const c of W.camps) if (c.kind !== "mutant" && holds(c.st)) fc[c.st.owner] = (fc[c.st.owner] || 0) + 1;
      const agents = censusByFaction(), area = (W.terr && W.terr.area) || {}, snaps = W.snaps.filter((s) => now() - s.t < 6 * 3600);
      const facs = Object.keys(PAL).filter((f) => f !== "Mutants" && f !== "Unknown" && (fc[f] || agents[f])).sort((a, b) => (fc[b] || 0) - (fc[a] || 0));
      h += `<div class="wm-h">Factions</div><table class="wm-tbl"><tr><th>Faction</th><th>Camps</th><th>km²</th><th>Agents</th><th>6 h</th></tr>` +
        facs.map((f) => `<tr><td><b style="color:${color(f)}">${esc(f)}</b></td><td>${fc[f] || 0}</td><td>${(area[f] || 0).toFixed(1)}</td><td>${agents[f] || "–"}</td><td>${spark(snaps.map((s) => s.fc[f] || 0))}</td></tr>`).join("") + `</table>`;
      h += `<div class="wm-h">Radio</div><div class="wm-tick">${ticker().map((t) => `<div><span class="wm-dim">${ago(now() - t.t)}</span> ${esc(t.text)}</div>`).join("") || `<div class="wm-dim">No radio lines in the feed.</div>`}</div>`;
    } else if (W.tab === "fronts") {
      h += tourBtn;
      h += `<div class="wm-h">Hostile fronts (computed from territory)</div>`;
      h += W.fronts.length ? W.fronts.slice(0, 20).map((f, i) => `<div class="wm-row"><div class="wm-main"><div class="wm-t"><span style="color:${color(f.a)}">${esc(f.a)}</span> ✕ <span style="color:${color(f.b)}">${esc(f.b)}</span></div><div class="wm-s">${(f.lenM / 1000).toFixed(1)} km · ${gridRef(...f.mid)} · ${f.battles.length ? f.battles.length + " battle" + (f.battles.length > 1 ? "s" : "") + " · " : ""}${f.gain ? "pushing: " + esc(f.gain) : f.pressure != null ? "steady" : "pressure needs 5–10 min of data"}</div></div><button class="wm-go" data-go="f:${i}">Go</button></div>`).join("")
        : `<div class="wm-dim">No hostile borders in the current territory.</div>`;
      h += `<div class="wm-h">Real A-Life front areas</div>` + (W.ralFronts || []).map((f) => `<div class="wm-row"><div class="wm-main"><div class="wm-t">${f.n}. ${esc(f.name)}</div><div class="wm-s"><span style="color:${color(f.A)}">${esc(f.A)}</span> vs <span style="color:${color(f.B)}">${esc(f.B)}</span> · ${f.status}</div></div><button class="wm-go" data-go="r:${f.n}">Go</button></div>`).join("");
    } else if (W.tab === "battles") {
      const oldest = Math.max(W.pins.length ? W.pins[0].t : now(), now() - 24 * 3600, W.snaps.length ? Math.min(W.snaps[0].t, W.pins.length ? W.pins[0].t : now()) : 0);
      const maxMin = Math.max(10, Math.round((now() - Math.min(oldest, now() - 600)) / 60));
      const cur = W.replayT ? Math.round((now() - W.replayT) / 60) : 0;
      h += `<div class="wm-h">Replay</div><div class="wm-replay"><span class="wm-dim">−${ago(maxMin * 60)}</span><input id="wm-rp" type="range" min="0" max="${maxMin}" step="5" value="${cur}" style="direction:rtl"><button class="wm-btn${W.replayT ? " on" : ""}" data-act="live">Live</button></div>`;
      h += `<div class="wm-dim">${W.replayT ? "Showing " + ago(now() - W.replayT) + " ago. " : ""}Battles replay from stored fight reports; camps from 5-minute snapshots kept on this device (${W.snaps.length}).</div>`;
      const list = W.battles.filter((b) => b.state !== "ended"), scars = W.battles.filter((b) => b.state === "ended");
      h += `<div class="wm-h">Battles (${list.length} live, ${scars.length} scars)</div>`;
      h += list.concat(scars.slice(0, 10)).map((b) => `<div class="wm-row"><div class="wm-main"><div class="wm-t">${esc(battleLabel(b))}</div><div class="wm-s"><span class="wm-pill" style="--c:${b.state === "active" ? "#ff5a3c" : b.state === "cooling" ? "#E0B43A" : "#8f8770"}">${b.state.toUpperCase()}</span>${b.lost} lost · ${b.pins} reports · ${b.grid}${b.camp ? " · " + esc(b.camp.name || "") : ""} · ${ago(T - b.last)} ago</div></div><button class="wm-go" data-go="b:${W.battles.indexOf(b)}">Go</button></div>`).join("") || `<div class="wm-dim">No battles in the last 24 h of stored reports.</div>`;
    } else {
      const L_ = [["territory", "Territory (influence)"], ["contested", "Contested hatching"], ["fronts", "Front lines + pressure barbs"], ["borders", "Allied / neutral borders (dotted)"], ["camps", "Camps"], ["mutants", "Mutant lairs (grey hatched)"], ["battles", "Battles"], ["scars", "Battle scars (history)"], ["forces", "Forces (big moving squads)"], ["grid", "Lettered 1 km grid"], ["ring", "Online radius ring"], ["ral", "Real A-Life front areas"], ["look", "War look: desaturated map, page layers hidden"]];
      h += L_.map(([k, t]) => `<label class="wm-tg"><span>${t}</span><input type="checkbox" data-layer="${k}"${W.layers[k] ? " checked" : ""}></label>`).join("");
      h += `<div class="wm-dim" style="margin-top:8px">Territory: 50 m grid, Gaussian influence per camp (σ 350 m camps, 500 m bases), weighted by camp type, garrison and confidence. Fronts: zero line between hostile pairs (RAL doctrine + live war deaths). All worked out in this browser from the logger's existing feeds.</div>`;
    }
    body.innerHTML = h;
  }
  function ticker() {
    const out = [];
    for (const m of (W.live && W.live.messages) || []) if (m.text) out.push({ t: m.t, text: m.text });
    const D = dataObj();
    if (out.length < 6) for (const c of ((D && D.conflicts) || []).slice(-40)) out.push({ t: c.t, text: c.text });
    return out.sort((a, b) => b.t - a.t).slice(0, 8);
  }
  function renderStatus() {
    const el = document.getElementById("wm-status"); if (!el || !W.on) return;
    const T = now(), alive = census(), sat = alive && alive >= POP_CAP * SAT_FRAC, D = dataObj();
    const sqAge = W.sq ? T - (W.sq.wall_epoch || W.sq.now || T) : null, dAge = D && D.generated ? T - D.generated : null;
    const p = [];
    if (W.replayT) p.push(`<span class="rp">REPLAY −${ago(T - W.replayT)}</span>`);
    p.push(sqFresh() ? `<span class="ok">● squads ${ago(sqAge)}</span>` : `<span class="bad">● squads ${W.status.sq && W.status.sq.ok ? "stale " + ago(sqAge) : "home only"}</span>`);
    p.push(`data ${dAge != null ? ago(dAge) : "–"}`);
    if (alive) p.push(sat ? `<span class="sat">SATURATED ${alive.toLocaleString()}/${POP_CAP.toLocaleString()}</span>` : `${alive.toLocaleString()}/${POP_CAP.toLocaleString()}`);
    const nb = W.battles.filter((b) => b.state === "active").length; p.push(`${nb} battle${nb === 1 ? "" : "s"}`);
    p.push(`${W.fronts.length} fronts`);
    if (!(D && D.player && D.player.u != null)) p.push(`<span class="wm-dim">no player pos</span>`);
    el.innerHTML = p.join(" · ");
    const bn = document.getElementById("war-btn-n"); if (bn) bn.textContent = nb ? nb + " ⚔" : W.fronts.length + "";
  }
  function setReplay(T) {
    W.replayT = T; if (T) tourStop("off");
    W.battles = buildBattles(T || undefined);
    W.replayStates = T ? campStatesAt(T) : null;
    W.terr = computeTerritory(W.replayStates || undefined);
    const fr = computeFronts(W.terr); W.fronts = fr.fronts; W.borders = fr.borders;
    renderAll(); renderStatus();
    const b = document.querySelector('.wm-replay .wm-btn'); if (b) b.classList.toggle("on", !!T);
  }

  /* ---------------- war tour, re-based on computed fronts + battle records ---------------- */
  // FightCam rules (Kai approved): ActiveS 90, score = recent deaths*3 + deaths + joined*0.5 + reports + (sides-1)*2 - age/30,
  // -3 one-sided; dwell 30 s (25-40), fly 3 s, orbit 70 s, entry cooldown 45 s. In-game guards have no map meaning.
  const FC = { ActiveS: 90, DwellS: 30, MinDwellS: 25, MaxDwellS: 40, FlyS: 3.0, OrbitPeriodS: 70, EntryCooldownS: 45, NotableScore: 4, SingleFightMaxS: 60 };
  const FRONT_FLY_S = 3, FRONT_PAN_MIN_S = 16, FRONT_PAN_MAX_S = 40;
  const TOUR = { on: false, mode: null, startedAt: 0, order: [], fi: -1, list: [], xi: 0, cur: null, since: 0, seen: new Set(),
    cooldownUntil: 0, timers: [], tick: null, phase: "", phaseT0: 0, phaseLen: 1, angle0: 0, manual: false };
  W.tourState = TOUR;
  const fcSides = (b) => b.sides.filter((s) => s.f && s.f !== "Unknown" && s.f !== "?").length;
  function fcScore(b, T) {
    let recent = 0; for (const [t, n] of b.deaths || []) if (T - t <= 60) recent += n;
    const k = fcSides(b); let s = recent * 3 + (b.lost || 0) + (b.men || 0) * 0.5 + (b.pins || 0) + (k - 1) * 2 - (T - b.last) / 30;
    if (k < 2) s -= 3; return s;
  }
  function fcRanked() {
    if (W.replayT) return [];
    const T = now(), out = [];
    for (const b of W.battles) {
      if (T - b.last > FC.ActiveS) continue;
      const k = fcSides(b); if (!(k >= 2 || (k === 1 && b.lost >= 1))) continue;
      b.fc = fcScore(b, T); if (b.fc >= FC.NotableScore) out.push(b);
    }
    return out.sort((a, b) => b.fc - a.fc || (b.men || 0) - (a.men || 0) || (a.id < b.id ? -1 : 1));
  }
  const sameFight = (a, b) => a && b && (a.id === b.id || dpx([a.u, a.v], [b.u, b.v]) <= m2px(B_R_M));
  function frontOrder() {   // hottest first: active battles, then a side gaining, then length
    const heat = (f) => f.battles.filter((b) => b.state === "active").length * 100 + f.battles.length * 20 + (f.gain ? 10 : 0) + Math.min(9, f.lenM / 1000);
    return W.fronts.filter((f) => f.lenM >= 400).slice().sort((a, b) => heat(b) - heat(a)).slice(0, 12);
  }
  function clearTimers() { TOUR.timers.forEach(clearTimeout); TOUR.timers = []; const m = M(); if (m) m.stop(); }
  function later(fn, s) { TOUR.timers.push(setTimeout(() => { if (TOUR.on) fn(); }, s * 1000)); }
  function viewCenter(u, v, z, ox, oy) {   // keep the target in the clear band between the page's top chips and the card
    const m = M(), card = document.getElementById("wm-card"), H = m.getSize().y, top = window.innerWidth < 700 ? 230 : 70;
    const kr = card && card.style.display !== "none" ? card.getBoundingClientRect() : null;
    const cardTop = kr && kr.height > 40 ? kr.top - m.getContainer().getBoundingClientRect().top : (window.innerWidth < 900 ? H - 330 : H);
    const dy = H / 2 - (top + Math.max(top + 60, cardTop)) / 2;
    return m.unproject(m.project(LLf(u, v), z).add([ox || 0, dy + (oy || 0)]), z);
  }
  const baseZ = () => ((typeof S !== "undefined" && S.fitZoom) || M().getMinZoom());
  function phase(n, len) { TOUR.phase = n; TOUR.phaseT0 = now(); TOUR.phaseLen = len; }
  function samplePath(pts, n) {   // n evenly spaced points along a polyline
    const L_ = lenCells(pts), out = []; if (pts.length < 2 || !L_) return [pts[0]];
    for (let k = 0; k < n; k++) {
      let want = L_ * k / (n - 1), acc = 0;
      for (let i = 1; i < pts.length; i++) { const d = dpx(pts[i], pts[i - 1]); if (acc + d >= want || i === pts.length - 1) { const t = d ? clamp((want - acc) / d, 0, 1) : 0; out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]); break; } acc += d; }
    }
    return out;
  }
  function goFront(i) {
    clearTimers();
    TOUR.order = frontOrder(); if (!TOUR.order.length) { TOUR.mode = null; return renderCard(); }
    TOUR.fi = ((i % TOUR.order.length) + TOUR.order.length) % TOUR.order.length;
    const f = TOUR.order[TOUR.fi], m = M();
    TOUR.mode = "front"; TOUR.cur = f; TOUR.since = now();
    const z = Math.max(baseZ() + 2, Math.min(baseZ() + 3.25, m.getMaxZoom())); TOUR.z = z;
    const panS = clamp(f.lenM / 1000 * 8, FRONT_PAN_MIN_S, FRONT_PAN_MAX_S), legs = Math.max(2, Math.round(panS / 4)), path = samplePath(f.pts, legs + 1);
    phase("fly", FRONT_FLY_S);
    m.flyTo(viewCenter(path[0][0], path[0][1], z), z, { duration: FRONT_FLY_S });
    later(() => {   // slow pan along the line itself, in short linear legs
      phase("pan", panS);
      for (let k = 1; k < path.length; k++) later(() => m.panTo(viewCenter(path[k][0], path[k][1], z), { animate: true, duration: panS / legs, easeLinearity: 1 }), (k - 1) * panS / legs + 0.02);
      later(() => goFront(TOUR.fi + 1), panS + 0.5);
    }, FRONT_FLY_S + 0.1);
    renderCard();
  }
  function goFight(i, manual) {
    clearTimers();
    const n = TOUR.list.length; if (!n) return backToFronts();
    TOUR.xi = ((i % n) + n) % n;
    const b = TOUR.list[TOUR.xi], m = M();
    TOUR.mode = "fight"; TOUR.cur = b; TOUR.since = now(); TOUR.manual = !!manual; TOUR.seen.add(b.id);
    TOUR.angle0 = ((parseInt(String(b.id).replace(/\D/g, "").slice(0, 9), 10) || 1) * 2.399963) % (2 * Math.PI);
    const z = Math.min(m.getMaxZoom(), baseZ() + 3.5); TOUR.z = z;
    phase("fly", FC.FlyS); m.flyTo(viewCenter(b.u, b.v, z), z, { duration: FC.FlyS });
    later(orbit, FC.FlyS + 0.1); renderCard();
  }
  function orbit() {
    const b = TOUR.cur, m = M(); if (!b || TOUR.mode !== "fight") return;
    if (TOUR.phase !== "orbit") phase("orbit", TOUR.manual ? FC.MaxDwellS : FC.DwellS);
    const a = TOUR.angle0 + (now() - TOUR.since) * (2 * Math.PI / FC.OrbitPeriodS), r = 34;
    m.panTo(viewCenter(b.u, b.v, TOUR.z, Math.cos(a) * r, Math.sin(a) * r * 0.5), { animate: true, duration: 2, easeLinearity: 1 });
    later(orbit, 2);
  }
  function backToFronts() { TOUR.cooldownUntil = now() + FC.EntryCooldownS; TOUR.seen = new Set(); goFront(TOUR.fi < 0 ? 0 : TOUR.fi + (TOUR.mode === "front" ? 0 : 1)); }
  function tourOnData() {
    if (!TOUR.on) return;
    const T = now(), ranked = fcRanked();
    if (TOUR.mode !== "fight") {
      if (ranked.length && T >= TOUR.cooldownUntil) { TOUR.list = ranked; TOUR.seen = new Set(); return goFight(0); }
      if (!TOUR.mode) goFront(0);
      return renderCard();
    }
    const keep = ranked.find((b) => sameFight(b, TOUR.cur)); TOUR.list = ranked;
    if (keep) { TOUR.xi = ranked.indexOf(keep); TOUR.cur = keep; }
    const nx = () => ranked.findIndex((b) => !TOUR.seen.has(b.id));
    if (!keep) { const j = nx(); return j >= 0 ? goFight(j) : backToFronts(); }
    if (T - TOUR.since >= (TOUR.manual ? FC.MaxDwellS : FC.DwellS)) {
      const j = nx(); if (j >= 0) return goFight(j);
      if (ranked.length === 1 && T - TOUR.since < FC.SingleFightMaxS) return renderCard();
      return backToFronts();
    }
    renderCard();
  }
  function tourStart() {
    if (W.replayT) setReplay(null);
    TOUR.on = true; TOUR.startedAt = now(); TOUR.cooldownUntil = 0; TOUR.seen = new Set();
    document.getElementById("wm-sheet").classList.remove("open");
    document.getElementById("wm-card").style.display = "block";
    const ranked = fcRanked();
    if (ranked.length) { TOUR.list = ranked; goFight(0); } else goFront(0);
    clearInterval(TOUR.tick); TOUR.tick = setInterval(tourOnData, 1000);
  }
  function tourStop() {
    TOUR.on = false; clearTimers(); clearInterval(TOUR.tick); TOUR.mode = null;
    const c = document.getElementById("wm-card"); if (c) c.style.display = "none";
    renderSheet();
  }
  function tourStepKey(dir) {
    const ranked = fcRanked();
    if (!TOUR.on) { tourStart(); if (!ranked.length) return; }
    if (ranked.length) { TOUR.list = ranked; return goFight(TOUR.mode === "fight" ? TOUR.xi + dir : (dir > 0 ? 0 : ranked.length - 1), true); }
    goFront(TOUR.mode === "front" ? TOUR.fi + dir : 0);
  }
  W.tour = { start: tourStart, stop: tourStop, step: tourStepKey, ranked: fcRanked, score: fcScore };
  W.debug = { drawLines, renderAll, recompute: (f) => recompute(f) };

  function frontFacts(f) {   // what the card shows for a computed front
    const near = (u, v, mM) => f.pts.some((p) => dpx(p, [u, v]) <= m2px(mM));
    const T = now(), head = { [f.a]: 0, [f.b]: 0 }, camps = { [f.a]: 0, [f.b]: 0 }, regions = new Map();
    for (const r of W.rows) if (head[r.fac] != null && near(r.u, r.v, 1000)) head[r.fac] += r.n;
    for (const c of W.camps) if (c.kind !== "mutant" && camps[c.st.owner] != null && holds(c.st) && near(c.u, c.v, 1500)) { camps[c.st.owner]++; if (c.region) regions.set(c.region, (regions.get(c.region) || 0) + 1); }
    let cont = 0; const t = W.terr;
    if (t) { const ia = t.facs.indexOf(f.a), ib = t.facs.indexOf(f.b); for (let i = 0; i < t.own.length; i++) if (t.contested[i] && ((t.own[i] === ia && t.second[i] === ib) || (t.own[i] === ib && t.second[i] === ia))) cont++; }
    const region = [...regions.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0])[0] || "";
    return { head, camps, cont: cont * CELL_M * CELL_M / 1e6, region, live: sqFresh() };
  }
  function renderCard() {
    const c = document.getElementById("wm-card"); if (!c || !TOUR.on) return;
    const T = now(), prog = clamp((T - TOUR.phaseT0) / (TOUR.phaseLen || 1), 0, 1);
    const nav = `<div class="wc-nav"><button data-k="-1" aria-label="Previous">◀</button><button data-k="1" aria-label="Next">▶</button><button data-k="x" aria-label="Stop">✕</button></div>`;
    let h = "";
    if (TOUR.mode === "fight" && TOUR.cur) {
      const b = TOUR.cur;
      h = `<div class="wc-top"><span class="wm-pill" style="--c:#ff5a3c">BATTLE ${TOUR.xi + 1}/${TOUR.list.length}</span><span class="wc-t">${esc(battleLabel(b))}</span>${nav}</div>` +
        `<div class="wc-s">${b.sides.slice(0, 4).map((s) => `<span style="color:${color(s.f)}">${esc(s.f)}${s.n ? " " + s.n : ""}${s.lost ? " −" + s.lost : ""}</span>`).join(" · ")}</div>` +
        `<div class="wc-s">${b.men ? b.men + " involved · " : ""}${b.lost} down · ${b.pins} reports · started ${ago(T - b.first)} ago · ${b.grid}${b.camp ? " · " + esc(b.camp.name || "camp") + (b.camp.st && b.camp.st.underAttack ? " UNDER ATTACK" : "") : ""}</div>` +
        `<div class="wc-s wm-dim">${esc(b.src.join(", "))} · FightCam score ${b.fc != null ? b.fc.toFixed(1) : "?"}${TOUR.manual ? " · stepped" : ""}</div>`;
    } else if (TOUR.mode === "front" && TOUR.cur) {
      const f = TOUR.cur, x = frontFacts(f), ha = x.head[f.a], hb = x.head[f.b], tot = ha + hb, pa = tot ? Math.round(100 * ha / tot) : 50;
      const st = f.battles.some((b) => b.state === "active") ? ["BATTLE", "#ff5a3c"] : f.gain ? ["PUSH", "#E0B43A"] : ["HOLDING", "#9c8a55"];
      h = `<div class="wc-top"><span class="wm-pill" style="--c:${st[1]}">${st[0]}</span><span class="wc-t"><span style="color:${color(f.a)}">${esc(f.a)}</span> ✕ <span style="color:${color(f.b)}">${esc(f.b)}</span></span>${nav}</div>` +
        `<div class="wc-sides"><span style="color:${color(f.a)}">${x.live ? ha + " men" : "–"} · ${x.camps[f.a]} camps</span><span style="color:${color(f.b)}">${x.camps[f.b]} camps · ${x.live ? hb + " men" : "–"}</span></div>` +
        `<div class="wc-bar"><i style="width:${pa}%;background:${color(f.a)}"></i><i style="width:${100 - pa}%;background:${color(f.b)}"></i></div>` +
        `<div class="wc-s">${(f.lenM / 1000).toFixed(1)} km front · ${x.cont.toFixed(2)} km² contested · ${f.gain ? "<b>" + esc(f.gain) + "</b> gaining (" + ago(f.since) + ")" : f.pressure != null ? "no movement" : "pressure after 5 min"}${x.region ? " · " + esc(x.region) : ""} · ${gridRef(...f.mid)}</div>` +
        `<div class="wc-s">${f.battles.length ? f.battles.slice(0, 2).map((b) => `⚔ ${esc(battleLabel(b))} · ${b.lost} lost · ${ago(T - b.last)} ago`).join("<br>") : `<span class="wm-dim">No battles within 600 m right now</span>`}</div>` +
        `<div class="wc-s wm-dim">Front ${TOUR.fi + 1}/${TOUR.order.length}${x.live ? "" : " · men near the front need the home feed"}${T < TOUR.cooldownUntil ? " · battle cut-ins resume in " + Math.ceil(TOUR.cooldownUntil - T) + "s" : ""}</div>`;
    } else h = `<div class="wc-top"><span class="wc-t">No hostile fronts or battles to show</span>${nav}</div>`;
    c.innerHTML = h + `<div class="wc-prog"><i style="width:${Math.round(prog * 100)}%"></i></div>`;
  }

  /* ---------------- go to ---------------- */
  function goTo(k, i) {
    const m = M(), z0 = baseZ(); tourStop("off");
    if (window.innerWidth < 900) document.getElementById("wm-sheet").classList.remove("open");
    if (k === "b") { const b = W.battles[+i]; if (b) { m.flyTo(LLf(b.u, b.v), Math.min(m.getMaxZoom(), z0 + 3.5), { duration: 1.2 }); setTimeout(() => b._mk && b._mk.openPopup(), 1300); } }
    else if (k === "f") { const f = W.fronts[+i]; if (f) m.flyToBounds(L.latLngBounds(f.pts.map((p) => LLf(...p))), { padding: [40, 40], maxZoom: z0 + 3.5, duration: 1.2 }); }
    else if (k === "r") { const f = (W.ralFronts || []).find((x) => x.n === +i); if (f) { if (!W.layers.ral) { W.layers.ral = true; drawRAL(); } m.flyTo(LLf(...f.center), z0 + 2.5, { duration: 1.2 }); } }
    else if (k === "p") { const [u, v] = i.split(",").map(Number); m.flyTo(LLf(u, v), Math.min(m.getMaxZoom(), z0 + 3.5), { duration: 1.2 }); }
  }

  /* ---------------- compute loop ---------------- */
  function recompute(force) {
    updateHostility(); ingestPins();
    const T = now();
    if (!W.replayT) W.battles = buildBattles();
    updateCamps();
    if (!W.on) { saveCamps(); return; }
    if (!W.replayT && (force || T - W.lastTerr >= TERR_MS / 1000 || !W.terr)) {
      W.terr = computeTerritory(); const fr = computeFronts(W.terr); W.fronts = fr.fronts; W.borders = fr.borders; W.lastTerr = T;
    } else if (!W.replayT) for (const f of W.fronts) f.battles = W.battles.filter((b) => b.state !== "ended" && f.pts.some((p) => dpx(p, [b.u, b.v]) < m2px(600)));
    if (force) { drawGrid(); drawRAL(); }
    if (!W.replayT) renderAll();
    saveCamps(); renderStatus();
    const ae = document.activeElement; if (!(ae && ae.closest && ae.closest("#wm-sheet") && ae.tagName === "INPUT")) renderSheet();
    tourOnData();
  }
  function bump(k) { W.fails[k] = (W.fails[k] || 0) + 1; W.fails[k + "At"] = Date.now(); }
  function skip(k) { return (W.fails[k] || 0) >= 3 && Date.now() - (W.fails[k + "At"] || 0) < 60000; }
  async function poll() {
    try {
      const bbp = window.BBP && BBP.d && (Date.now() - (BBP.fetchedAt || 0) < 15000) ? BBP.d : null;
      if (!bbp && skip("sq")) throw 0;
      const d = bbp || await getJSON("squads_live.json");
      W.status.sq = { ok: true }; W.fails.sq = 0;
      if (!W.sq || d.rev !== W.sq.rev) { W.sq = d; tickRows(); }
    } catch (e) { W.status.sq = { ok: false }; if (e !== 0) bump("sq"); W.rows = []; }
    try { if (skip("live")) throw 0; W.live = await getJSON("live.json"); W.status.live = { ok: true }; W.fails.live = 0; }
    catch (e) { W.status.live = { ok: false }; if (e !== 0) bump("live"); }
    if (typeof S === "undefined" || !S.data) { try { W.data = await getJSON("data.json"); } catch (e) { /* page will retry */ } }
    try { recompute(false); } catch (e) { console.error("war map", e); }
    setTimeout(poll, document.hidden ? 20000 : POLL_MS);
  }
  async function init() {
    const m = M(); if (!m || typeof L === "undefined") return setTimeout(init, 500);
    css(); panes();
    for (const k of ["terr", "lines", "camps", "scars", "battles", "forces", "grid", "ring", "ral"]) G[k] = L.layerGroup();
    try { initCamps(await getJSON("camps_static.json")); } catch (e) { console.warn("war map: no camps_static.json", e); }
    try { W.ralFronts = (await getJSON("ral_fronts.json")).fronts || []; } catch (e) { W.ralFronts = []; }
    ui();
    if (store.get("on", false)) setMode(true);
    poll();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
