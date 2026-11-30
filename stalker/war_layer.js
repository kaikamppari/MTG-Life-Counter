/* Zone Heat WAR MAP v5 (threat core; v4 = commit d6781ad). Redesign after Gray's Claude + Grok advice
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
  const R_OCC_M = 75, R_CAMP_M = 200, HOLD_S = 60, HOLD_THREAT_S = 45, VACANT_S = 1200, CONF_TAU_S = 1800;
  const B_R_M = 150, B_GAP_S = 180, B_ACTIVE_S = 120, B_COOL_S = 600, SCAR_KEEP_S = 86400;
  const F_MIN_N = 8, F_MIN_SPEED = 1.0, F_TELEPORT = 10, F_TRAIL_S = 300, F_CONE = 30, F_AXIS_M = 2000;
  const POP_CAP = 5500, SAT_FRAC = 0.95, ONLINE_R_M = 250;
  const EN = { Neutrals: "Loners", Neutral: "Loners", Stalker: "Loners", Stalkers: "Loners", Varta: "Ward", Militaries: "Military",
    Army: "Military", Iskra: "Spark", Corpus: "Corps", Noontide: "Noon", Mercs: "Mercenaries", Merc: "Mercenaries", Bandit: "Bandits",
    SultanBandits: "Bandits", Ecologists: "Scientists", Scientist: "Scientists", IkarVarta: "Ward", Diggers: "Loners",
    NeutralMSOP: "Loners", ShevchenkoStalkers: "Loners", Mutant: "Mutants", Mutants: "Mutants" };
  // advised palette (Claude), no blue / teal / cyan. Ward is khaki. Duty and Freedom differ in lightness and are always labelled.
  const PAL = { Duty: "#C8352E", Freedom: "#7FB02E", Loners: "#E0B43A", Bandits: "#A0683A", Military: "#6E7B3A", Ward: "#9C8A55",
    Mercenaries: "#D04A7A", Monolith: "#E8E2D0", Spark: "#F07A1A", Noon: "#8A4FA8", Corps: "#C89B6D", Scientists: "#D9A6A0",
    Mutants: "#6B6B6B", Unknown: "#8A8A80" };
  // Real A-Life FactionDoctrine AttackLairRestrictions pairs (RAL_Core 2.2.2.72), plus live evidence from data.json wars
  const DOCTRINE = [["Bandits", "Loners"], ["Duty", "Freedom"], ["Ward", "Bandits"], ["Spark", "Bandits"], ["Mercenaries", "Bandits"],
    ["Noon", "Monolith"], ["Bandits", "Duty"], ["Bandits", "Freedom"], ["Monolith", "Duty"], ["Monolith", "Freedom"],
    ["Ward", "Mercenaries"], ["Military", "Bandits"]];
  const LS = "zhWar3:";

  /* ---------------- helpers ---------------- */
  const M = () => (typeof map !== "undefined" ? map : window.map);
  const LLf = (u, v) => (typeof ll === "function" ? ll(u, v) : L.latLng(-v, u));
  const MUT = new Set(["Blinddog", "MoldyBlinddog", "Boar", "Flesh", "Snork", "Bloodsucker", "Pseudodog", "Controller", "Pseudogiant", "Burer",
    "Chimera", "Poltergeist", "Tushkan", "Rat", "Zombie", "Bayun", "Deer"]);
  Object.assign(EN, { "Stalkers (unknown faction)": "Unknown" });
  const name = (f) => { if (!f) return "Unknown"; f = String(f).replace(/\?+$/, "").trim(); return EN[f] || (MUT.has(f) ? "Mutants" : f); };
  // GitHub Pages copy never has the home-only feeds (squads_live.json, live.json, zonepulse.json are not published)
  const GH_PAGES = /\.github\.io$/i.test(location.hostname) || /[?&]gh=1\b/.test(location.search);
  // capture radius scales with camp size (a size-20 base spreads past 100 m)
  const rOcc = (c) => clamp(40 + 5 * (c.size || c.garrison || 8), 60, 180);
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
    sq: null, live: null, data: null, rows: [], status: {}, fails: {}, hostile: new Set(), captures: store.get("captures", []), found: store.get("found", []),
    pins: store.get("pins", []), pinKeys: new Set(), snaps: store.get("snaps", []), terr: null, lines: [], borders: [],
    dHist: [], replayT: null, layers: Object.assign({ territory: true, contested: true, fronts: true, borders: true, camps: true,
      mutants: true, battles: true, scars: true, forces: true, grid: false, ring: true, look: true, ral: false, threat: true, thlinks: true, thzones: true, units: true, unitlabels: true, fog: true, bases: true, assaults: true, poi: true }, store.get("layers", {})),
    lastTerr: 0, prevRows: new Map(), lossesQ: []
  };
  W.pins.forEach((p) => W.pinKeys.add(p.k));
  const isHostile = (a, b) => a !== b && a !== "Mutants" && b !== "Mutants" && W.hostile.has(keyPair(a, b));

  /* ---------------- live data -> rows ---------------- */
  // Black Box acts carry the real fight evidence: "capture march (Expansion) against a Ward camp" (raiding) and
  // "resting after losing 2 of 14". There is no "fighting" act. Key on the text, never on the acts[] index.
  const RAID_RE = /capture march \(([^)]+)\) against an? (.+?) camp/i, LOSS_RE = /after losing (\d+) of (\d+)/i, TREK_RE = /trek\s*,\s*(\d+) m left/i;
  const SETTLED = { camped: 1, resting: 1, hunting: 1, sheltering: 1, "": 1 };
  function bbRows() {
    const d = W.sq; if (!d || !Array.isArray(d.squads)) return [];
    const ci = (k) => d.cols.indexOf(k), I = { id: ci("id"), u: ci("u"), v: ci("v"), fac: ci("fac"), n: ci("n"), reg: ci("region"), act: ci("act"), mv: ci("moving"), roles: ci("roles"), named: ci("named") };
    return d.squads.map((r) => {
      const fa = (d.facs || [])[r[I.fac]] || {}, ac = (d.acts || [])[r[I.act]] || null, dd = (ac && ac.d) || "";
      const rm = RAID_RE.exec(dd), lm = LOSS_RE.exec(dd), tm = TREK_RE.exec(dd), act = ac ? ac.a : "", moving = !!r[I.mv];
      return { id: String(r[I.id]), u: r[I.u], v: r[I.v], n: r[I.n] || 0, fac: fa.m ? "Mutants" : name(fa.f), mut: !!fa.m, kind: fa.kind || "",
        region: (d.regions || {})[String(r[I.reg])] || "", act, actD: dd, moving, roles: I.roles >= 0 ? r[I.roles] || "" : "",
        named: I.named >= 0 && r[I.named] != null && r[I.named] >= 0 ? (d.named || [])[r[I.named]] || null : null, src: ac ? ac.s : "",
        raid: rm ? { mode: rm[1], target: name(rm[2]) } : null, loss: lm ? { lost: +lm[1], of: +lm[2] } : null, trekM: tm ? +tm[1] : null,
        settled: !moving && !!SETTLED[act] && !tm };
    });
  }
  const sqFresh = () => W.sq && W.status.sq && W.status.sq.ok && (now() - (W.sq.wall_epoch || W.sq.now || 0)) < 180;
  // the "now" battle ages are measured against: wall clock when the squad feed is live, else the newest data we have
  function feedMode() { return sqFresh() ? "live" : (W.status.live && W.status.live.ok && W.live && W.live.game_active) ? "partial" : "snapshot"; }
  function feedNow() { return feedMode() === "live" ? now() : Math.min(now(), dataTime()); }
  // logger wall-time strings (last_fight, first_seen) are PC-local; derive the offset from a feed instead of hard-coding it
  function wallOffset() {
    const q = W.sq, c = (dataObj() || {}).census;
    if (q && q.wall_time && q.wall_epoch) return Date.parse(q.wall_time.replace(" ", "T") + "Z") / 1000 - q.wall_epoch;
    if (c && c.wall_time && c.updated_utc) return (Date.parse(c.wall_time.replace(" ", "T") + "Z") - Date.parse(c.updated_utc)) / 1000;
    return -9 * 3600;
  }
  const wallEpoch = (x) => (x ? Date.parse(String(x).replace(" ", "T") + "Z") / 1000 - wallOffset() : null);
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
    // 2) Zone Wanderers live fights (home): credit loss DELTAS, keep active fights warm, carry per-side numbers
    W._fl = W._fl || new Map();
    const LV = W.live || {}, rl = (LV.messages_info || {}).reloads || 0;
    for (const f of LV.fights || []) {
      if (f.u == null) continue;
      const lost = f.lost || 0, dl = Math.max(0, lost - (W._fl.has(f.id) ? W._fl.get(f.id) : 0)); W._fl.set(f.id, lost);
      const t = f.active ? Math.max(f.last || 0, (LV.now || T) - 5) : (f.last || f.start);
      addPin({ k: "z:" + f.id + ":" + lost + ":" + Math.floor(t / 60), t, u: f.u, v: f.v, f: (f.sides || []).map((x) => name(x.faction)),
        lost: dl, sides: f.sides, near: f.near && f.near.name, src: f.source === "radio" ? "Radio" : "Zone Wanderers", n: f.fielded || 0 });
    }
    // radio deaths / distress with a position and no fight id (fights[] covers the rest); ids restart per save, so key on reloads
    const MSG_PIN = { todnetz: 1, notruf: 0, gefecht: 0 };
    for (const m of LV.messages || []) if (m.u != null && m.kind in MSG_PIN && !m.fight_id)
      addPin({ k: "m:" + rl + ":" + m.id, t: m.t, u: m.u, v: m.v, f: (m.factions || []).map(name), lost: MSG_PIN[m.kind], src: "Radio " + m.kind });
    // 3) Black Box: member drops and ZonePulse loss acts seen while the page runs (tickRows), 4) data.json squad tracker
    for (const x of W.lossesQ) addPin(x);
    W.lossesQ = [];
    dataSquadPins(D);
    W.pins = W.pins.filter((p) => T - p.t < SCAR_KEEP_S).slice(-4000);
    if (W.pins.length < W.pinKeys.size - 500) { W.pinKeys = new Set(W.pins.map((p) => p.k)); }
  }
  // data.json squads[] (published on GitHub too): fights and loss deltas per tracked squad, timed by last_fight
  function dataSquadPins(D) {
    if (!D || !D.squads || D.generated === W._dsGen) return; W._dsGen = D.generated;
    const prev = W._ds, cur = new Map();
    for (const s of D.squads) {
      if (s.u == null || s.alive === false || s.mutant) continue;
      const fac = name(s.faction), lf = wallEpoch(s.last_fight); cur.set(s.id, s);
      if ((s.status === "fighting" || s.activity === "battle") && lf && (D.generated || now()) - lf < 3600)
        addPin({ k: "ds:" + s.id + ":" + s.battles, t: lf, u: s.u, v: s.v, f: [fac], lost: 0, src: "Squad tracker", n: s.n });
      const p = prev && prev.get(s.id);
      if (p && s.lost > p.lost) addPin({ k: "dl:" + s.id + ":" + s.lost, t: lf || D.generated, u: s.u, v: s.v, f: [fac], lost: s.lost - p.lost, src: "Squad tracker losses" });
    }
    W._ds = cur;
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
    // ZonePulse acts: a NEW "resting after losing N of M" or capture march seen while the page runs is evidence now;
    // the backlog present at page-open is shown as a snapshot (SITREP), not turned into a fake burst of battles
    const firstTick = !W._actSeen; W._actSeen = W._actSeen || new Set();
    for (const r of rows) {
      if (r.mut || !r.actD) continue;
      const k = r.id + "|" + r.actD; if (W._actSeen.has(k)) continue; W._actSeen.add(k);
      if (firstTick) continue;
      if (r.loss) W.lossesQ.push({ k: "zp:" + k, t, u: r.u, v: r.v, f: [r.fac], lost: r.loss.lost, src: "ZonePulse losses", n: r.loss.of });
    }
    if (W._actSeen.size > 20000) W._actSeen = new Set([...W._actSeen].slice(-5000));
    W.rowsAny = rows.length ? rows : bbRows(); W.sqT = (W.sq && (W.sq.wall_epoch || W.sq.now)) || 0;   // last snapshot, even when the game is closed
    trackForces(rows, t);
  }

  /* ---------------- battles: 150 m / 3 min clusters with a lifecycle ---------------- */
  function buildBattles(upto) {
    const T = upto || feedNow(), pins = W.pins.filter((p) => p.t <= T).sort((a, b) => a.t - b.t), R = m2px(B_R_M), out = [];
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
      for (const x of p.sides || []) { const f = name(x.faction), e = b.fs.get(f) || { f, lost: 0, n: 0 }; e.lost = Math.max(e.lost, x.lost || 0); e.n = Math.max(e.n, x.fielded || 0); b.fs.set(f, e); }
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

  /* ---------------- stored history: census + war deaths per 10-min logger snapshot ---------------- */
  // war_history.json is built from the git history of data.json (the logger's own commits); the page appends each new
  // data.json census it sees, so sparklines and the census pressure trend show something the moment the map opens.
  W.hist = { snaps: [] };
  function histAdd(s) { const a = W.hist.snaps; if (!s || !s.t || (a.length && a[a.length - 1].t >= s.t)) return; a.push(s); }
  function censusSnap(D) {
    const c = D && D.census; if (!c || !c.regions) return null;
    const fac = {}, reg = {}, wars = {};
    for (const r of c.regions) { const rr = {}; for (const f of r.factions || []) { const n = name(f.name); rr[n] = (rr[n] || 0) + f.count; fac[n] = (fac[n] || 0) + f.count; } reg[r.region] = rr; }
    for (const w of D.wars || []) { const p = String(w.pair || "").split(/\s+vs\s+/i).map(name); if (p.length === 2) wars[p.slice().sort().join("|")] = w.dead || 0; }
    return { t: (c.updated_ms || 0) / 1000 || D.generated, alive: c.totals && c.totals.alive, fac, reg, wars };
  }
  function mergeCensusHist() {
    const s = censusSnap(dataObj()); if (!s) return;
    const last = W.hist.snaps[W.hist.snaps.length - 1];
    if (!last || s.t > last.t + 60) { histAdd(s); const keep = store.get("chist", []); keep.push(s); store.set("chist", keep.filter((x) => s.t - x.t < 48 * 3600).slice(-300)); }
  }
  async function loadHist() {
    try { const h = await getJSON("war_history.json"); for (const s of h.snaps || []) histAdd(s); } catch (e) { /* optional */ }
    const mine = store.get("chist", []).filter((s) => !W.hist.snaps.length || s.t > W.hist.snaps[W.hist.snaps.length - 1].t);
    for (const s of mine) histAdd(s);
  }
  const histLast = () => W.hist.snaps[W.hist.snaps.length - 1] || null;
  function histAt(t) { let best = null; for (const s of W.hist.snaps) { if (s.t <= t) best = s; else break; } return best; }
  // newest time any feed has: squads snapshot, census, newest fight report
  function dataTime() {
    const D = dataObj(), c = D && D.census; let t = W.sqT || 0;
    if (c && c.updated_ms) t = Math.max(t, c.updated_ms / 1000);
    for (const x of ((D && D.conflicts) || []).slice(-50)) t = Math.max(t, x.t || 0);
    return t || now();
  }
  const etTime = (t) => { try { return new Date(t * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " ET"; } catch (e) { return new Date(t * 1000).toLocaleTimeString(); } };
  function regName(loc) {
    const m = /Region\s+(\d+)/i.exec(loc || ""), D = dataObj(), rs = (D && D.census && D.census.regions) || [];
    if (!m) return loc || ""; const r = rs.find((x) => String(x.region_id) === m[1]); return r ? r.region : loc;
  }
  // recent fights from data.json: exact fights + region-level chronicle incidents, last `hrs` of DATA time (not wall time)
  function recentFights(hrs, u, v, rM) {
    const D = dataObj(), T = dataTime(), out = new Map();
    for (const c of (D && D.conflicts) || []) {
      if (T - c.t > hrs * 3600 || c.u == null) continue;
      if (u != null && dpx([c.u, c.v], [u, v]) > m2px(rM)) continue;
      const fs = (c.factions || []).map(name), approx = c.kind === "chronicle";
      const k = approx ? (c.location || "") + "|" + fs.slice().sort().join("|") : "f" + c.t + c.u;
      const e = out.get(k) || { fs, approx, dead: 0, n: 0, t: 0, u: c.u, v: c.v, where: regName(c.location), text: c.text };
      e.dead += c.dead || 0; e.n++; e.t = Math.max(e.t, c.t); out.set(k, e);
    }
    return [...out.values()].sort((a, b) => b.dead - a.dead || b.t - a.t);
  }

  /* ---------------- camps: state machine with hysteresis ---------------- */
  const FACS = Object.keys(PAL), STATES = ["HELD", "CONTESTED", "VACANT", "STALE", "OFF", "CONFIG"];
  function initCamps(js) {
    const saved = store.get("campState", {});
    W.camps = (js.camps || []).filter((c) => c.u != null); W.campsMeta = { expansion_radius_m: js.expansion_radius_m || 5000 };
    for (const c of W.camps) {
      c.owner0 = name(c.owner);
      const s = saved[c.id];
      c.st = s && s.owner ? Object.assign({}, s) : { owner: c.owner0, state: c.start_on ? "CONFIG" : "OFF", since: 0, lastObs: 0, conf: c.start_on ? 0.35 : 0 };
      if (c.kind === "mutant") c.st.owner = "Mutants"; else c.st.owner = name(c.st.owner);   // migrates saved "Noontide" owners to Noon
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
    if (type === "found") { W.found = (W.found || []).filter((x) => x.id !== c.id); W.found.unshift(e); W.found = W.found.slice(0, 200); return; }   // first-look differences: own list, never pushes out real captures
    W.captures.unshift(e); W.captures = W.captures.slice(0, 80); store.set("captures", W.captures);
  }
  // THREATENED: a squad on a capture march against faction X marks the nearest camp X holds (within the expansion radius)
  function markThreats(rows, T, live) {
    for (const c of W.camps) if (c.st && c.st.threat && (live ? T - c.st.threat.t > 300 : c.st.threat.snap !== W._seedRev)) c.st.threat = null;
    const R = Math.min(2500, (W.campsMeta && W.campsMeta.expansion_radius_m) || 2500), raids = [];
    for (const r of rows || []) {
      if (!r.raid || r.mut) continue;
      const c = nearestCamp(r.u, r.v, R, (x) => x.kind !== "mutant" && x.st && holds(x.st) && x.st.owner === r.raid.target);
      if (!c) continue;
      const th = c.st.threat && c.st.threat.by === r.fac && c.st.threat.t === T ? c.st.threat : { by: r.fac, n: 0, t: T, ids: [], snap: live ? null : W._seedRev };
      if (!th.ids.includes(r.id)) { th.ids.push(r.id); th.n += r.n; } c.st.threat = th; r.raidCamp = c;
      raids.push({ id: r.id, fac: r.fac, n: r.n, u: r.u, v: r.v, region: r.region, pts: [], speed: 0, raid: r.raid, hdg: Math.atan2(c.v - r.v, c.u - r.u), target: c });
    }
    W.raids = raids;
    if (live) W.forceList = (W.forceList || []).filter((f) => !f.raid).concat(raids);
  }
  // who counts toward holding/capturing a camp: settled squads (camped / resting / not travelling), plus raiders whose
  // march targets the current owner (they are the capturers). Passers-by and treks don't count.
  const counts = (r, owner) => !r.mut && (r.settled || (r.raid && r.raid.target === owner));
  function updateCamps() {
    const T = now(), live = sqFresh(), idx = live ? spatial(W.rows, m2px(90)) : null;
    if (live) markThreats(W.rows, T, true);
    const active = W.battles.filter((b) => b.state === "active");
    for (const c of W.camps) {
      const st = c.st, R = m2px(rOcc(c));
      // under attack: an active battle within R_camp
      const bt = active.find((b) => dpx([b.u, b.v], [c.u, c.v]) <= m2px(R_CAMP_M));
      st.underAttack = !!bt; st.battle = bt ? bt.id : null;
      if (c.kind === "mutant") {
        if (live) { const occ = idx.near(c.u, c.v, R); st.mut = occ.filter((r) => r.mut).reduce((a, r) => a + r.n, 0); st.lastObs = T; st.state = st.mut ? "HELD" : "VACANT"; st.conf = 1; }
        continue;
      }
      if (!live) {   // GitHub copy or feed down: keep last owner, fade
        if (st.lastObs) { st.conf = Math.exp(-(T - st.lastObs) / CONF_TAU_S); if (T - st.lastObs > CONF_TAU_S && st.state !== "OFF") st.state = "STALE"; }
        if (st.underAttack && st.state !== "OFF") { if (st.state !== "CONTESTED") st.prevState = st.state; st.state = "CONTESTED"; st.lastPin = T; st.vs = bt.sides.map((s) => s.f).filter((f) => f !== st.owner)[0] || "?"; }
        else if (st.state === "CONTESTED" && T - (st.lastPin || 0) > B_GAP_S) st.state = st.lastObs ? "STALE" : (st.prevState && st.prevState !== "CONTESTED" ? st.prevState : "CONFIG");   // quiet for 3 min: revert
        continue;
      }
      const occ = new Map(), near = idx.near(c.u, c.v, R);
      for (const r of near) if (counts(r, st.owner)) occ.set(r.fac, (occ.get(r.fac) || 0) + r.n);
      st.occ = [...occ.entries()].sort((a, b) => b[1] - a[1]);
      st.lastObs = T; st.conf = 1;
      // only a hostile faction (or anyone, at a VACANT camp) can take a camp; a Loner squad resting at a Duty camp is a guest
      const own = occ.get(st.owner) || 0, top = st.occ[0], others = st.occ.filter(([f, n]) => f !== st.owner && n >= 2 && (st.state === "VACANT" || isHostile(f, st.owner)));
      const first = !st.since;
      if (first) {   // first live look: take what is there and REPORT it when it differs from the config owner
        if (top && top[1] >= 3 && !own) { st.owner = top[0]; st.observedDiffers = st.owner !== c.owner0; if (st.observedDiffers) event("found", c, c.owner0, st.owner, { n: top[1] }); }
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
          const hold = st.threat && st.threat.by === g ? HOLD_THREAT_S : HOLD_S;
          if (T - st.pend.t >= hold) { event("captured", c, st.owner, g, { src: st.threat ? "march + occupancy" : "occupancy" }); st.owner = g; st.state = "HELD"; st.since = T; st.pend = null; st.threat = null; }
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
  // Seed camps from the last Black Box snapshot when the game is closed, so the map is not all config defaults on open.
  // Only camps never observed before; owner adopted if 3+ of one faction sit there and none of the config owner.
  function seedFromSnapshot() {
    if (sqFresh() || !W.rowsAny || !W.rowsAny.length || !W.sq || W._seedRev === W.sq.rev) return;
    W._seedRev = W.sq.rev; const idx = spatial(W.rowsAny, m2px(90)), t = W.sqT || now();
    W.flips = [];
    for (const c of W.camps) {
      if (c.kind === "mutant") continue;
      const st = c.st, occ = new Map();
      for (const r of idx.near(c.u, c.v, m2px(rOcc(c)))) if (!r.mut && r.settled) occ.set(r.fac, (occ.get(r.fac) || 0) + r.n);
      const list = [...occ.entries()].sort((a, b) => b[1] - a[1]), top = list[0], own = occ.get(c.owner0) || 0;
      // observed owner differs from config: settled squads of a faction hostile to the config owner (or an unowned camp)
      if (top && top[1] >= 3 && !own && top[0] !== c.owner0 && (isHostile(top[0], c.owner0) || !PAL[c.owner0] || c.owner0 === "Unknown")) W.flips.push({ name: c.name || c.region || gridRef(c.u, c.v), grid: gridRef(c.u, c.v), u: c.u, v: c.v, from: c.owner0, to: top[0], n: top[1], t, id: c.id });
      if (st.since) continue;
      st.occ = list;
      if (top && top[1] >= 3 && !own) { st.owner = top[0]; st.observedDiffers = st.owner !== c.owner0; }
      if (top || own) { st.state = "HELD"; st.since = t; st.lastObs = t; st.conf = Math.exp(-(now() - t) / CONF_TAU_S); st.seeded = true; }
    }
    markThreats(W.rowsAny, t, false);   // after seeding, so a march is matched to camps its target holds in the snapshot
    const g = new Map();   // one row per site and new holder; config owners listed with counts
    for (const f of W.flips) { const k = f.name + "|" + f.to; const e = g.get(k) || g.set(k, Object.assign({ camps: 0, froms: {} }, f)).get(k);
      e.camps++; e.n = Math.max(e.n, f.n); e.froms[f.from] = (e.froms[f.from] || 0) + 1; }
    W.flips = [...g.values()].sort((a, b) => b.n - a.n); W.flipCamps = g.size ? [...g.values()].reduce((a, f) => a + f.camps, 0) : 0;
  }
  function saveCamps(force) {
    const T0 = now(); if (!force && T0 - (W._savedAt || 0) < 60) return; W._savedAt = T0;
    const o = {}; for (const c of W.camps) if (c.st.since || c.st.lastObs) o[c.id] = { owner: c.st.owner, state: c.st.state, since: c.st.since, lastObs: c.st.lastObs, vacantSince: c.st.vacantSince, vacGuess: c.st.vacGuess, observedDiffers: c.st.observedDiffers };
    store.set("campState", o); store.set("found", W.found || []);
    const T = now(), last = W.snaps[W.snaps.length - 1];
    if (!last || T - last.t >= 300) {   // replay snapshot: one char owner + one char state per camp, every 5 min, 12 h
      let s = ""; for (const c of W.camps) s += String.fromCharCode(65 + Math.max(0, FACS.indexOf(c.st.owner))) + STATES.indexOf(c.st.state);
      const fc = {}; for (const c of W.camps) if (c.kind !== "mutant" && (c.st.state === "HELD" || c.st.state === "CONTESTED")) fc[c.st.owner] = (fc[c.st.owner] || 0) + 1;
      W.snaps.push({ t: T, s, fc, live: sqFresh(), th: thSnapStr() }); W.snaps = W.snaps.slice(-144); store.set("snaps", W.snaps);
    }
    store.set("pins", W.pins.slice(-2500));
  }
  function campStatesAt(T) {   // for replay
    let snap = null; for (const s of W.snaps) if (s.t <= T) snap = s;
    if (!snap) return null;
    return W.camps.map((c, i) => ({ owner: FACS[snap.s.charCodeAt(i * 2) - 65] || c.owner0, state: STATES[+snap.s[i * 2 + 1]] || "CONFIG" }));
  }
  function thFromSnap(T) {   // replay: rings from the stored sparse scores (no links: squads are not stored)
    let snap = null; for (const x of W.snaps) if (x.t <= T) snap = x;
    if (!snap || !snap.th) return [];
    return snap.th.split(",").map((p) => { const [i, v] = p.split(":").map(Number), c = W.camps[i]; return c && { c, s: v, lvl: thLevel(v), raw: v / 5, by: [], near: [], links: [], tier: "seen", trend: null, owner: (W.replayStates && W.replayStates[i] || c.st).owner }; }).filter(Boolean);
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
      const conf = states ? 0.8 : (st.state === "CONFIG" ? 0.5 : clamp(st.conf || 0.5, st.lastObs && now() - st.lastObs < 86400 ? 0.55 : 0.2, 1));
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
    // pressure history: one D-grid set every 120 s, 12 min kept (6 entries, not 50: about 90 KB per pair per entry on a phone)
    if (W._dNow) { const last = W.dHist[W.dHist.length - 1]; if (!last || T - last.t >= 120) W.dHist.push({ t: T, D: W._dNow }); W._dNow = null; W.dHist = W.dHist.filter((h) => T - h.t < 720); }
    return { fronts: fronts.sort((a, b) => b.lenM - a.lenM), borders };
  }

  /* ================= THREAT (v5): per-camp pressure, links, clusters, trend =================
     Map-side only. Reads what the map already holds: squad rows (live / last snapshot / data.json tracker squads),
     camp states, battles (all fight feeds, already clustered), the territory raster, war_history census + data.json
     chronicle. Score is in "men-equivalents" before squashing to 0..100 so the tag numbers stay readable. */
  const TH = {
    R_MARCH_M: 2500, SPLIT_M: 600, CLOSE_M: 800,           // march match radius, split length scale, "closing" distance
    R_PRES_M: 1000, SIG_PRES_M: 350,                        // hostile / own squads near a camp
    // calibrated on the full 4:03 AM ET snapshot (2,124 squads, 829 human camps): at 5,500 alive every camp has hundreds of
    // hostile men within a km, almost all sitting in their OWN camps. Those are neighbours, not attackers: weight them low.
    HOME: 0.03, RIVAL: 0.4, FLOOR_CLOSE: 38, FLOOR_MARCH: 20, OPEN: 0.5, MOVING: 0.35, DEF_NEAR: 0.25, SEEN_MIN: 2, CLUSTER_LVL: 2,
    R_BATTLE_M: 500, SIG_BATTLE_M: 300,                     // battles near a camp
    PHASE: { assault: 1.5, closing: 1.0, march: 0.8 },      // march weight by distance phase
    OCCUPY: 1.2,                                            // settled hostile squad inside the capture radius
    W_A: 3.0, W_P: 0.6, W_B: 0.8, W_W: 0.5,                 // component weights (men-equivalents)
    CAP_L: 2, CAP_R: 2, K_GROW: 0.05, K_DEAD: 0.04, CAP_INF: 30,  // inferred components: caps, scales; inferred-only never reaches HIGH
    MASS: 8,                                                // raw at which the mass term reaches 63 %
    TAU_UP_S: 60, TAU_DOWN_S: 600, TAU_BATTLE_S: 600, TAU_ACT_S: 1200,
    CLUSTER_M: 600, TOUR_MIN: 35, TREND_S: 540
  };
  const TH_LVL = ["", "ELEVATED", "HIGH", "CRITICAL"], TH_COL = ["#8f8770", "#E8D9A8", "#ff9a6a", "#ff5a3c"];
  const thLevel = (s) => (s >= 60 ? 3 : s >= 35 ? 2 : s >= 15 ? 1 : 0);
  // two gates: imbalance (raw vs defenders) and mass (raw alone), so 2 men vs 0 defenders is not "critical"
  const thScore = (raw, def) => (raw <= 0 ? 0 : Math.round(100 * (raw / (raw + def + 3)) * (1 - Math.exp(-raw / TH.MASS))));
  const kern = (dPx, sigM) => { const s = m2px(sigM); return Math.exp(-(dPx * dPx) / (2 * s * s)); };
  const hyp = (u1, v1, u2, v2) => { const x = u1 - u2, y = v1 - v2; return Math.sqrt(x * x + y * y); };   // no allocs, no Math.hypot (slow in V8)
  function grid(items, cellPx, U, V) {   // numeric-key bucket grid; near() calls fn(item, distPx) for items within rad
    const h = new Map(), key = (x, y) => x * 4096 + y;
    for (const it of items) { const k = key(Math.floor(U(it) / cellPx), Math.floor(V(it) / cellPx)); const b = h.get(k); if (b) b.push(it); else h.set(k, [it]); }
    return { each(u, v, rad, fn) { const cx = Math.floor(u / cellPx), cy = Math.floor(v / cellPx), k = Math.ceil(rad / cellPx);
      for (let x = cx - k; x <= cx + k; x++) for (let y = cy - k; y <= cy + k; y++) { const b = h.get(key(x, y)); if (b) for (const it of b) { const d = hyp(U(it), V(it), u, v); if (d <= rad) fn(it, d); } } } };
  }
  const trendArrow = (tr) => (tr == null ? "" : tr >= 1.5 ? "▲▲" : tr >= 0.4 ? "▲" : tr <= -0.4 ? "▼" : "▬");

  // squads the model reads: live feed, else the last Black Box snapshot, else data.json tracker squads (GitHub copy)
  function thRows() {
    if (sqFresh() && W.rows.length) return { rows: W.rows, src: "live" };
    if ((W.rowsAny || []).length) return { rows: W.rowsAny, src: "snapshot" };
    const D = dataObj(); if (W._trkRows && W._trkRows.D === D) return W._trkRows.r;   // v7: same array per data.json, so caches keyed on it hold
    const out = [];
    for (const s of (D && D.squads) || []) if (s.u != null && s.alive !== false && !s.mutant)
      out.push({ id: "ds" + s.id, u: s.u, v: s.v, n: s.n || 0, fac: name(s.faction), mut: false, settled: false, raid: null, loss: null, tracker: true, region: s.region || "",
        named: s.callsign ? { id: s.id, callsign: s.callsign, tier: s.tier, battles: s.battles, kills: s.kills } : null, act: s.activity || "", status: s.status || "", roles: s.roles || "" });
    W._trkRows = { D, r: { rows: out, src: out.length ? "tracker" : "none" } }; return W._trkRows.r;
  }
  // ZonePulse acts carry no timestamp: age them from the first poll that showed them; the page-open backlog is "unknown"
  function actAge(r, T, live) {
    if (!live) return 0.7;
    const m = W._thAct || (W._thAct = new Map()), k = r.id + "|" + r.actD;
    if (!m.has(k)) m.set(k, W._thActInit ? T : 0);
    const t0 = m.get(k); return t0 ? Math.max(0.35, Math.exp(-(T - t0) / TH.TAU_ACT_S)) : 0.7;
  }
  // m/s toward the camp over the last minute of the force track (live, squads of 4+ only); null when unknown
  function closingSpeed(r, c) {
    const tr = W.tracks.get(r.id); if (!tr || tr.pts.length < 2) return null;
    const a = tr.pts.find((p) => tr.t - p[0] <= 60) || tr.pts[0], dt = tr.t - a[0]; if (dt < 15) return null;
    return (dpx([a[1], a[2]], [c.u, c.v]) - dpx([r.u, r.v], [c.u, c.v])) / PPM / dt;
  }
  // regional pressure per (region, defender): hostile census growth over 1 h (war_history / live census) + chronicle deaths 6 h
  function regionalPressure() {
    const hl = histLast(), D = dataObj(), key = (hl ? hl.t : 0) + "|" + (D && D.generated) + "|" + W.hostile.size;
    if (W._thReg && W._thReg.key === key) return W._thReg.map;
    const out = new Map(), h1 = hl ? histAt(hl.t - 3600) : null, TD = dataTime(), dead = new Map();
    for (const c of (D && D.conflicts) || []) {
      if (TD - c.t > 6 * 3600 || !c.dead) continue;
      const g = regName(c.location) || c.location || "", fs = (c.factions || []).map(name);
      for (const f of fs) if (fs.some((h) => isHostile(f, h))) dead.set(g + "|" + f, (dead.get(g + "|" + f) || 0) + c.dead);
    }
    const regs = new Set([...Object.keys((hl && hl.reg) || {}), ...[...dead.keys()].map((k) => k.split("|")[0])]);
    for (const g of regs) {
      const cur = (hl && hl.reg[g]) || {}, then = (h1 && h1 !== hl && h1.reg[g]) || null;
      for (const O of Object.keys(PAL)) {
        let hg = 0; if (then) for (const f of Object.keys(cur)) if (then[f] != null && isHostile(f, O)) hg += Math.max(0, cur[f] - then[f]);   // a faction missing from the older snap is unknown, not +all
        const og = then && then[O] != null ? (cur[O] || 0) - then[O] : 0, dd = dead.get(g + "|" + O) || 0;
        const R = clamp(TH.K_GROW * (hg - Math.max(0, og)) + TH.K_DEAD * dd, 0, TH.CAP_R);
        if (R > 0) out.set(g + "|" + O, { R, hg, og, dd, span: then ? hl.t - h1.t : 0 });
      }
    }
    W._thReg = { key, map: out }; return out;
  }

  function computeThreat(states) {
    const live = sqFresh() && !states, { rows, src } = states ? { rows: [], src: "replay" } : thRows();
    // snapshot / GitHub: inputs only change with a new seed rev, territory, battles or data.json, so reuse the last result
    const ck = !live && !states ? [src, W.sq && W.sq.rev, W.terr && W.terr.t, W.battles.length, W.battles[0] && W.battles[0].last, (dataObj() || {}).generated, W.hostile.size, campSig()].join("|") : null;
    if (ck && ck === W._thKey && W.thList) return W.thList; W._thKey = ck;
    const T = live ? now() : (W.sqT || feedNow()), TB = W.replayT || feedNow();
    const idx = grid(rows, m2px(400), (r) => r.u, (r) => r.v), terr = W.terr, reg = regionalPressure();
    const hostOf = new Map(), hostileTo = (O) => { let h = hostOf.get(O); if (!h) { h = new Set(FACS.filter((f) => isHostile(f, O))); hostOf.set(O, h); } return h; };
    const cand = W.camps.filter((c, i) => { const st = states ? states[i] : c.st;
      return c.kind !== "mutant" && st && holds(st) && PAL[st.owner] && st.owner !== "Mutants" && st.owner !== "Unknown" && !(c.z < -15); });
    const acc = new Map(), byOwner = new Map(), stOf = (c) => (states ? states[W.camps.indexOf(c)] : c.st);
    for (const c of cand) {
      acc.set(c, { A: 0, P: 0, B: 0, Wd: 0, L: 0, R: 0, def: 0, by: new Map(), near: new Map(), links: [], ids: new Set() });
      const O = stOf(c).owner; (byOwner.get(O) || byOwner.set(O, []).get(O)).push(c);
    }
    // 1) capture marches: split each raid over its 3 nearest camps held by the target faction (nearest keeps the tag)
    const Rm = m2px(Math.min(TH.R_MARCH_M, (W.campsMeta && W.campsMeta.expansion_radius_m) || TH.R_MARCH_M));
    for (const r of rows) {
      if (!r.raid || r.mut) continue;
      const list = (byOwner.get(r.raid.target) || []).map((c) => [c, hyp(r.u, r.v, c.u, c.v)]).filter((x) => x[1] <= Rm).sort((a, b) => a[1] - b[1]).slice(0, 3);
      if (!list.length) continue;
      const ws = list.map(([, d]) => Math.exp(-d / m2px(TH.SPLIT_M))), sw = ws.reduce((a, b) => a + b, 0), age = actAge(r, T, live);
      list.forEach(([c, d], i) => {
        const dm = d / PPM, ph = dm <= rOcc(c) ? "assault" : dm <= TH.CLOSE_M ? "closing" : "march";
        const cs = live ? closingSpeed(r, c) : null, mv = cs == null ? 1 : cs > 0.5 ? 1.2 : cs < -0.5 ? 0.6 : 1, w = ws[i] / sw, a = acc.get(c);
        a.A += r.n * w * TH.PHASE[ph] * age * mv; a.ids.add(r.id);
        if (i === 0) a.by.set(r.fac, (a.by.get(r.fac) || 0) + r.n);
        if (i === 0 || w >= 0.3) a.links.push({ id: r.id, fac: r.fac, n: r.n, w, u: r.u, v: r.v, ph, dm: Math.round(dm), eta: cs > 0.3 ? dm / cs : null, primary: i === 0, mode: r.raid.mode });
      });
    }
    // 2) presence, defence, wounds; 3) battles; 4) territory front; 5) regional trend
    const Rp = m2px(TH.R_PRES_M), RB = m2px(TH.R_BATTLE_M), hotB = W.battles.filter((b) => TB - b.last <= 3 * TH.TAU_BATTLE_S && b.last <= TB);
    const bIdx = grid(hotB, RB, (b) => b.u, (b) => b.v), m1k = m2px(1000);
    const assumeDef = src === "tracker" || src === "none" || src === "replay";
    // which squads sit inside a camp their own faction holds (garrisons): cached per rows array + camp states
    const hsig = campSig();
    if (!W._thHome || W._thHome.rows !== rows || W._thHome.sig !== hsig) {
      const own = W.camps.filter((c) => c.kind !== "mutant" && c.st && holds(c.st)), cg = grid(own, m2px(180), (c) => c.u, (c) => c.v), set = new Set();
      for (const r of rows) { if (r.mut) continue; cg.each(r.u, r.v, m2px(180), (c, d) => { if (c.st.owner === r.fac && d <= m2px(rOcc(c))) set.add(r); }); }
      W._thHome = { rows, sig: hsig, set };
    }
    const home = W._thHome.set;
    for (const c of cand) {
      const a = acc.get(c), st = stOf(c), O = st.owner, ro = m2px(rOcc(c)), H = hostileTo(O);
      idx.each(c.u, c.v, Rp, (r, d) => {
        if (r.mut) return;
        const k = kern(d, TH.SIG_PRES_M);
        if (r.fac === O) { a.def += r.settled && d <= ro ? r.n : TH.DEF_NEAR * r.n * k; if (r.loss) a.Wd += r.loss.lost * k; return; }
        if (!H.has(r.fac)) return;
        if (r.loss) a.Wd += 0.5 * r.loss.lost * k;          // attackers licking wounds here: there was a fight
        if (a.ids.has(r.id)) return;                         // already counted as a march on this camp
        // inside + at its own camp = a rival camp right next door (steady pressure, not an occupation)
        const isHome = home.has(r), inside = r.settled && d <= ro, atHome = !inside && isHome;
        const x = r.n * (inside ? (isHome ? TH.RIVAL : TH.OCCUPY) : (atHome ? TH.HOME : r.settled ? TH.OPEN : TH.MOVING) * k);
        a.P += x; if (!atHome && d <= m1k) a.near.set(r.fac, (a.near.get(r.fac) || 0) + r.n);
      });
      if (assumeDef) a.def += 0.5 * (c.size || 8);           // no squad positions: assume half a garrison
      bIdx.each(c.u, c.v, RB, (b, d) => {
        if (b.sides.length && !b.sides.some((s) => s.f === O || H.has(s.f))) return;
        a.B += ((b.lost || 0) + 0.5 * Math.min(10, b.pins)) * Math.exp(-(TB - b.last) / TH.TAU_BATTLE_S) * kern(d, TH.SIG_BATTLE_M);
      });
      if (terr) {
        const i = clamp(Math.floor(c.v / CELL), 0, GH - 1) * GW + clamp(Math.floor(c.u / CELL), 0, GW - 1), own = (terr.inf.get(O) || [])[i] || 0;
        let h = 0; for (const [f, I] of terr.inf) if (H.has(f)) h += I[i];
        a.L = Math.min(TH.CAP_L, 2 * h / (own + EPS));
      }
      a.R = (reg.get(c.region + "|" + O) || {}).R || 0;
    }
    // squash, smooth (fast up, slow down), trend
    const list = [], ring = new Map();
    for (const [c, a] of acc) {
      const st = stOf(c), seen = a.A + a.P + a.B + a.Wd;
      const raw = TH.W_A * a.A + TH.W_P * a.P + TH.W_B * a.B + TH.W_W * a.Wd + a.L + a.R; let s0 = seen >= TH.SEEN_MIN ? thScore(raw, a.def) : Math.min(TH.CAP_INF, thScore(raw, a.def));
      // a capture order aimed at this camp is the clearest intent signal in the feed (Kai's favourite view):
      // closing / assault marches read at least HIGH, distant ones at least ELEVATED, whatever the head count
      const pl = a.links.filter((l) => l.primary), floor = pl.some((l) => l.ph !== "march") ? TH.FLOOR_CLOSE : pl.length ? TH.FLOOR_MARCH : 0;
      if (floor) s0 = Math.max(s0, floor);
      const prev = !states && c.st.th, dt = prev ? T - prev.t : 0;
      let s = s0; if (live && prev && prev.src === "live" && dt > 0 && dt < 600) s = prev.s + (s0 - prev.s) * (1 - Math.exp(-dt / (s0 > prev.s ? TH.TAU_UP_S : TH.TAU_DOWN_S)));
      s = Math.round(s); if (s < 5 && !a.links.length) { if (!states) c.st.th = null; continue; }
      const x = { c, s, s0, raw: +raw.toFixed(1), lvl: thLevel(s), A: a.A, P: a.P, B: a.B, Wd: a.Wd, L: a.L, R: a.R, def: Math.round(a.def), owner: st.owner,
        by: [...a.by.entries()].sort((p, q) => q[1] - p[1]), near: [...a.near.entries()].sort((p, q) => q[1] - p[1]), links: a.links,
        tier: seen >= TH.SEEN_MIN ? "seen" : "inferred", src, t: T, reg: reg.get(c.region + "|" + st.owner) || null };
      x.trend = live ? thTrend(c.id, s, T) : null;
      if (!states) c.st.th = x;
      list.push(x); ring.set(c.id, s);
    }
    if (live) { thTrendPush(T, ring); W._thActInit = true; if (W._thAct && W._thAct.size > 20000) W._thAct = new Map([...W._thAct].slice(-5000)); }
    list.sort((p, q) => q.s - p.s);
    W.thList = list; W.thClusters = thClusters(list); W.thSrc = src; W.thT = T;
    W.thIndex = Math.round(list.slice(0, 20).reduce((a, x) => a + x.s, 0) / 20);   // Zone pressure index: mean of the top 20
    return list;
  }
  // trend ring: one sparse sample a minute, 30 min kept (in memory; the 5-min replay snapshot keeps 12 h on the device)
  function thTrendPush(T, m) { const r = W.thRing || (W.thRing = []), last = r[r.length - 1]; if (last && T - last.t < 60) return; r.push({ t: T, m, idx: W.thIndex || 0 }); while (r.length > 31) r.shift(); }
  function thTrend(id, s, T) {   // score points per minute against the newest sample at least 9 min old
    let ref = null; for (const x of W.thRing || []) { if (T - x.t >= TH.TREND_S) ref = x; else break; }
    return ref ? (s - (ref.m.get(id) || 0)) / ((T - ref.t) / 60) : null;
  }
  // clusters: union-find at 600 m over ELEVATED+ camps; score = max + 0.3 * rest (cap 100)
  function thClusters(list) {
    const lv0 = list.some((x) => x.lvl >= TH.CLUSTER_LVL) ? TH.CLUSTER_LVL : 1, hot = list.filter((x) => x.lvl >= lv0), R = m2px(TH.CLUSTER_M), par = hot.map((_, i) => i);
    const f = (i) => (par[i] === i ? i : (par[i] = f(par[i])));
    const gi = grid(hot.map((x, i) => i), R, (i) => hot[i].c.u, (i) => hot[i].c.v);
    hot.forEach((x, i) => gi.each(x.c.u, x.c.v, R, (j) => { if (j > i) par[f(i)] = f(j); }));
    const g = new Map(); hot.forEach((x, i) => { const k = f(i); (g.get(k) || g.set(k, []).get(k)).push(x); });
    return [...g.values()].map((items) => {
      items.sort((p, q) => q.s - p.s);
      const top = items[0], w = items.reduce((a, x) => a + x.s, 0), by = new Map(), def = new Map(), raid = [];
      for (const x of items) { for (const [k, n] of x.by) by.set(k, (by.get(k) || 0) + n); def.set(x.owner, (def.get(x.owner) || 0) + x.def); for (const l of x.links) if (l.primary) raid.push([x, l]); }
      const named = items.find((x) => x.c.name) || top, cu = items.reduce((a, x) => a + x.c.u * x.s, 0) / w, cv = items.reduce((a, x) => a + x.c.v * x.s, 0) / w;
      const tr = items.map((x) => x.trend).filter((t) => t != null);
      return { id: "g" + top.c.id, items, s: Math.min(100, Math.round(top.s + 0.15 * items.slice(1, 5).reduce((q, y) => q + y.s, 0))) /* calibrated: max + 0.15 x next four (0.3 x all saturated big bases at 100) */, lvl: thLevel(top.s), cu, cv, grid: gridRef(cu, cv),
        name: named.c.name || named.c.region || gridRef(cu, cv), region: top.c.region, by: [...by.entries()].sort((p, q) => q[1] - p[1]),
        // defenders = camp owners in the cluster that are not themselves the attackers (a mixed cluster listed "Bandits vs Bandits")
        def: (() => { const att = new Set((by.size ? [...by.keys()] : (top.near || []).map((e) => e[0]))), all = [...def.entries()].sort((p, q) => q[1] - p[1]), d = all.filter(([f]) => !att.has(f)); return d.length ? d : all; })(), raids: raid, tier: items.some((x) => x.tier === "seen") ? "seen" : "inferred",
        trend: tr.length ? Math.max(...tr) : null, reg: top.reg };
    }).sort((p, q) => q.s - p.s);
  }
  // sparse replay record: "campIndex:score," for score >= 15, kept in the 5-min snapshot
  const thSnapStr = () => W.camps.map((c, i) => (c.st.th && c.st.th.s >= 15 ? i + ":" + c.st.th.s : "")).filter(Boolean).join(",");

  /* ---------------- rendering ---------------- */
  const G = {};   // layer groups
  let RND = null;   // SVG renderer with 1.5 screens of padding: lines off-screen are already drawn when the tour glides there
  const rnd = () => RND || (RND = L.svg({ pane: "warLines", padding: TOUR.on ? 1.5 : 0.6 }));   // v7: was 1.5 always (a 4x-viewport SVG, 7680x4320 at 1080p)
  function panes() {
    const m = M();
    const mk = (n, z, pe) => { if (!m.getPane(n)) { m.createPane(n); m.getPane(n).style.zIndex = z; m.getPane(n).style.pointerEvents = pe ? "" : "none"; } };
    mk("warTerr", 260); mk("warLines", 430); mk("warUnits", 440); mk("warThreat", 445); mk("warCamps", 452, true); mk("warScars", 455, true); mk("warForce", 642, true); mk("warBattle", 648, true); mk("warTop", 652, true);
  }
  const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  const patCache = new Map();
  function stripe(ctx, c1, c2) {
    const k = c1 + c2; if (patCache.has(k)) return patCache.get(k);
    const p = document.createElement("canvas"); p.width = p.height = 12; const x = p.getContext("2d");
    x.fillStyle = hexA(c1, .16); x.fillRect(0, 0, 12, 12); x.strokeStyle = hexA(c2, .42); x.lineWidth = 2;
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
    const out = [], pts = f.pts, step = m2px(300), sz = m2px(38), toB = f.gain === f.a;   // A gaining -> teeth point into B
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
    if (W.layers.borders) for (const b of W.borders) L.polyline(b.pts.map((p) => LLf(...p)), { pane: "warLines", renderer: rnd(), color: "#cfc6a8", weight: 1, opacity: .55, dashArray: "1 5", interactive: false }).addTo(G.lines);
    if (!W.layers.fronts) return;
    const m_ = M(), zoomedIn = m_.getZoom() >= ((typeof S !== "undefined" && S.fitZoom) || m_.getMinZoom()) + 1.5;
    for (const f of W.fronts) {
      const ll_ = f.pts.map((p) => LLf(...p)), hot = f.battles.some((b) => b.state === "active");
      L.polyline(ll_, { pane: "warLines", renderer: rnd(), color: "#0b0a08", weight: hot ? 6.5 : 5, opacity: .85, interactive: false }).addTo(G.lines);
      L.polyline(ll_, { pane: "warLines", renderer: rnd(), color: hot ? "#ff5a3c" : "#E8D9A8", weight: 2.5, opacity: 1, interactive: false }).addTo(G.lines);
      for (const tri of barbs(f)) L.polygon(tri.map((p) => LLf(...p)), { pane: "warLines", renderer: rnd(), color: "#0b0a08", weight: 1, fillColor: color(f.gain), fillOpacity: 1, interactive: false }).addTo(G.lines);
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
    const col = st.state === "STALE" ? grayMix(color(st.owner), 0.8) : color(st.owner), op = st.state === "STALE" ? (st.lastObs && now() - st.lastObs < 86400 ? .62 + .38 * (st.conf || 0) : .35 + .5 * (st.conf || 0)) : st.state === "CONFIG" ? .7 : st.state === "OFF" ? .5 : 1;
    // v7: the tag text comes from campTag(); whether it shows is decided once per zoom by the stable label plan
    const tg = PLAN.show.has("ct:" + c.id) ? campTag(c, st) : null, tag = tg ? `<span class="wm-tag ${tg.k}">${esc(tg.t)}</span>` : "";
    const q = st.state === "STALE" ? `<em>?</em>` : "";
    const ctr = W.layers.units && W._uGar && W._uGar.has(c.id);   // a garrison counter is drawn here: hide the dot, keep the tags
    const cls = `wm-camp k-${c.kind} s-${st.state}${st.underAttack ? " atk" : ""}${ctr ? " hasCtr" : ""}`;
    const sig = [st.owner, st.state, st.underAttack ? 1 : 0, st.threat ? st.threat.by + st.threat.n : "", tg ? tg.k : "", st.state === "VACANT" ? Math.floor((T - (st.vacantSince || T)) / 15) : 0, Math.round(op * 10), ctr ? 1 : 0].join("|");
    return { sig, size: c.kind === "base" ? 16 : c.kind === "hub" ? 9 : 12, html: `<div class="${cls}" style="--c:${col};opacity:${op}">${q}</div>${tag}` };
  }
  function campVisible(c, st, z, z0) {
    if (c.kind === "mutant") return W.layers.mutants && z >= z0 + 1.5;
    if (!W.layers.camps) return false;
    if (st.underAttack || st.threat || (st.th && st.th.lvl >= 1) || st.state === "CONTESTED" || (st.state === "VACANT" && !st.vacGuess && now() - (st.vacantSince || 0) < 3600)) return true;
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
      `<br>Config owner ${esc(c.owner0)}${st.observedDiffers ? " (live occupant differs)" : ""}${!st.lastObs && !st.since ? " · <b>colour = config owner</b> (no squad feed here)" : ""}` +
      (st.threat ? `<br><b style="color:#E0B43A">THREATENED</b>: ${esc(st.threat.by)} capture march, ${st.threat.n} men${st.threat.snap ? " (last squad snapshot)" : ""}` : "") +
      (st.occ && st.occ.length ? `<br>Here now: ${st.occ.slice(0, 4).map(([f, n]) => `<span style="color:${color(f)}">${esc(f)} ${n}</span>`).join(" · ")}` : "") +
      thPopupLines(st.th) +
      `<br><span class="wm-dim">${st.lastObs ? "seen " + ago(T - st.lastObs) + " ago · confidence " + Math.round((st.conf || 0) * 100) + "%" : "not observed: config default"}${c.start_on ? "" : " · off at start (quest/director)"}</span>`;
  }
  function drawCamps(states) {
    const m = M(), z = m.getZoom(), z0 = (typeof S !== "undefined" && S.fitZoom) || m.getMinZoom();
    if (!m._loaded) return;
    plan(); const cb = coverB(m); setCover("camps", cb);   // v7: only camps in the pre-drawn area are in the DOM (was all ~770)
    W.camps.forEach((c, i) => {
      const st = states ? Object.assign({}, c.st, states[i], { underAttack: false }) : c.st;
      let mk = campMk.get(c.id);
      if (!campVisible(c, st, z, z0) || !cb.contains(LLf(c.u, c.v))) { if (mk && G.camps.hasLayer(mk)) G.camps.removeLayer(mk); return; }
      const ic = campIcon(c, st);
      if (!mk) { mk = L.marker(LLf(c.u, c.v), { pane: "warCamps", keyboard: false }); mk.bindPopup(() => campPopup(c), { maxWidth: 290 }); campMk.set(c.id, mk); }
      if (mk._sig !== ic.sig) { mk.setIcon(L.divIcon({ className: "wm-ci", iconSize: [ic.size, ic.size], iconAnchor: [ic.size / 2, ic.size / 2], html: ic.html })); mk._sig = ic.sig; }
      if (!G.camps.hasLayer(mk)) mk.addTo(G.camps);
    });
  }
  function battleLabel(b) { return b.sides.length >= 2 ? `${b.sides[0].f.toUpperCase()} × ${b.sides[1].f.toUpperCase()}` : `${(b.sides[0] || { f: "?" }).f.toUpperCase()} × ?`; }
  // markers kept by battle id; the icon is swapped only when its look changes, so an open popup stays open across polls
  const btMk = new Map();
  function battlePopup(b, T) {
    return `<b>${esc(battleLabel(b))}</b> · ${b.state.toUpperCase()}${feedMode() === "live" ? "" : " (as of " + etTime(feedNow()) + ")"}<br>${b.sides.slice(0, 4).map((s) => `<span style="color:${color(s.f)}">${esc(s.f)}${s.n ? " " + s.n : ""}${s.lost ? " −" + s.lost : ""}</span>`).join(" · ")}` +
      `<br>${b.lost} lost · ${b.pins} reports · ${b.intensity.toFixed(1)}/min · started ${ago(T - b.first)} before · ${b.grid}${b.camp ? " · near " + esc(b.camp.name || "camp") : ""}<br><span class="wm-dim">${esc(b.src.join(", "))} · ${etTime(b.last)}</span>`;
  }
  function drawBattles(T) {
    T = T || feedNow(); const keep = new Set();
    for (const b of W.battles) {
      const ended = b.state === "ended";
      if (ended ? !W.layers.scars : !W.layers.battles) continue;
      const grp = ended ? G.scars : G.battles;
      let sig, icon;
      if (ended) { const op = clamp(1 - (T - b.last) / SCAR_KEEP_S, .25, .9); sig = "s" + op.toFixed(1);
        if (!btMk.has(b.id) || btMk.get(b.id)._sig !== sig) icon = L.divIcon({ className: "wm-scar", iconSize: [14, 14], iconAnchor: [7, 7], html: `<span style="opacity:${op}">✕</span>` }); }
      else { const act = b.state === "active", r = Math.round(clamp(26 + Math.sqrt(b.intensity * 4 + b.lost) * 6, 26, 70));
        const c1 = color((b.sides[0] || {}).f), c2 = color((b.sides[1] || b.sides[0] || {}).f), lab = esc(battleLabel(b)) + " · " + ago(T - b.first);
        sig = [b.state, r, c1, c2, lab].join("|");
        if (!btMk.has(b.id) || btMk.get(b.id)._sig !== sig) icon = L.divIcon({ className: "wm-bt", iconSize: [r, r], iconAnchor: [r / 2, r / 2],
          html: `<div class="ring${act ? " p" : ""}" style="width:${r}px;height:${r}px;background:conic-gradient(${c1} 0 50%,${c2} 50% 100%);opacity:${act ? 1 : .55}"></div><div class="core"></div><span>${lab}</span>` }); }
      let mk = btMk.get(b.id);
      if (!mk || mk._grp !== grp) {
        if (mk) mk._grp.removeLayer(mk);
        mk = L.marker(LLf(b.u, b.v), { pane: ended ? "warScars" : "warBattle", keyboard: false, icon: icon || L.divIcon({ className: "wm-scar" }) });
        mk.bindPopup(() => battlePopup(mk._b, feedNow()), { maxWidth: 290 }); mk._grp = grp; btMk.set(b.id, mk); mk.addTo(grp); mk._sig = sig;
      } else if (icon) { mk.setIcon(icon); mk._sig = sig; }
      mk._b = b; b._mk = mk; mk.setLatLng(LLf(b.u, b.v)); keep.add(b.id);
    }
    for (const [id, mk] of btMk) if (!keep.has(id)) { mk._grp.removeLayer(mk); btMk.delete(id); }
  }
  const SIZE_MARK = (n) => n >= 26 ? "|" : n >= 13 ? "•••" : n >= 8 ? "••" : "•";
  function drawForces() {
    G.forces.clearLayers(); if (!W.layers.forces || W.replayT) return;
    for (const tr of (W.forceList || []).concat(sqFresh() ? [] : W.raids || [])) {
      const col = color(tr.fac), deg = tr.hdg * 180 / Math.PI;
      if (tr.pts.length > 1) L.polyline(tr.pts.map((p) => LLf(p[1], p[2])), { pane: "warForce", color: col, weight: 2.5, opacity: .45, dashArray: "2 4", interactive: false }).addTo(G.forces);
      if (tr.target && !(tr.raid && W.layers.thlinks)) {
        drawAssaultArrow(M(), { raw: 0 }, { n: tr.n, fac: tr.fac, primary: false, ph: "march" }, quad([tr.u, tr.v], [tr.target.u, tr.target.v], 0.08, 10), G.forces);
        L.marker(LLf((tr.u + tr.target.u) / 2, (tr.v + tr.target.v) / 2), { pane: "warForce", interactive: false, icon: L.divIcon({ className: "wm-axis", iconSize: [0, 0], html: `<span style="color:${col}">→ ${esc(tr.target.name || tr.target.region || gridRef(tr.target.u, tr.target.v))}</span>` }) }).addTo(G.forces);
      }
      if (!W.layers.units) L.marker(LLf(tr.u, tr.v), { pane: "warForce", keyboard: false, icon: L.divIcon({ className: "wm-nato", iconSize: [30, 30], iconAnchor: [15, 15],
        html: `<i class="arr" style="transform:rotate(${deg}deg)"><b style="border-left-color:${col}"></b></i><div class="sz" style="color:${col}">${SIZE_MARK(tr.n)}</div><div class="box" style="--c:${col}"><svg viewBox="0 0 24 16"><path d="M1 1L23 15M23 1L1 15" stroke="${col}" stroke-width="1.6"/></svg></div>` }) })
        .bindPopup(`<b style="color:${col}">${esc(tr.fac)}</b> ${tr.raid ? "capture march (" + esc(tr.raid.mode) + ")" : "force"} · ${tr.n} men · ${tr.raid ? "target: " + esc(tr.raid.target) + " camp" : tr.speed.toFixed(1) + " m/s · heading " + Math.round((deg + 450) % 360) + "°"}<br>${tr.target ? "Axis of advance → " + esc(tr.target.name || "camp") + " (" + esc(tr.target.st.owner) + ")" : "no hostile camp ahead within 2 km"}<br><span class="wm-dim">${esc(tr.region)} · ${gridRef(tr.u, tr.v)} · Black Box squad ${esc(tr.id)}</span>`).addTo(G.forces);
    }
  }
  function drawGrid() {
    G.grid.clearLayers(); if (!W.layers.grid) return;
    const k = m2px(1000);
    for (let x = 0; x <= MAP_W; x += k) L.polyline([LLf(x, 0), LLf(x, MAP_H)], { pane: "warLines", renderer: rnd(), color: "#d8cfb0", weight: 1, opacity: .35, interactive: false }).addTo(G.grid);
    for (let y = 0; y <= MAP_H; y += k) L.polyline([LLf(0, y), LLf(MAP_W, y)], { pane: "warLines", renderer: rnd(), color: "#d8cfb0", weight: 1, opacity: .35, interactive: false }).addTo(G.grid);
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
  /* ================= UNIT SYMBOLOGY (Claude, via Gray MERGED_RECOMMENDATION cb7e1044; reviewed + merged by Voynich) ================= */
  /* ---------------- A1. names + short designators ---------------- */
  // Kai's English names. Phone tags and counter designators use these instead of f.slice(0, 3).
  const ABBR = { Ward: "WRD", Loners: "LON", Duty: "DTY", Freedom: "FRE", Monolith: "MNL", Bandits: "BND", Spark: "SPK",
    Noon: "NOON", Mercenaries: "MRC", Scientists: "SCI", Corps: "CRP", Military: "MIL", Mutants: "MUT", Unknown: "UNK" };
  const ECH_NAME = ["", "team", "squad", "section", "platoon", "company", "battalion"];

  /* ---------------- A2. symbology: one geometry for SVG and canvas (Path2D) ----------------
     24 x 16 box = APP-6 land-unit frame (1.5 : 1). Frame fill = faction colour (no affiliation blue:
     every faction is its own side, like a WWII theatre map). Icon/outline ink picked for contrast. */
  const U = {
    FRAME: "M0 0H24V16H0Z",
    INF: "M0 0L24 16M24 0L0 16",                                   // infantry: saltire (Close combat / Assault)
    REC: "M0 16L24 0",                                             // recon: single slash (APP-6 cavalry/recon)
    SNP: "M0 0L24 16M24 0L0 16M15.5 8A3.5 3.5 0 1 1 8.5 8A3.5 3.5 0 1 1 15.5 8", // infantry + scope ring
    MUT: "M12 0L24 8L12 16L0 8Z",                                  // mutant pack: diamond (hostile to all), grey hatched
    INST: "M8 -4H16V0H8Z"                                          // installation bar on top = garrison / held base
  };
  const echelon = (n) => (n >= 60 ? 6 : n >= 26 ? 5 : n >= 13 ? 4 : n >= 8 ? 3 : n >= 4 ? 2 : 1);  // Ø • •• ••• | ||
  function ink(hex) {   // dark ink on light fills (Loners, Freedom, Spark, Ward, Monolith, Corps, Scientists), cream on dark ones
    const n = parseInt(String(hex).slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.2 ? "#0b0a08" : "#F2EAD3";
  }
  const ROLE_RE = /(Close combat|Assault|Recon|Sniper)(?:\s*x(\d+))?/gi, ROLE_K = { "close combat": "cc", assault: "as", recon: "rc", sniper: "sn" };
  function parseRoles(s) {   // "Close combat x10, Recon x6, Assault x5" -> { cc: 10, as: 5, rc: 6, sn: 0 }
    const o = { cc: 0, as: 0, rc: 0, sn: 0 }; let m; ROLE_RE.lastIndex = 0;
    while ((m = ROLE_RE.exec(s || ""))) o[ROLE_K[m[1].toLowerCase()]] += m[2] ? +m[2] : 1;
    return o;
  }
  function unitIcon(r) {
    if (r.mut) return "mut";
    const o = r.role || (r.role = parseRoles(r.roles)), t = o.cc + o.as + o.rc + o.sn || r.n || 1;
    if (o.rc / t >= 0.5) return "rec";
    if (o.sn >= 2 && o.sn / t >= 0.34) return "snp";
    return "inf";
  }
  // SVG version: Layers-tab key and popups (a handful at a time; the map itself draws on canvas)
  function echSVG(e, tf, halo) {
    const d = (cx) => `<circle cx="${cx}" cy="-4.5" r="1.7"/>`;
    let s = e === 1 ? `<circle cx="12" cy="-4.5" r="2.4" fill="none"/><path d="M8.6 -1.1L15.4 -7.9"/>`
      : e <= 4 ? Array.from({ length: e - 1 }, (_, i) => d(12 + (i - (e - 2) / 2) * 5)).join("")
      : Array.from({ length: e - 4 }, (_, i) => `<path d="M${12 + (i - (e - 5) / 2) * 4} -2V-8"/>`).join("");
    if (tf) s += `<path d="M3 -1V-10.5H21V-1" fill="none"/>`;
    const k = halo ? "#0b0a08" : "#F2EAD3";
    return `<g fill="${k}" stroke="${k}" stroke-width="${halo ? 3.2 : 1.3}" stroke-linecap="round">${s}</g>`;
  }
  function unitSVG(fac, icon, n, o) {
    o = o || {}; const col = color(fac), mut = icon === "mut", sc = (o.w || 30) / 24, fr = mut ? U.MUT : U.FRAME;
    const fill = o.split ? `<path d="${fr}" fill="${col}"/><path d="M24 0V16H0Z" fill="${color(o.split)}"/><path d="M24 0L0 16" stroke="#0b0a08" stroke-width="1.6"/>`
      : mut ? `<path d="${fr}" fill="#6B6B6B"/><path d="M4 12L12 4M8 14L18 4M14 14L20 8" stroke="rgba(20,20,20,.55)" stroke-width="1.5"/>` : `<path d="${fr}" fill="${col}"/>`;
    return `<svg class="wm-usvg" width="${Math.round(30 * sc)}" height="${Math.round(30 * sc)}" viewBox="-3 -12 30 30" aria-hidden="true">` + fill +
      (!mut && icon !== "inst" ? `<path d="${U[icon.toUpperCase()]}" fill="none" stroke="${ink(col)}" stroke-width="1.3"/>` : "") +
      (icon === "inst" && n != null ? `<text x="12" y="12" text-anchor="middle" font-size="10" font-weight="800" fill="#F2EAD3" stroke="#0b0a08" stroke-width="2.5" paint-order="stroke">${n}</text>` : "") +
      `<path d="${fr}" fill="none" stroke="#0b0a08" stroke-width="1.6"${o.dashed ? ' stroke-dasharray="3 2"' : ""}/>` +
      (icon === "inst" ? `<path d="${U.INST}" fill="${o.ex ? color(o.ex) : col}" stroke="#0b0a08" stroke-width="1.2"/>` : "") +
      (o.raid || o.split ? `<rect x="-2" y="-2" width="28" height="20" fill="none" stroke="#ff5a3c" stroke-width="1.5"/>` : "") +
      (n != null && icon !== "inst" ? echSVG(echelon(n), o.tf, true) + echSVG(echelon(n), o.tf) : "") + `</svg>`;
  }

  /* ---------------- A3. tunables (phone / desktop budgets) ---------------- */
  const UNIT = {
    CAP_PHONE: 40, CAP_DESK: 80,         // Gray merged: start at Grok's 40 / 80 (Claude ceilings 120 / 500)        // counters drawn per redraw; the rest fold into "+k" stack badges
    CELL_PHONE: 34, CELL_DESK: 28,        // screen-space declutter cell (px)
    PAD_PHONE: 0.25, PAD_DESK: 0.35,      // pre-drawn margin around the view (fraction of view size)
    DPR_PHONE: 2, DPR_DESK: 2,          // backing-store cap
    FORM_M: 400, FORM_MIN: 8,             // task-force aggregation cell and minimum men (operational zoom)
    FOG_M: 400,                           // no-spoiler bubble round the player, live feed only
    HOT_M: 300,                           // "in contact": within this of an active battle
    SPR_MAX: 160                          // sprite cache entries (~10 KB each at dpr 2)
  };
  const isPhone = () => !(W.view && W.view.desk);

  /* ---------------- A4. sprite cache: frame + fill + icon pre-rendered once per look ---------------- */
  const SPR = new Map();
  function sprite(o) {
    const k = [o.fac, o.icon, o.w, +!!o.dashed, +!!o.raid, o.split || "", o.ex || ""].join("|"); let s = SPR.get(k); if (s) return s;
    if (SPR.size >= UNIT.SPR_MAX) SPR.clear();
    const dpr = Math.min(window.devicePixelRatio || 1, isPhone() ? UNIT.DPR_PHONE : UNIT.DPR_DESK), w = o.w, sc = w / 24, h = 16 * sc, iH = o.icon === "inst" ? 4 * sc : 0, P = 3;
    const cw = w + 2 * P, ch = h + iH + 2 * P, cv = document.createElement("canvas"); cv.width = Math.ceil(cw * dpr); cv.height = Math.ceil(ch * dpr);
    const x = cv.getContext("2d"), col = color(o.fac), mut = o.icon === "mut", fr = new Path2D(mut ? U.MUT : U.FRAME);
    x.scale(dpr, dpr); x.translate(P, P + iH); x.scale(sc, sc); x.lineJoin = "round";
    if (mut) {
      x.fillStyle = "#6B6B6B"; x.fill(fr); x.save(); x.clip(fr); x.strokeStyle = "rgba(20,20,20,.55)"; x.lineWidth = 1.5 / sc;
      for (let i = -16; i < 24; i += 4) { x.beginPath(); x.moveTo(i, 16); x.lineTo(i + 16, 0); x.stroke(); } x.restore();
    } else if (o.split) {   // contested camp: owner / attacker split on the diagonal
      x.save(); x.clip(fr); x.fillStyle = col; x.fillRect(0, 0, 24, 16); x.fillStyle = color(o.split);
      x.beginPath(); x.moveTo(24, 0); x.lineTo(24, 16); x.lineTo(0, 16); x.closePath(); x.fill();
      x.strokeStyle = "#0b0a08"; x.lineWidth = 1.6 / sc; x.beginPath(); x.moveTo(24, 0); x.lineTo(0, 16); x.stroke(); x.restore();
    } else { x.fillStyle = col; x.fill(fr); }
    if (!mut && o.icon !== "inst") { x.strokeStyle = ink(col); x.lineWidth = 1.3 / sc; x.stroke(new Path2D(U[o.icon.toUpperCase()])); }
    x.strokeStyle = "#0b0a08"; x.lineWidth = 1.6 / sc; if (o.dashed) x.setLineDash([3 / sc, 2 / sc]); x.stroke(fr); x.setLineDash([]);
    if (o.icon === "inst") { const ib = new Path2D(U.INST); x.fillStyle = o.ex ? color(o.ex) : col; x.fill(ib); x.lineWidth = 1.2 / sc; x.stroke(ib); }
    if (o.raid || o.split) { x.strokeStyle = "#ff5a3c"; x.lineWidth = 1.5 / sc; x.strokeRect(-2 / sc, -2 / sc, 24 + 4 / sc, 16 + 4 / sc); }
    s = { c: cv, cw, ch, ax: P + w / 2, ay: P + iH + h / 2, iH }; SPR.set(k, s); return s;
  }

  /* ---------------- A5. small canvas helpers: echelon, text, movement staff ---------------- */
  function txt(x, s, X, Y, font, fill, align, halo) {
    x.font = font; x.textAlign = align; x.textBaseline = "middle";
    if (halo) { x.lineJoin = "round"; x.lineWidth = halo; x.strokeStyle = "#0b0a08"; x.strokeText(s, X, Y); }
    x.fillStyle = fill; x.fillText(s, X, Y);
  }
  function echelon2d(x, X, Y, e, tf) {   // APP-6 echelon amplifier centred above the frame; Y = bottom of the marks
    x.lineCap = "round";
    for (const halo of [true, false]) {
      x.strokeStyle = x.fillStyle = halo ? "#0b0a08" : "#F2EAD3"; x.lineWidth = halo ? 3.2 : 1.4;
      x.beginPath();
      if (e === 1) { x.moveTo(X + 2.4, Y - 3); x.arc(X, Y - 3, 2.4, 0, 2 * Math.PI); x.moveTo(X - 3.4, Y + 0.4); x.lineTo(X + 3.4, Y - 6.4); x.stroke(); }
      else if (e <= 4) { const k = e - 1; for (let i = 0; i < k; i++) { const cx = X + (i - (k - 1) / 2) * 5; x.moveTo(cx + 1.7, Y - 3); x.arc(cx, Y - 3, 1.7, 0, 2 * Math.PI); } if (halo) x.stroke(); x.fill(); }
      else { const k = e - 4; for (let i = 0; i < k; i++) { const cx = X + (i - (k - 1) / 2) * 4; x.moveTo(cx, Y); x.lineTo(cx, Y - 6); } x.stroke(); }
      if (tf) { x.beginPath(); x.moveTo(X - 9, Y + 1); x.lineTo(X - 9, Y - 9); x.lineTo(X + 9, Y - 9); x.lineTo(X + 9, Y + 1); x.stroke(); }   // task-force bracket = aggregate
    }
  }
  function staff(x, X, Y, w, h, hdg, col) {   // direction of movement: arrow leaving the frame edge along the heading
    const c = Math.cos(hdg), sn = Math.sin(hdg), t = Math.min(Math.abs(c) > 1e-6 ? (w / 2 + 2) / Math.abs(c) : 1e9, Math.abs(sn) > 1e-6 ? (h / 2 + 2) / Math.abs(sn) : 1e9);
    const sx = X + c * t, sy = Y + sn * t, ex = sx + c * 12, ey = sy + sn * 12, hl = 5;
    for (const [lw, k] of [[3.6, "#0b0a08"], [1.8, col]]) { x.lineWidth = lw; x.strokeStyle = k; x.beginPath(); x.moveTo(sx, sy); x.lineTo(ex, ey); x.stroke(); }
    x.fillStyle = col; x.strokeStyle = "#0b0a08"; x.lineWidth = 1; x.beginPath();
    x.moveTo(ex + c * hl, ey + sn * hl); x.lineTo(ex + Math.cos(hdg + 2.5) * hl, ey + Math.sin(hdg + 2.5) * hl); x.lineTo(ex + Math.cos(hdg - 2.5) * hl, ey + Math.sin(hdg - 2.5) * hl);
    x.closePath(); x.fill(); x.stroke();
  }

  /* ---------------- A6. garrisons: settled squads inside a camp their own faction holds fold into that camp ---------------- */
  function garrisonMap(rows) {
    const sig = campSig();
    if (W._uG && W._uG.rows === rows && W._uG.sig === sig) return W._uG;
    const own = W.camps.filter((c) => c.kind !== "mutant" && c.st && holds(c.st)), cg = grid(own, m2px(180), (c) => c.u, (c) => c.v);
    const of = new Map(), byCamp = new Map();
    for (const r of rows) {
      if (r.mut || !r.settled) continue;
      let best = null, bd = 1e9;
      cg.each(r.u, r.v, m2px(180), (c, d) => { if (c.st.owner === r.fac && d <= m2px(rOcc(c)) && d < bd) { bd = d; best = c; } });
      if (!best) continue;
      of.set(r.id, best);
      const g = byCamp.get(best.id) || byCamp.set(best.id, { c: best, n: 0, sq: [] }).get(best.id);
      g.n += r.n; g.sq.push(r);
    }
    return (W._uG = { rows, sig, of, byCamp });
  }
  // Zone Wanderers live groups carry dest {u, v, near} (home, live game only). Joined to Black Box rows by named[].id.
  function liveDest() {
    const m = new Map(); if (feedMode() !== "live") return m;
    for (const g of (W.live && W.live.groups) || []) if (g.dest && g.dest.u != null) m.set(String(g.id), g.dest);
    return m;
  }

  /* ---------------- A7. selection: zoom tiers, priorities, screen-space declutter ----------------
     tier 0 THEATRE   z < z0+1 : held bases (garrison counter), capture marches, moving forces, squads in contact
     tier 1 OPERATIONAL z0+1..2: + hubs, task-force aggregates of field squads (per faction, 400 m cell, >= 8 men)
     tier 2 TACTICAL  z0+2..3 : + every occupied camp, individual field squads with 3+ men, all reduced / named
     tier 3 DETAIL    >= z0+3 : + every human squad, mutant packs, role icons, callsigns (the tour runs here, z0+3) */
  /* v7: selection runs over the whole Zone in world pixels (map.project at this zoom) and is cached per zoom + data
     revision, so panning only re-blits the same counters at new screen positions. Winners of the last selection at the
     same zoom keep a priority bonus, so a live poll does not reshuffle the stack either. */
  function selectUnits(m) {
    const zA = m.getZoom(), z = zA - baseZ(), tier = z < 1 ? 0 : z < 2 ? 1 : z < 3 ? 2 : 3, ph = isPhone();
    const { rows, src } = thRows(), live = src === "live", gm = garrisonMap(rows), T = now();
    const inV = () => true;
    const P = (dataObj() || {}).player, fogR = W.layers.fog && live && P && P.u != null ? m2px(UNIT.FOG_M) : 0;
    const ck = [plan().rev, zA.toFixed(2), ph, rows.length, W.sq && W.sq.rev, (dataObj() || {}).generated, W.battles.length, W.forceList && W.forceList.length, W.layers.fog,
      fogR && P ? Math.round(P.u / m2px(50)) + "," + Math.round(P.v / m2px(50)) : "", feedMode(), Math.round(m.getSize().x / 50), Math.round(m.getSize().y / 50)].join("|");
    if (W._uSelC && W._uSelC.ck === ck && W._uSelC.rows === rows) return W._uSelC.sel;
    const fogged = (u, v) => fogR > 0 && hyp(u, v, P.u, P.v) < fogR;
    const hotG = grid(W.battles.filter((b) => b.state === "active"), m2px(UNIT.HOT_M), (b) => b.u, (b) => b.v);
    const force = new Map((W.forceList || []).map((f) => [f.id, f])), dest = liveDest();
    const age = live ? 0 : Math.max(0, T - (src === "snapshot" ? W.sqT : dataTime()));
    const alpha = live ? 1 : clamp(1 - age / (12 * 3600), 0.5, 0.9);         // last-known positions fade over 12 h
    const cand = [];
    for (const g of gm.byCamp.values()) {
      const k = g.c.kind, st = g.c.st;
      if ((tier === 0 && k !== "base" && !st.underAttack) || (tier === 1 && k === "camp" && !st.underAttack)) continue;
      if (!inV(g.c.u, g.c.v) || fogged(g.c.u, g.c.v)) continue;
      cand.push({ t: "gar", u: g.c.u, v: g.c.v, fac: st.owner, n: g.n, g, camp: g.c,
        prio: 3000 + g.n + (k === "base" ? 500 : 0) + (st.underAttack || st.state === "CONTESTED" ? 7000 : 0) });
    }
    const form = new Map(), cell = m2px(UNIT.FORM_M);
    for (const r of rows) {
      if (gm.of.has(r.id) || !inV(r.u, r.v) || fogged(r.u, r.v)) continue;
      if (r.mut && tier < 3) continue;
      let hot = false; hotG.each(r.u, r.v, m2px(UNIT.HOT_M), () => { hot = true; });
      const f = force.get(r.id), ds = r.named ? dest.get(String(r.named.id)) : null, key = !!(r.raid || f || hot);
      if (tier === 0 && !key) continue;
      if (tier === 1 && !key) {
        const k = r.fac + "|" + Math.floor(r.u / cell) + "," + Math.floor(r.v / cell), w = Math.max(1, r.n);
        const a = form.get(k) || form.set(k, { t: "tf", fac: r.fac, n: 0, w: 0, u: 0, v: 0, sq: [] }).get(k);
        a.n += r.n; a.w += w; a.u += r.u * w; a.v += r.v * w; a.sq.push(r); continue;
      }
      if (tier === 2 && !key && r.n < 3 && !r.loss && !r.named) continue;
      const hdg = f && f.hdg != null ? f.hdg : ds ? Math.atan2(ds.v - r.v, ds.u - r.u) : r.raidCamp ? Math.atan2(r.raidCamp.v - r.v, r.raidCamp.u - r.u) : null;
      cand.push({ t: "sq", u: r.u, v: r.v, fac: r.fac, n: r.n, r, hdg, dest: ds, hot,
        prio: (r.raid ? 1e4 : 0) + (hot ? 8000 : 0) + (f ? 6000 : 0) + (r.loss ? 4000 : 0) + (r.named ? 2000 : 0) - (r.mut ? 500 : 0) + r.n });
    }
    for (const a of form.values()) if (a.n >= UNIT.FORM_MIN) { a.u /= a.w; a.v /= a.w; a.prio = 1000 + a.n; cand.push(a); }
    const uid = (d) => d.t === "gar" ? "g" + d.camp.id : d.t === "tf" ? "t" + d.fac + Math.round(d.u) + "," + Math.round(d.v) : "s" + d.r.id;
    const prevWin = W._uSelC && W._uSelC.zA === zA ? W._uSelC.win : new Set();
    for (const d of cand) { d.uid = uid(d); if (prevWin.has(d.uid)) d.prio += 2500; }
    cand.sort((a, b) => b.prio - a.prio || (a.uid < b.uid ? -1 : 1));
    // declutter in WORLD pixels: one counter per world-anchored cell, best priority wins, losers add to its "+k" badge.
    // Labels placed by the stable plan block their cells, so counters never cover a tag. The per-view cap becomes a
    // world-anchored budget: at most 2 counters per coarse cell sized so a full view holds about CAP of them.
    const cs = ph ? UNIT.CELL_PHONE : UNIT.CELL_DESK, cap = ph ? UNIT.CAP_PHONE : UNIT.CAP_DESK, occ = new Map(), out = [], bud = new Map();
    const sz = m.getSize(), bc = Math.sqrt(2 * sz.x * sz.y / cap);
    const key = (px, py) => Math.floor(px / cs) * 100003 + Math.floor(py / cs);
    for (const b of PLAN.boxes) if (b.cat !== "bl") for (let x = b[0]; x <= b[2] + cs - 1; x += cs) for (let y = b[1]; y <= b[3] + cs - 1; y += cs) occ.set(key(Math.min(x, b[2]), Math.min(y, b[3])), null);
    for (const d of cand) {
      const p = m.project(LLf(d.u, d.v), zA), k = key(p.x, p.y);
      if (occ.has(k)) { const w = occ.get(k); if (w) { w.stack = (w.stack || 0) + 1; w.stackN = (w.stackN || 0) + d.n; } continue; }
      const bk = Math.floor(p.x / bc) * 100003 + Math.floor(p.y / bc), bn = bud.get(bk) || 0;
      if (bn >= 2) { occ.set(k, null); continue; }
      bud.set(bk, bn + 1); d.wx = p.x; d.wy = p.y; d.stack = 0; occ.set(k, d); out.push(d);
    }
    W._uGar = new Set(out.filter((d) => d.t === "gar").map((d) => d.camp.id));
    const sel = { out, tier, alpha, live, src, m };
    W._uSelC = { ck, rows, sel, zA, win: new Set(out.map((d) => d.uid)) };
    return sel;
  }

  /* ---------------- A8. draw ---------------- */
  function drawUnits(x, sel, ox, oy) {
    const lab = W.layers.unitlabels;
    for (const d of sel.out) {
      const X = Math.round(d.px + ox), Y = Math.round(d.py + oy), r = d.r;
      const w = d.t === "tf" ? 30 : d.t === "gar" ? (d.camp.kind === "base" ? 28 : 24) : sel.tier >= 3 ? 24 : 21, h = w * 2 / 3;
      const st = d.camp && d.camp.st, contested = !!(st && (st.state === "CONTESTED" || st.underAttack));
      const s = sprite({ fac: d.fac, icon: d.t === "gar" ? "inst" : d.t === "tf" ? "inf" : unitIcon(r), w, dashed: !sel.live,
        raid: !!(r && r.raid), split: contested && st.vs && st.vs !== "?" ? name(st.vs) : "", ex: st && st.observedDiffers && d.camp.owner0 !== st.owner ? d.camp.owner0 : "" });
      if (d.dest && sel.tier >= 2) {   // Zone Wanderers destination: dashed route + place name
        const q = sel.m.latLngToContainerPoint(LLf(d.dest.u, d.dest.v)), qx = q.x + ox, qy = q.y + oy;
        x.setLineDash([4, 4]); x.lineWidth = 1.6; x.strokeStyle = color(d.fac); x.beginPath(); x.moveTo(X, Y); x.lineTo(qx, qy); x.stroke(); x.setLineDash([]);
        if (lab && d.dest.near) txt(x, "→ " + d.dest.near.name, qx + 4, qy, "700 10px system-ui", color(d.fac), "left", 3);
      }
      x.globalAlpha = sel.alpha; x.drawImage(s.c, X - s.ax, Y - s.ay, s.cw, s.ch); x.globalAlpha = 1;
      if (d.t === "gar") txt(x, String(d.n), X, Y + 0.5, "800 " + Math.round(h * 0.62) + "px system-ui", "#F2EAD3", "center", 2.5);
      else {
        echelon2d(x, X, Y - h / 2 - 3, echelon(d.n), d.t === "tf");
        if (lab && sel.tier >= 1) { const lost = r && r.loss; txt(x, lost ? d.n + "/" + lost.of : String(d.n), X + w / 2 + 3, Y + 1, "800 10px system-ui", lost ? "#ff9a6a" : "#F2EAD3", "left", 3); }
      }
      if (r && r.loss && r.loss.of) {   // strength bar: cream = left, red = lost
        const f = clamp(d.n / r.loss.of, 0, 1), y0 = Y + h / 2 + 3;
        x.fillStyle = "#0b0a08"; x.fillRect(X - w / 2 - 1, y0 - 1, w + 2, 5); x.fillStyle = "#E8D9A8"; x.fillRect(X - w / 2, y0, w * f, 3); x.fillStyle = "#ff5a3c"; x.fillRect(X - w / 2 + w * f, y0, w * (1 - f), 3);
      }
      if (d.stack) txt(x, "+" + d.stack, X + w / 2 + 2, Y - h / 2 - 3, "800 9px system-ui", "#E8D9A8", "left", 3);
      if (d.hdg != null) staff(x, X, Y, w, h, d.hdg, color(d.fac));
      if (lab && sel.tier >= 3 && r && r.named) {
        const tag = String(r.named.callsign || "").split(" ").pop(), star = r.named.tier && r.named.tier !== "Rookie" ? "★" : "";
        txt(x, star + tag, X - w / 2 - 3, Y + h / 2 - 2, "700 9px system-ui", "#E8D9A8", "right", 3);
      }
      if (lab && sel.tier >= 3 && d.t === "sq" && !r.mut) txt(x, ABBR[d.fac] || "", X + w / 2 + 3, Y + 11, "700 8.5px system-ui", "#cfc6a8", "left", 2.5);   // APP-6 field: higher formation, lower right
    }
  }

  /* ---------------- v7. STABLE LABEL PLAN ----------------
     Every text label on the war map (front labels as fixed obstacles, threat tags, camp state tags, assault chips,
     POI glyphs + labels, base labels; unit counters after them) is placed ONCE per zoom level and data change, in
     world pixels (map.project at the current zoom) over the whole Zone, not just the view. A pan therefore never
     changes who gets a label or where it sits; only zoom-end or new data replans, and labels that were shown keep a
     priority bonus so a poll does not reshuffle them. Per-view density caps are world-anchored budget cells (a
     fraction of the view size), so they do not slide with the view either. One shared collision index across all
     layers stops UNDER ATTACK / CONTESTED / threat tags / chips from stacking on each other. */
  const PLAN = { lk: "", cs: "", refs: [], rev: 0, z: null, show: new Map(), boxes: [], ms: 0, n: 0 };
  const PL_RANK = 1e6, PL_STICK = 2e5;
  const estW = (s, px) => Math.round(String(s).length * px * 0.6 + 12);   // bold system-ui ~0.6 em per glyph + padding
  const stripTags = (h) => String(h).replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "x");
  function campTag(c, st) {   // the one state tag a camp marker can carry (text decided here, shown only if the plan places it)
    if (st.underAttack) return { k: "atk", t: "UNDER ATTACK" };
    if (st.state === "VACANT" && !st.vacGuess) { const left = VACANT_S - (now() - (st.vacantSince || now())); return { k: "vac", t: "VACANT" + (left > 0 ? " " + mmss(left) : "") }; }
    if (st.state === "CONTESTED") return { k: "con", t: "CONTESTED" };
    if (st.threat && !(st.th && st.th.lvl && W.layers.threat)) return { k: "thr", t: `THREATENED · ${st.threat.by} ×${st.threat.n}` };
    return null;
  }
  const campSize = (c) => c.kind === "base" ? 16 : c.kind === "hub" ? 9 : 12;
  function planBudget(ph, sz, max) {   // view split into cols x rows world-anchored cells, n labels each ≈ max per view
    const cols = ph ? 2 : 3, rows = 3;
    return { w: sz.x / cols, h: sz.y / rows, n: Math.max(1, Math.ceil(max / (cols * rows))) };
  }
  function plan(force) {
    const m = M(); if (!m || !m._loaded) return PLAN;
    const z = m.getZoom(), ph = isPhone(), sz = m.getSize(), z0 = baseZ();
    const lk = [z.toFixed(2), ph ? 1 : 0, Math.round(sz.x / 50), Math.round(sz.y / 50), JSON.stringify(W.layers), W.replayT || 0].join("|");
    const refs = [W.thList, W.replayTh, W.flips, W.captures, W.battles, W.fronts, W.replayStates, W.sq], cs = campSig();
    if (!force && lk === PLAN.lk && cs === PLAN.cs && refs.every((r, i) => r === PLAN.refs[i])) return PLAN;
    const t0 = performance.now(), sameZ = PLAN.lk.split("|").slice(0, 4).join() === lk.split("|").slice(0, 4).join(), prev = sameZ ? PLAN.show : new Map();
    const C = 64, idx = new Map(), boxes = [], show = new Map(), bud = new Map(), cand = [];
    const cells = (b, f) => { for (let i = Math.floor(b[0] / C); i <= Math.floor(b[2] / C); i++) for (let j = Math.floor(b[1] / C); j <= Math.floor(b[3] / C); j++) f(i * 100003 + j); };
    const hit = (b) => { let h = false; cells(b, (k) => { if (!h) for (const q of idx.get(k) || []) if (q[0] < b[2] && b[0] < q[2] && q[1] < b[3] && b[1] < q[3]) { h = true; break; } }); return h; };
    const add = (b) => { boxes.push(b); cells(b, (k) => { const a = idx.get(k); if (a) a.push(b); else idx.set(k, [b]); }); };
    const P = (u, v) => m.project(LLf(u, v), z);
    // 1. front labels: fixed obstacles, drawn exactly as before by drawLines (front look unchanged)
    if (W.layers.fronts) { const zi = z >= z0 + 1.5;
      W.fronts.forEach((f, i) => { if (!(f.lenM >= 500 && f.mid && (zi || f.battles.some((b) => b.state === "active") || i < 5))) return;
        const p = P(f.mid[0], f.mid[1]), w = estW(`${f.a} x ${f.b}${f.gain ? " > " + f.gain : ""}`, 10.5); add([p.x - w / 2, p.y - 24, p.x + w / 2, p.y - 7]); }); }
    const states = W.replayStates, stOf = (c, i) => states ? Object.assign({}, c.st, states[i], { underAttack: false }) : c.st;
    // 2. threat tags (under the ring)
    const list = W.replayT ? (W.replayTh || []) : (W.thList || []), thB = planBudget(ph, sz, ph ? 8 : 24);
    if (W.layers.threat) for (const x of list) {
      if (x.lvl < 1 || (x.lvl === 1 && z < z0 + 1 && x.tier === "inferred")) continue;
      const p = P(x.c.u, x.c.v), r = Math.round(clamp(16 + 5 * Math.sqrt(x.raw), 18, 58)), atk = !!(x.c.st && x.c.st.underAttack && !W.replayT);
      const w = estW(stripTags(thTagHtml(x, ph, atk)), 9.5);
      cand.push({ id: "th:" + x.c.id, b: [p.x - w / 2, p.y + r / 2 + 3, p.x + w / 2, p.y + r / 2 + 18], pr: 8 * PL_RANK + x.lvl * 1e4 + (x.s || 0), bud: thB, cat: "th", p });
    }
    // 3. camp state tags (under the camp dot); UNDER ATTACK outranks assault chips, the rest rank below them
    if (W.layers.camps) { const ctB = planBudget(ph, sz, ph ? 10 : 30);
      W.camps.forEach((c, i) => { if (c.kind === "mutant") return; const st = stOf(c, i); if (!campVisible(c, st, z, z0)) return;
        const tg = campTag(c, st); if (!tg) return; const p = P(c.u, c.v), s = campSize(c), w = estW(tg.t, 9.5);
        cand.push({ id: "ct:" + c.id, b: [p.x - w / 2, p.y + s / 2 + 2, p.x + w / 2, p.y + s / 2 + 16], pr: (tg.k === "atk" ? 7 : 5) * PL_RANK + (tg.k === "con" ? 300 : tg.k === "vac" ? 200 : 100) + (c.kind === "base" ? 50 : 0), bud: ctB, cat: "ct", dep: "!th:" + c.id, p }); }); }
    // 4. assault chips (above the attacker)
    if (W.layers.assaults && !W.replayT) { const aB = planBudget(ph, sz, SYM.assault.max[ph ? "phone" : "desk"]);
      for (const a of opsAssaults()) { const p = P(a.u, a.v), w = estW(`${SYM.assault.label[a.ph]} · ${abbr(a.fac)} ×${a.n} → ${abbr(a.owner)}`, 9.5);
        cand.push({ id: "as:" + a.id, b: [p.x - w / 2, p.y - 35, p.x + w / 2, p.y - 21], pr: 6 * PL_RANK + ({ assault: 3, closing: 2, march: 1 }[a.ph] || 0) * 1e3 + a.n, bud: aB, cat: "as", p }); } }
    // 5. POI glyph (required) + label (optional, zoomed in); contested / under-attack camps are already tagged on the camp itself
    if (W.layers.poi && !W.replayT) { const pB = planBudget(ph, sz, SYM.poi.max[ph ? "phone" : "desk"]);
      for (const q of opsPois()) { if (q.noDraw || (q.k === "lair" && z < z0 + 1) || (q.k === "contested" && W.layers.camps)) continue;
        const p = P(q.u, q.v), pr = 4 * PL_RANK + Math.min(9e4, q.s * 10);
        cand.push({ id: "pg:" + q.id, b: [p.x - 9, p.y - 9, p.x + 9, p.y + 9], pr, bud: pB, cat: "pg", p });
        if (z >= z0 + 1.5) cand.push({ id: "pt:" + q.id, b: [p.x + 10, p.y - 8, p.x + 10 + estW(SYM.poi[q.k][2], 9), p.y + 8], pr: pr - 1, dep: "pg:" + q.id, cat: "pt", p }); } }
    // 6. base labels (holder + garrison men, under the camp)
    if (W.layers.bases && W.layers.camps && !W.replayT && z >= z0 + SYM.base.minZoomBase) { const bB = planBudget(ph, sz, SYM.base.max[ph ? "phone" : "desk"]);
      for (const c of W.camps) { if (c.kind === "mutant" || !c.st || !holds(c.st) || !(c.kind === "base" || z >= z0 + SYM.base.minZoomCamp)) continue;
        const g = garrison(c), t = abbr(c.st.owner) + (g ? " " + g : ""), w = 8 + t.length * 7, p = P(c.u, c.v);
        cand.push({ id: "bl:" + c.id, b: [p.x - w / 2, p.y + 8, p.x + w / 2, p.y + 22], pr: 3 * PL_RANK + (c.kind === "base" ? 1e4 : 0) + g, bud: bB, cat: "bl", t, p }); } }
    for (const d of cand) d.k = d.pr + (prev.has(d.id) ? PL_STICK : 0);
    cand.sort((a, b) => b.k - a.k || (a.id < b.id ? -1 : 1));
    for (const d of cand) {
      if (d.dep) { if (d.dep[0] === "!" ? show.has(d.dep.slice(1)) : !show.has(d.dep)) continue; }
      if (hit(d.b)) continue;
      if (d.bud) { const k = d.cat + Math.floor(d.p.x / d.bud.w) + "," + Math.floor(d.p.y / d.bud.h), n = bud.get(k) || 0; if (n >= d.bud.n) continue; bud.set(k, n + 1); }
      d.b.cat = d.cat; add(d.b); show.set(d.id, d.t || true);
    }
    Object.assign(PLAN, { lk, cs, refs, z, show, boxes, rev: PLAN.rev + 1, n: cand.length, ms: Math.round(performance.now() - t0) });
    W.perf.planMs = PLAN.ms; return PLAN;
  }
  // a layer pre-draws the view plus 35 % of a view of margin (100 % in a tour, plus the glide target), so pans inside it cost nothing;
  // the margin is kept small on purpose: every DOM marker is its own compositing layer in Chrome (Leaflet translate3d)
  W._cov = {};
  function coverB(m) { const b = m.getBounds().pad(TOUR.on ? 1.0 : 0.35); if (W._goal) b.extend(W._goal); return b; }
  function covered(name) { const c = W._cov[name], m = M(); return !!(c && c.lk === PLAN.lk && c.b.contains(m.getBounds()) && (!W._goal || c.b.contains(W._goal))); }
  function setCover(name, b) { W._cov[name] = { b, lk: PLAN.lk }; }
  function ensureCover() {   // moveend / before a tour glide: redraw only the layers whose pre-drawn area no longer covers the view
    if (!W.on) return; const m = M(); if (!m._loaded) return; plan();
    if (!covered("camps")) drawCamps(W.replayStates);
    if (!covered("th")) drawThreat();
    drawOps();
  }
  function userMoving() { const m = M(); return !!(W._glide || m && ((m.dragging && m.dragging._draggable && m.dragging._draggable._moving) || (m._panAnim && m._panAnim._inProgress) || m._flyToFrame || m._animatingZoom)); }
  function grayMix(hex, a) {   // CSS grayscale(a) baked into the colour (a filter on hundreds of markers is a paint layer each)
    const h = String(hex || "").replace("#", ""); if (h.length !== 6) return hex;
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16), l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const f = (x) => Math.round(x + (l - x) * a).toString(16).padStart(2, "0");
    return "#" + f(r) + f(g) + f(b);
  }

  /* ---------------- A9. the layer: one canvas in pane warUnits, pre-drawn margin, no DOM per unit ---------------- */
  const UnitCanvas = L.Layer.extend({
    onAdd(m) {
      this._m = m; this._c = L.DomUtil.create("canvas", "wm-units", m.getPane("warUnits"));
      m.on("zoomstart", this._hide, this).on("moveend zoomend resize", this.redrawSoon, this).on("move", this._drift, this); this.redrawSoon();
    },
    onRemove(m) {
      m.off("zoomstart", this._hide, this).off("moveend zoomend resize", this.redrawSoon, this).off("move", this._drift, this);
      L.DomUtil.remove(this._c); this._m = null; W._uDrawn = null; W._uGar = new Set(); W._uKey = null;
    },
    _hide() { this._c.style.visibility = "hidden"; },
    redrawSoon() { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.redraw(true); }); },
    // a continuous front sweep may never fire moveend: redraw once 60 % of the margin is used, at most every 300 ms
    _drift() {
      if (!this._lp0) return; const p = this._m.containerPointToLayerPoint([0, 0]);
      if ((Math.abs(p.x - this._lp0.x) > this._mx * 0.6 || Math.abs(p.y - this._lp0.y) > this._my * 0.6) && performance.now() - (this._tLast || 0) > 120) this.redrawSoon();
    },
    redraw(viewChanged, glideOff) {   // glideOff (v8): the glide's start view sits at this container offset; cover it too
      const m = this._m; if (!m || !m._loaded) return;
      if (!W.layers.units || W.replayT) { this._c.style.visibility = "hidden"; W._uDrawn = []; return; }   // squads are not stored for replay
      // poll path: skip when nothing the layer reads has changed (snapshot mode then costs nothing)
      const k = [W.sq && W.sq.rev, (dataObj() || {}).generated, W.battles.filter((b) => b.state === "active").length, W.thList && W.thList.length, W._sig, W.layers.fog, W.layers.unitlabels].join("|");
      if (!viewChanged && k === W._uKey) return; W._uKey = k;
      const t0 = performance.now(), ph = isPhone(), pad = ph ? UNIT.PAD_PHONE : UNIT.PAD_DESK, sz = m.getSize();
      const mx = Math.round(sz.x * pad), my = Math.round(sz.y * pad), dpr = Math.min(window.devicePixelRatio || 1, ph ? UNIT.DPR_PHONE : UNIT.DPR_DESK), c = this._c;
      let x0 = -mx, y0 = -my, x1 = sz.x + mx, y1 = sz.y + my;
      if (glideOff && Math.max(x1, glideOff.x + x1) - Math.min(x0, glideOff.x + x0) <= 8192 / dpr && Math.max(y1, glideOff.y + y1) - Math.min(y0, glideOff.y + y0) <= 8192 / dpr) {
        x0 = Math.min(x0, glideOff.x + x0); y0 = Math.min(y0, glideOff.y + y0); x1 = Math.max(x1, glideOff.x + x1); y1 = Math.max(y1, glideOff.y + y1);
      }
      const cw = Math.round(x1 - x0), ch = Math.round(y1 - y0);
      if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) { c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr); c.style.width = cw + "px"; c.style.height = ch + "px"; }
      L.DomUtil.setPosition(c, m.containerPointToLayerPoint([x0, y0]));
      this._lp0 = m.containerPointToLayerPoint([0, 0]); this._mx = mx; this._my = my;
      const x = c.getContext("2d"); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, cw, ch);
      // v7: the selection is cached (world px); here we only convert to canvas px and blit the counters in this canvas
      const sel = selectUnits(m), po = m.getPixelOrigin(), cp = m.containerPointToLayerPoint([x0, y0]), vis = [];
      for (const d of sel.out) { const X = d.wx - po.x - cp.x, Y = d.wy - po.y - cp.y; if (X < -40 || Y < -40 || X > cw + 40 || Y > ch + 40) continue; d.px = X + x0; d.py = Y + y0; vis.push(d); }
      const vsel = Object.assign({}, sel, { out: vis }); drawUnits(x, vsel, -x0, -y0);
      W._uDrawn = vis; W._uSel = vsel; c.style.visibility = "";
      this._tLast = performance.now(); W.perf.unitsMs = Math.round(this._tLast - t0);
      const gk = [...W._uGar].join(); if (gk !== W._uGarK) { W._uGarK = gk; drawCamps(W.replayStates); }   // hide camp dots under counters
    }
  });

  /* ---------------- A10. tap -> popup (the canvas is not interactive; hit-test the drawn list) ---------------- */
  function unitAt(cp) {
    const L0 = W.unitLayer && W.unitLayer._lp0; if (!W._uDrawn || !L0) return null;
    const n0 = M().containerPointToLayerPoint([0, 0]), sx = n0.x - L0.x, sy = n0.y - L0.y; let best = null, bd = 18 * 18;
    for (const d of W._uDrawn) { const dx = d.px - sx - cp.x, dy = d.py - sy - cp.y, q = dx * dx + dy * dy; if (q < bd) { bd = q; best = d; } }
    return best;
  }
  function unitPopup(d) {
    const sel = W._uSel || {}, when = sel.live ? "live" : sel.src === "tracker" ? "Zone Wanderers tracker" : "last seen " + etTime(W.sqT) + " (" + ago(now() - W.sqT) + " ago)";
    const foot = (u, v, region, id) => `<br><span class="wm-dim">${esc(region || "")} · ${gridRef(u, v)} · ${when}${id ? " · " + esc(id) : ""}</span>`;
    if (d.t === "gar") {
      const c = d.camp, st = c.st;
      return `${unitSVG(d.fac, "inst", d.n, { ex: st.observedDiffers ? c.owner0 : "" })} <b>${esc(c.name || c.region || "Camp")}</b> garrison<br>` +
        `<b style="color:${color(d.fac)}">${esc(d.fac)}</b> ${d.n} men in ${d.g.sq.length} squad${d.g.sq.length > 1 ? "s" : ""}${st.observedDiffers ? ` · taken from <span style="color:${color(c.owner0)}">${esc(c.owner0)}</span>` : ""}` +
        d.g.sq.slice(0, 6).map((r) => `<br>${r.n} · ${esc(r.roles || "")}${r.loss ? ` · <span style="color:#ff9a6a">lost ${r.loss.lost} of ${r.loss.of}</span>` : ""}`).join("") + foot(c.u, c.v, c.region);
    }
    if (d.t === "tf") return `${unitSVG(d.fac, "inf", d.n, { tf: 1 })} <b style="color:${color(d.fac)}">${esc(d.fac)}</b> ${d.n} men in ${d.sq.length} squads (${ECH_NAME[echelon(d.n)]}-size group, aggregated at this zoom)` +
      d.sq.sort((a, b) => b.n - a.n).slice(0, 6).map((r) => `<br>${r.n} · ${esc(r.act || r.status || "")} · ${esc(r.roles || "")}`).join("") + foot(d.u, d.v, d.sq[0].region);
    const r = d.r, actLine = r.actD ? `${esc(r.act)} <span class="wm-dim">(${esc(r.src || "")}: ${esc(r.actD)})</span>` : esc(r.act || "");
    return `${unitSVG(r.fac, unitIcon(r), r.n, { raid: !!r.raid, dashed: !sel.live })} <b style="color:${color(r.fac)}">${esc(r.mut ? r.kind || "Mutants" : r.fac)}</b> ${r.n} ${r.mut ? "" : "men · " + ECH_NAME[echelon(r.n)]}` +
      (r.named ? `<br>${esc(r.named.callsign)} · ${esc(r.named.tier || "")}${r.named.battles ? " · " + r.named.battles + " battles, " + r.named.kills + " kills" : ""}` : "") +
      (r.roles ? `<br>${esc(r.roles)}` : "") + `<br>${actLine}` +
      (r.raid ? `<br><b style="color:#ff5a3c">Capture march (${esc(r.raid.mode)})</b> on a ${esc(r.raid.target)} camp${r.raidCamp ? " → " + esc(r.raidCamp.name || r.raidCamp.region || "camp") : ""}` : "") +
      (d.dest && d.dest.near ? `<br>Heading for ${esc(d.dest.near.name)}` : d.hdg != null ? "" : r.moving ? `<br><span class="wm-dim">moving, heading unknown (one snapshot)</span>` : "") +
      foot(r.u, r.v, r.region, r.id);
  }

  /* ---------------- A11. assault arrows: APP-6 axis-of-advance polygons for threat links ----------------
     main attack (primary link) = filled arrow in the attacker's colour; supporting (w >= 0.3) = open outline.
     phase march = dashed outline + light fill (anticipated), closing = solid, assault = solid + red edge. */
  function trimEnd(pts, cut) {   // drop `cut` (data px) of length from the end of a polyline
    const out = pts.slice(); let rem = cut;
    while (out.length > 1 && rem > 0) {
      const a = out[out.length - 2], b = out[out.length - 1], d = dpx(a, b);
      if (d > rem) { const t = (d - rem) / d; out[out.length - 1] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; rem = 0; } else { out.pop(); rem -= d; }
    }
    return out;
  }
  function arrowPoly(pts, wTail, wBody, headL, headW) {   // pts tail -> tip in data px; widths in data px
    const body = trimEnd(pts, headL), n = body.length, Lb = lenCells(body) || 1e-9, left = [], right = [];
    if (n < 2) return [];
    let acc = 0;
    for (let i = 0; i < n; i++) {
      if (i) acc += dpx(body[i], body[i - 1]);
      const a = body[Math.max(0, i - 1)], b = body[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], dl = Math.hypot(dx, dy) || 1;
      const hw = (wTail + (wBody - wTail) * (acc / Lb)) / 2;
      left.push([body[i][0] - dy / dl * hw, body[i][1] + dx / dl * hw]); right.push([body[i][0] + dy / dl * hw, body[i][1] - dx / dl * hw]);
    }
    const e = body[n - 1], tip = pts[pts.length - 1], dx = tip[0] - e[0], dy = tip[1] - e[1], dl = Math.hypot(dx, dy) || 1, hx = -dy / dl * headW / 2, hy = dx / dl * headW / 2;
    return left.concat([[e[0] + hx, e[1] + hy], tip, [e[0] - hx, e[1] - hy]], right.reverse());
  }
  const PH_FILL = { march: 0.35, closing: 0.72, assault: 0.9 };
  // one link -> one polygon, added to G.thlinks (SVG renderer rnd(), pane warLines). Called from drawThreat's link loop.
  function drawAssaultArrow(m, x, l, pts, grp) {
    grp = grp || G.thlinks;
    const per = Math.pow(2, m.getZoom()) * ((typeof S !== "undefined" && S.scale) || 1), px2u = (p) => p / per;   // screen px -> data px
    const ringR = clamp(16 + 5 * Math.sqrt(x.raw), 18, 58) / 2 + 3, body = trimEnd(pts, px2u(ringR));
    const w0 = clamp(3 + Math.sqrt(l.n) * 1.8, 4, 12) * (l.primary ? 1 : 0.65), col = color(l.fac);
    const poly = arrowPoly(body, px2u(w0 * 0.55), px2u(w0), px2u(w0 * 1.6), px2u(w0 * 2)); if (!poly.length) return;
    const ll_ = poly.map((p) => LLf(p[0], p[1]));
    if (l.primary) L.polygon(ll_, { pane: "warLines", renderer: rnd(), color: l.ph === "assault" ? "#ff5a3c" : "#0b0a08", weight: l.ph === "assault" ? 1.8 : 1.2,
      fillColor: col, fillOpacity: PH_FILL[l.ph] || 0.7, dashArray: l.ph === "march" ? "5 4" : null, interactive: false, className: "wm-arr ph-" + l.ph }).addTo(grp);
    else L.polygon(ll_, { pane: "warLines", renderer: rnd(), color: col, weight: 1.6, fill: false, dashArray: "4 3", interactive: false, className: "wm-arr sup" }).addTo(grp);
  }

  /* ---------------- OPS layers: active units, held bases, assaults, war points of interest ----------------
     All unit/base symbology lives in SYM (here) and the .wm-u / .wm-bl / .wm-as / .wm-poi CSS rules, so it can be restyled in one place. */
  const abbr = (f) => ABBR[name(f)] || String(f || "?").slice(0, 3).toUpperCase();
  const PH_RANK = { march: 0, closing: 1, assault: 2 };
  const SYM = W.SYM = {
    unit: { cellM: [900, 450, 220], max: { desk: 90, phone: 26 }, minMen: 3, box: [30, 18],
      echelon: (n) => n >= 50 ? "||" : n >= 26 ? "|" : n >= 13 ? "•••" : n >= 7 ? "••" : "•" },
    base: { minZoomBase: 1, minZoomCamp: 2, max: { desk: 60, phone: 16 } },
    assault: { maxDistM: 2500, max: { desk: 30, phone: 10 }, label: { assault: "ASSAULT", closing: "CLOSING", march: "MARCH" },
      col: { assault: "#ff5a3c", closing: "#ff9a6a", march: "#E8D9A8" } },
    poi: { capture: ["⚑", "#E0B43A", "CAPTURED"], contested: ["◆", "#ff9a6a", "CONTESTED"], lair: ["✸", "#c9c2a8", "LAIR UNDER THREAT"],
      loss: ["✚", "#C8352E", "LOSSES"], battle: ["✕", "#ff5a3c", "BATTLE"], max: { desk: 30, phone: 10 } },
  };
  const campName = (c) => c.name || (c.region ? c.region + " " + (c.kind === "base" ? "base" : "camp") : "Camp") + " " + gridRef(c.u, c.v);
  const garrison = (c) => (c.st && c.st.occ || []).filter(([f]) => f === c.st.owner).reduce((a, [, n]) => a + n, 0);
  const boxHit = (placed, b) => placed.some((q) => q[0] < b[2] && b[0] < q[2] && q[1] < b[3] && b[1] < q[3]);
  // squads outside a camp their own faction holds (garrisons show on the base labels instead)
  function opsUnits() {
    const { rows, src } = thRows(), hsig = campSig();
    if (W._opsU && W._opsU.rows === rows && W._opsU.sig === hsig && W._opsU.n === rows.length) return W._opsU;
    const own = W.camps.filter((c) => c.kind !== "mutant" && c.st && holds(c.st)), cg = grid(own, m2px(180), (c) => c.u, (c) => c.v), list = [];
    for (const r of rows) {
      if (r.mut || !(r.n > 0) || r.u == null) continue;
      let home = false; cg.each(r.u, r.v, m2px(180), (c, d) => { if (!home && c.st.owner === r.fac && d <= m2px(rOcc(c))) home = true; });
      if (!home) list.push(r);
    }
    return (W._opsU = { rows, sig: hsig, n: rows.length, src, list, total: rows.filter((r) => !r.mut).length });
  }
  // v7: base labels, assault chips and POIs come from the stable label plan; the DOM is rebuilt only when what they show
  // changes or the view leaves the pre-drawn area, never just because the map moved
  function opsRedraw(name, sig) {
    const c = W._cov[name], m = M();
    if (c && c.sig === sig && c.lk === PLAN.lk && c.b.contains(m.getBounds()) && (!W._goal || c.b.contains(W._goal))) return null;
    const b = coverB(m); W._cov[name] = { b, lk: PLAN.lk, sig }; return b;
  }
  function drawBases() {   // who holds each base: faction code + garrison men under the camp marker
    const m = M(); if (!m._loaded) return;
    if (!W.layers.bases || !W.layers.camps || W.replayT) { G.bases.clearLayers(); W._cov.bases = null; return; }
    const pl = plan(), ids = [];
    for (const [id, t] of pl.show) if (id.startsWith("bl:") && !(W.layers.units && W._uGar && W._uGar.has(id.slice(3)))) ids.push(id + "=" + t);
    const vb = opsRedraw("bases", ids.join(",")); if (!vb) return;
    G.bases.clearLayers();
    for (const e of ids) { const id = e.slice(3, e.indexOf("=")), c = W.byId.get(id) || W.byId.get(+id); if (!c || !vb.contains(LLf(c.u, c.v))) continue;
      const txt = pl.show.get("bl:" + id), cfg = c.st.state === "CONFIG" || !c.st.lastObs;
      L.marker(LLf(c.u, c.v), { pane: "warCamps", interactive: false, keyboard: false, icon: L.divIcon({ className: "wm-blw", iconSize: [0, 0],
        html: `<span class="wm-bl${cfg ? " cfg" : ""}${c.st.state === "CONTESTED" ? " con" : ""}" style="--c:${color(c.st.owner)}" title="${esc(c.st.owner)}${cfg ? " (config owner)" : ""}">${esc(txt)}</span>` }) }).addTo(G.bases);
    }
  }
  function opsAssaults() {   // capture marches grouped per target camp and attacking faction, from the threat model's march links
    if (W._opsA && W._opsA.src === W.thList) return W._opsA.list;
    const g = new Map();
    for (const x of W.thList || []) for (const l of x.links) {
      if (!l.primary || l.dm > SYM.assault.maxDistM) continue;
      const k = x.c.id + "|" + l.fac, e = g.get(k) || g.set(k, { id: k, fac: l.fac, n: 0, w: 0, su: 0, sv: 0, ph: "march", dm: 1e9, c: x.c, owner: x.owner, x, sq: 0, eta: null }).get(k);
      const wt = l.n || 1; e.n += l.n; e.sq++; e.w += wt; e.su += l.u * wt; e.sv += l.v * wt; e.dm = Math.min(e.dm, l.dm);
      if (l.eta != null) e.eta = e.eta == null ? l.eta : Math.min(e.eta, l.eta);
      if (PH_RANK[l.ph] > PH_RANK[e.ph]) e.ph = l.ph;
    }
    const list = [...g.values()].map((e) => Object.assign(e, { u: e.su / e.w, v: e.sv / e.w })).sort((a, b) => PH_RANK[b.ph] - PH_RANK[a.ph] || b.n - a.n);
    W._opsA = { src: W.thList, list }; return list;
  }
  function drawAssaults() {
    const m = M(); if (!m._loaded) return;
    if (!W.layers.assaults || W.replayT) { G.assaults.clearLayers(); W._cov.assaults = null; return; }
    const pl = plan(), list = opsAssaults();
    const vb = opsRedraw("assaults", list.map((a) => a.id + a.ph + a.n + (pl.show.has("as:" + a.id) ? "+" : "")).join(",") + "|" + W.layers.units + W.layers.thlinks); if (!vb) return;
    G.assaults.clearLayers();
    for (const a of list) {
      if (!vb.contains(LLf(a.u, a.v)) && !vb.contains(LLf(a.c.u, a.c.v))) continue;
      const col = color(a.fac), sc = SYM.assault.col[a.ph];
      if (!W.layers.thlinks) {   // the threat links already draw the march arrow; draw our own only when they are off
        L.polyline([LLf(a.u, a.v), LLf(a.c.u, a.c.v)], { pane: "warLines", renderer: rnd(), color: "#0b0a08", weight: 6, opacity: .7, interactive: false }).addTo(G.assaults);
        L.polyline([LLf(a.u, a.v), LLf(a.c.u, a.c.v)], { pane: "warLines", renderer: rnd(), color: col, weight: 3.5, opacity: .95, dashArray: a.ph === "march" ? "8 6" : null, interactive: false }).addTo(G.assaults);
        const deg = Math.atan2(a.c.v - a.v, a.c.u - a.u) * 180 / Math.PI;
        L.marker(LLf(a.c.u, a.c.v), { pane: "warThreat", interactive: false, keyboard: false, icon: L.divIcon({ className: "wm-tha", iconSize: [0, 0], html: `<i style="--c:${col};transform:rotate(${deg}deg) translate(-14px,-50%)"></i>` }) }).addTo(G.assaults);
      }
      const lab = pl.show.has("as:" + a.id), txt = `${SYM.assault.label[a.ph]} · ${abbr(a.fac)} ×${a.n} → ${abbr(a.owner)}`;
      if (!lab && W.layers.units) continue;   // nothing to show: the counter and the arrow already say it
      L.marker(LLf(a.u, a.v), { pane: "warForce", keyboard: false, icon: L.divIcon({ className: "wm-asw", iconSize: [22, 22], iconAnchor: [11, 11],
        html: `${W.layers.units ? "" : `<div class="wm-asx ${a.ph}" style="--c:${col};--s:${sc}"></div>`}${lab ? `<span class="wm-as" style="--c:${col};--s:${sc}">${esc(txt)}</span>` : ""}` }) })
        .bindPopup(() => assaultPopup(a), { maxWidth: 290 }).addTo(G.assaults);
    }
  }
  function assaultPopup(a) {
    return `<b style="color:${SYM.assault.col[a.ph]}">${SYM.assault.label[a.ph]}</b> · <b style="color:${color(a.fac)}">${esc(a.fac)}</b> ×${a.n} (${a.sq} squad${a.sq > 1 ? "s" : ""})<br>` +
      `Target <b>${esc(campName(a.c))}</b> held by <span style="color:${color(a.owner)}">${esc(a.owner)}</span> · ${a.dm} m away${a.eta ? " · ETA " + mmss(a.eta) : ""}<br>` +
      `<span class="wm-dim">${esc(a.c.region || "")} · ${gridRef(a.c.u, a.c.v)} · ZonePulse capture march, stage by distance (assault = inside the camp)</span>`;
  }
  function opsPois() {   // contested camps, captures, lairs under threat, heavy losses, live battles (battles drawn by their own layer)
    const sig = [W.thList && W.thList.length, (W.flips || []).length, (W.captures || []).length, campSig().length, W.battles.length, (thRows().rows || []).length].join("|");
    if (W._opsP && W._opsP.sig === sig && now() - W._opsP.t < 20) return W._opsP.list;
    const T = feedNow(), out = [], seen = new Set();
    for (const c of W.camps) if (c.kind !== "mutant" && c.st && (c.st.state === "CONTESTED" || c.st.underAttack)) {
      const occ = (c.st.occ || []).slice(0, 3);
      out.push({ k: "contested", id: "c" + c.id, u: c.u, v: c.v, title: campName(c), fac: c.st.owner, s: 60 + garrison(c),
        sub: `${c.st.owner} hold · ${occ.map(([f, n]) => f + " " + n).join(", ") || "fighting reported"}` }); seen.add(c.id);
    }
    for (const e of W.captures || []) if (e.type === "captured" && T - e.t < 6 * 3600 && !seen.has(e.id)) {
      out.push({ k: "capture", id: "e" + e.id + e.t, u: e.u, v: e.v, title: e.name, fac: e.to, s: 70 - (T - e.t) / 600, sub: `${e.from} → ${e.to} · ${ago(T - e.t)} ago` }); seen.add(e.id); }
    for (const f of (W.flips || []).slice(0, 15)) if (!seen.has(f.id)) {
      out.push({ k: "capture", id: "f" + f.id, u: f.u, v: f.v, title: f.name, fac: f.to, s: 25 + f.n, sub: `held by ${f.to} (${f.n} men), config owner ${Object.keys(f.froms || {}).join(" / ") || f.from}` }); seen.add(f.id); }
    // lair under threat: human squads that are NOT sitting in their own camp, within 120 m of a lair that is not itself inside a human camp
    const { rows } = thRows(), hum = opsUnits().list, rg = grid(hum, m2px(120), (r) => r.u, (r) => r.v);
    const heldIdx = grid(W.camps.filter((c) => c.kind !== "mutant" && c.st && holds(c.st)), m2px(160), (c) => c.u, (c) => c.v);
    for (const c of W.camps) if (c.kind === "mutant") {
      let inCamp = false; heldIdx.each(c.u, c.v, m2px(160), () => { inCamp = true; }); if (inCamp) continue;
      const by = new Map(); rg.each(c.u, c.v, m2px(120), (r) => by.set(r.fac, (by.get(r.fac) || 0) + r.n));
      const top = [...by.entries()].sort((a, b) => b[1] - a[1]); if (!top.length || top[0][1] < 6) continue;
      out.push({ k: "lair", id: "l" + c.id, u: c.u, v: c.v, title: (c.name || "Mutant lair") + (c.region ? " · " + c.region : ""), fac: top[0][0], s: 15 + top[0][1],
        sub: top.slice(0, 2).map(([f, n]) => `${f} ×${n}`).join(" + ") + " within 120 m" + (c.st && c.st.mut ? " · mutants present" : "") });
    }
    const lr = new Map();
    for (const r of rows) if (r.loss && !r.mut) { const k = r.fac + "|" + r.region, e = lr.get(k) || lr.set(k, { fac: r.fac, region: r.region, lost: 0, sq: 0, su: 0, sv: 0 }).get(k); e.lost += r.loss.lost; e.sq++; e.su += r.u; e.sv += r.v; }
    for (const e of lr.values()) if (e.lost >= 5) out.push({ k: "loss", id: "x" + e.fac + e.region, u: e.su / e.sq, v: e.sv / e.sq, title: `${e.fac} losses · ${e.region || "?"}`, fac: e.fac, s: 10 + e.lost, sub: `${e.sq} squads lost ${e.lost} men recently` });
    for (const b of W.battles) if (b.state !== "ended") out.push({ k: "battle", id: "b" + b.id, u: b.u, v: b.v, title: battleLabel(b), fac: (b.sides[0] || {}).f, s: 80 + b.lost, sub: `${b.state} · ${b.lost} lost · ${b.grid}`, noDraw: true });
    out.sort((a, b) => b.s - a.s);
    W._opsP = { sig, t: now(), list: out }; return out;
  }
  function drawPois() {
    const m = M(); if (!m._loaded) return;
    if (!W.layers.poi || W.replayT) { G.poi.clearLayers(); W._cov.poi = null; return; }
    const pl = plan(), list = opsPois().filter((p) => pl.show.has("pg:" + p.id));
    const vb = opsRedraw("poi", list.map((p) => p.id + (pl.show.has("pt:" + p.id) ? "+" : "") + p.sub).join(",")); if (!vb) return;
    G.poi.clearLayers();
    for (const p of list) {
      if (!vb.contains(LLf(p.u, p.v))) continue;
      const [g, col, lab] = SYM.poi[p.k], tag = pl.show.has("pt:" + p.id);
      L.marker(LLf(p.u, p.v), { pane: "warTop", keyboard: false, icon: L.divIcon({ className: "wm-poiw", iconSize: [18, 18], iconAnchor: [9, 9],
        html: `<div class="wm-poi" style="--c:${col}"><b>${g}</b></div>${tag ? `<span class="wm-poit" style="--c:${col}">${esc(lab)}</span>` : ""}` }) })
        .bindPopup(`<b style="color:${col}">${g} ${esc(lab)}</b> · <b>${esc(p.title)}</b><br>${esc(p.sub)}<br><span class="wm-dim">${gridRef(p.u, p.v)}</span>`, { maxWidth: 280 }).addTo(G.poi);
    }
  }
  function drawOps() { drawBases(); drawAssaults(); drawPois(); }
  W.ops = { units: opsUnits, assaults: opsAssaults, pois: opsPois, draw: drawOps };
  function opsSitrep() {
    const A = opsAssaults(), P = opsPois().filter((p) => p.k !== "battle"), U = opsUnits();
    let h = `<div class="wm-h">Active assaults (${A.length})</div>`;
    h += A.slice(0, 6).map((a) => `<div class="wm-row"><div class="wm-main"><div class="wm-t"><span class="wm-pill" style="--c:${SYM.assault.col[a.ph]}">${SYM.assault.label[a.ph]}</span><b style="color:${color(a.fac)}">${esc(a.fac)} ×${a.n}</b> → ${esc(campName(a.c))}</div>` +
      `<div class="wm-s"><span style="color:${color(a.owner)}">${esc(a.owner)}</span> hold · ${a.dm} m · ${esc(a.c.region || "")} ${gridRef(a.c.u, a.c.v)}</div></div><button class="wm-go" data-go="p:${a.c.u},${a.c.v}">Go</button></div>`).join("") ||
      `<div class="wm-dim">${U.src === "tracker" || U.src === "none" ? "Assaults need the home squad feed; this copy doesn't have it." : "No capture marches in the squad data."}</div>`;
    h += `<div class="wm-h">War points of interest (${P.length})</div>` + P.slice(0, 6).map((p) => { const [g, col, lab] = SYM.poi[p.k];
      return `<div class="wm-row"><div class="wm-main"><div class="wm-t"><span class="wm-pill" style="--c:${col}">${g} ${lab}</span>${esc(p.title)}</div><div class="wm-s">${esc(p.sub)}</div></div><button class="wm-go" data-go="p:${p.u},${p.v}">Go</button></div>`; }).join("");
    h += `<div class="wm-dim" style="margin-top:4px">Units: ${U.list.length} squads outside their own camps of ${U.total} (${U.src === "live" ? "live" : U.src === "snapshot" ? "last snapshot" : U.src === "tracker" ? "tracker squads only" : "no squad feed"}). Garrisons are counted on base labels.</div>`;
    return h;
  }

  /* ---------------- OPS tour: assaults first, then threatened / contested places, then held bases ---------------- */
  function opsStops() {
    const R = tourRegion(), ok = (u, v) => inRegion(u, v, R), out = [];
    const add = (s) => { if (!out.some((o) => dpx([o.u, o.v], [s.u, s.v]) < m2px(250))) out.push(s); };
    opsAssaults().filter((a) => ok(a.c.u, a.c.v)).slice(0, 8).forEach((a) => add({ k: "assault", a, u: 0.6 * a.c.u + 0.4 * a.u, v: 0.6 * a.c.v + 0.4 * a.v, id: "a" + a.id }));
    const th = tourClusters().slice(0, 6).map((g) => ({ k: "threat", g, u: g.cu, v: g.cv, id: "t" + g.id, s: g.s }));
    const po = opsPois().filter((p) => ok(p.u, p.v) && p.k !== "battle").slice(0, 8).map((p) => ({ k: "poi", p, u: p.u, v: p.v, id: "p" + p.id, s: p.s }));
    th.concat(po).sort((a, b) => b.s - a.s).forEach(add);
    W.camps.filter((c) => c.kind === "base" && c.st && holds(c.st) && ok(c.u, c.v)).sort((a, b) => garrison(b) - garrison(a)).slice(0, 6)
      .forEach((c) => add({ k: "base", c, u: c.u, v: c.v, id: "b" + c.id }));
    return out;
  }
  W.opsStops = opsStops;
  function goOps(i) {
    clearTimers(); TOUR.paused = false;
    if (!TOUR.olist || !TOUR.olist.length || i >= TOUR.olist.length) { TOUR.olist = opsStops(); i = 0; }
    if (!TOUR.olist.length) { TOUR.mode = null; return renderCard(); }
    const n = TOUR.olist.length; TOUR.oi = ((i % n) + n) % n;
    const s = TOUR.olist[TOUR.oi], S_ = SP(), dwell = clamp(S_.dwell * ({ assault: 0.8, threat: 0.8, poi: 0.55, base: 0.4 }[s.k] || 0.5), 10, 60);
    TOUR.mode = "ops"; TOUR.cur = s; TOUR.since = now();
    phase("glide", S_.glide); renderCard(); moveTo(s.u, s.v, S_.glide);
    later(() => { phase("dwell", dwell); later(() => goOps(TOUR.oi + 1), dwell); }, S_.glide + 0.1);
  }
  function opsCard(s, T) {
    let pill = "", title = "", h = "";
    if (s.k === "assault") { const a = s.a, sc = SYM.assault.col[a.ph];
      pill = `<span class="wm-pill" style="--c:${sc}">${SYM.assault.label[a.ph]}</span>`;
      title = `<span style="color:${color(a.fac)}">${esc(a.fac)} ×${a.n}</span> → ${esc(campName(a.c))}`;
      h = `<div class="wc-s">Target held by <b style="color:${color(a.owner)}">${esc(a.owner)}</b>${garrison(a.c) ? " (" + garrison(a.c) + " men inside)" : ""} · ${a.sq} squad${a.sq > 1 ? "s" : ""} · nearest ${a.dm} m${a.eta ? " · ETA " + mmss(a.eta) : ""}</div>` +
        `<div class="wc-s wm-dim">${esc(a.c.region || "")} · ${gridRef(a.c.u, a.c.v)} · camp pressure ${a.x.s}</div>`; }
    else if (s.k === "threat") { const g = s.g;
      pill = `<span class="wm-pill" style="--c:${TH_COL[g.lvl]}">PRESSURE ${g.s}</span>`; title = `${esc(g.name)} <span class="wm-dim">${g.grid}</span>`; h = thCardHtml(g, T); }
    else if (s.k === "poi") { const p = s.p, [g, col, lab] = SYM.poi[p.k];
      pill = `<span class="wm-pill" style="--c:${col}">${g} ${lab}</span>`; title = esc(p.title); h = `<div class="wc-s">${esc(p.sub)}</div><div class="wc-s wm-dim">${gridRef(p.u, p.v)}</div>`; }
    else { const c = s.c, st = c.st, g = garrison(c);
      pill = `<span class="wm-pill" style="--c:${color(st.owner)}">BASE</span>`; title = `${esc(campName(c))} <span class="wm-dim">${gridRef(c.u, c.v)}</span>`;
      h = `<div class="wc-s">Held by <b style="color:${color(st.owner)}">${esc(st.owner)}</b>${g ? " · " + g + " men inside" : ""} · ${st.state}${c.size ? " · max " + c.size : ""}${!st.lastObs ? " · config owner (not observed)" : ""}</div>` +
        `${st.occ && st.occ.length ? `<div class="wc-s">Here: ${st.occ.slice(0, 4).map(([f, n]) => `<span style="color:${color(f)}">${esc(f)} ${n}</span>`).join(" · ")}</div>` : ""}<div class="wc-s wm-dim">${esc(c.region || "")}</div>`; }
    h += `<div class="wc-s wm-dim">Ops stop ${TOUR.oi + 1}/${TOUR.olist.length} · assaults → threatened / contested → bases${TOUR.paused ? " · <b>paused</b>" : ""}</div>`;
    return { pill, title, h };
  }

  /* ---------------- FRONT SWEEP: one continuous camera pass along every front line, ordered to minimise jumps ---------------- */
  function sweepPlan() {
    const R = tourRegion(), fr = (W.fronts || []).filter((f) => f.pts && f.pts.length > 1 && frontInRegion(f, R));
    if (!fr.length) return null;
    const S_ = SP(), vF = 1000 / S_.perKm, vC = vF * 2.5, order = [], left = new Set(fr);
    let cur = (W.frontOrder || []).find((f) => left.has(f)) || fr[0], rev = false;
    // start from the hottest front's nearer end to the map centre of the others; then nearest unvisited endpoint each time
    order.push([cur, rev]); left.delete(cur);
    while (left.size) {
      const end = rev ? cur.pts[0] : cur.pts[cur.pts.length - 1]; let best = null, bd = 1e12, br = false;
      for (const f of left) { const a = dpx(end, f.pts[0]), b = dpx(end, f.pts[f.pts.length - 1]); if (a < bd) { bd = a; best = f; br = false; } if (b < bd) { bd = b; best = f; br = true; } }
      cur = best; rev = br; order.push([cur, rev]); left.delete(cur);
    }
    const pts = [], stepPx = m2px(220);
    order.forEach(([f, r], fi) => {
      const raw = r ? f.pts.slice().reverse() : f.pts, n = Math.max(2, Math.ceil((f.lenM || 500) / 220) + 1), path = samplePath(raw, n);
      if (pts.length) {   // straight connector from the last front's end, flown faster
        const a = pts[pts.length - 1], b = path[0], d = dpx([a.u, a.v], b), k = Math.max(1, Math.ceil(d / (stepPx * 3)));
        for (let j = 1; j <= k; j++) { const t = j / k; pts.push({ u: a.u + (b[0] - a.u) * t, v: a.v + (b[1] - a.v) * t, fi, conn: true, dur: Math.max(0.5, d / k / PPM / vC) }); }
      }
      const hadConn = pts.length > 0;
      path.forEach((p, j) => { if (j === 0 && hadConn) return; const prev = j ? path[j - 1] : p; pts.push({ u: p[0], v: p[1], fi, conn: false, dur: j ? Math.max(0.5, dpx(prev, p) / PPM / vF) : 0.5 }); });
    });
    let t = 0; const at = pts.map((p) => (t += p.dur));
    const lenKm = order.reduce((a, [f]) => a + (f.lenM || 0), 0) / 1000;
    return { order, pts, at, total: t, lenKm, region: R };
  }
  W.sweepPlan = sweepPlan;
  function goSweep(k) {
    clearTimers(); TOUR.paused = false;
    if (!TOUR.sw || k == null || k >= TOUR.sw.pts.length) { TOUR.sw = sweepPlan(); k = 0; }
    if (!TOUR.sw) { TOUR.mode = null; return renderCard(); }
    TOUR.mode = "sweep"; const P = TOUR.sw, S_ = SP();
    if (k === 0) {
      TOUR.si = 0; TOUR.cur = P.order[0][0]; TOUR.since = now(); phase("glide", S_.glide); renderCard();
      // start the pass only once the glide has really landed (a pan issued while flyTo is still animating is lost)
      const t0 = performance.now(), tok = (TOUR.swTok = (TOUR.swTok || 0) + 1), go = () => { if (TOUR.swTok === tok && TOUR.mode === "sweep" && TOUR.si === 0 && !TOUR.paused) { TOUR.swTok++; sweepLeg(1); } };
      M().once("moveend", () => { TOUR.jumps.push({ ms: Math.round(performance.now() - t0), glide: S_.glide, sweep: true }); later(go, 0.1); });
      moveTo(P.pts[0].u, P.pts[0].v, S_.glide); return later(go, S_.glide + 2);
    }
    sweepLeg(k);
  }
  function sweepLeg(k) {
    const P = TOUR.sw; if (!P || TOUR.mode !== "sweep") return;
    if (k >= P.pts.length) return goSweep(null);   // full loop done: re-plan with the newest fronts and go again
    const p = P.pts[k], f = P.order[p.fi][0];
    if (Math.abs(M().getZoom() - TOUR.z) < 0.6) TOUR.z = M().getZoom();   // hold whatever zoom the glide landed on
    const changed = TOUR.cur !== f; TOUR.si = k; TOUR.cur = f;
    TOUR.phase = "sweep"; TOUR.phaseT0 = now() - (P.at[k - 1] || 0); TOUR.phaseLen = P.total;
    moveTo(p.u, p.v, p.dur, 0, 0, true);
    if (changed) renderCard();
    later(() => sweepLeg(k + 1), p.dur);
  }
  function sweepStepFront(dir) {
    const P = TOUR.sw; if (!P) return goSweep(null);
    const fi = P.pts[TOUR.si || 0].fi, target = clamp(fi + dir, 0, P.order.length - 1);
    let k = P.pts.findIndex((p) => p.fi === target && !p.conn); if (k < 0) k = 0;
    clearTimers(); TOUR.paused = false; TOUR.mode = "sweep"; TOUR.cur = P.order[target][0]; TOUR.si = k;
    const S_ = SP(); phase("glide", S_.glide); renderCard(); moveTo(P.pts[k].u, P.pts[k].v, S_.glide); later(() => sweepLeg(k + 1), S_.glide + 0.1);
  }
  function sweepCard(T) {
    const P = TOUR.sw, f = TOUR.cur, fi = P ? P.pts[TOUR.si || 0].fi : 0, done = P ? (P.at[(TOUR.si || 1) - 1] || 0) / P.total : 0;
    const pill = `<span class="wm-pill" style="--c:#E0B43A">FRONT SWEEP</span>`;
    const title = f ? `<span style="color:${color(f.a)}">${esc(f.a)}</span> ✕ <span style="color:${color(f.b)}">${esc(f.b)}</span>` : "Front sweep";
    const h = `<div class="wc-s">Front ${fi + 1}/${P ? P.order.length : 0} · ${f ? (f.lenM / 1000).toFixed(1) + " km" : ""}${f && f.gain ? " · <b>" + esc(f.gain) + "</b> gaining" : ""} · ${f ? gridRef(...f.mid) : ""}</div>` +
      `<div class="wc-s wm-dim">One continuous pass over ${P ? P.lenKm.toFixed(1) : 0} km of front${P && P.region ? " in " + esc(P.region) : " across the Zone"} · ${Math.round(done * 100)}% · loop ${P ? mmss(P.total) : ""}${TOUR.paused ? " · <b>paused</b>" : ""} · no battle cut-ins</div>`;
    return { pill, title, h };
  }
  function renderAll(full) {   // territory + lines only when they changed (the territory PNG is the expensive part)
    const T = W.replayT || now();
    const lsig = W.fronts.map((f) => f.key + (f.gain || "") + (f.battles.some((b) => b.state === "active") ? "!" : "")).join(",") + "|" + W.borders.length + JSON.stringify(W.layers);
    if (full || W._terrDrawn !== W.terr || W._terrLayers !== W.layers.territory + "" + W.layers.contested) { drawTerritory(W.terr); W._terrDrawn = W.terr; W._terrLayers = W.layers.territory + "" + W.layers.contested; }
    if (full || W._lsig !== lsig) { drawLines(); W._lsig = lsig; }
    if (W.unitLayer && W.unitLayer._m) W.unitLayer.redraw(!!full);
    drawCamps(W.replayStates); drawBattles(T); drawForces(); drawRing(); drawThreat(); drawThreatZones(full); drawOps();
  }

  /* ---------------- THREAT rendering: rings, links, pressure zones ---------------- */
  // ring size in screen px follows sqrt(raw men-equivalents); arcs = attacker share; thickness = level; dashed = inferred only
  function thRingHtml(x) {
    const att = x.by.length ? x.by : x.near, tot = att.reduce((a, [, n]) => a + n, 0) || 1;
    let acc = 0; const stops = att.length ? att.map(([f, n]) => { const a0 = acc; acc += 100 * n / tot; return `${color(f)} ${a0.toFixed(1)}% ${acc.toFixed(1)}%`; }).join(",") : `${TH_COL[x.lvl]} 0 100%`;
    const r = Math.round(clamp(16 + 5 * Math.sqrt(x.raw), 18, 58)), w = [2, 3, 5, 7][x.lvl];
    const pulse = x.lvl === 3 && (x.trend == null ? x.tier === "seen" && x.src === "live" : x.trend > 0.4);
    return { r, html: `<div class="r${x.tier === "inferred" ? " inf" : ""}${pulse ? " p" : ""}" style="width:${r}px;height:${r}px;--w:${w}px;--c:${TH_COL[x.lvl]};background:conic-gradient(${stops})"></div>`,
      sig: [r, w, stops, x.tier, pulse ? 1 : 0].join("|") };
  }
  function thTagHtml(x, phone, atk) {   // atk: the camp is also UNDER ATTACK -> folded into this one tag instead of a second label
    const att = x.by.length ? x.by : x.near.slice(0, 1), ar = trendArrow(x.trend);
    const who = att.slice(0, phone ? 1 : 2).map(([f, n]) => `${esc(phone ? (ABBR[f] || f.slice(0, 3).toUpperCase()) : f)} ×${n}`).join(" + ");
    return `<span class="wm-tag th${x.lvl}">${atk ? `<b class="atkp">${phone ? "ATTACK" : "UNDER ATTACK"}</b> · ` : ""}⚠ ${x.s}${ar ? " " + ar : ""}${who ? " · " + who : ""}${x.tier === "inferred" ? " ?" : ""}</span>`;
  }
  function quad(a, b, bend, n) {   // quadratic curve a->b bowed to the left of travel
    const cx = (a[0] + b[0]) / 2 - (b[1] - a[1]) * bend, cy = (a[1] + b[1]) / 2 + (b[0] - a[0]) * bend, out = [];
    for (let i = 0; i <= n; i++) { const t = i / n, s = 1 - t; out.push([s * s * a[0] + 2 * s * t * cx + t * t * b[0], s * s * a[1] + 2 * s * t * cy + t * t * b[1]]); }
    return out;
  }
  const thRingMk = new Map();
  function drawThreat() {
    const m = M();
    if (!m._loaded) { if (!W._thWait) { W._thWait = true; m.whenReady(() => { W._thWait = false; drawThreat(); }); } return; }   // war mode restored before the map has a view
    const z = m.getZoom(), z0 = baseZ(), phone = !(W.view && W.view.desk), list = W.replayT ? (W.replayTh || []) : (W.thList || []);
    plan(); const keep = new Set(), vb = coverB(m); setCover("th", vb);
    // rings (+ tag on the ring marker, collision-culled in screen space, best score first)
    if (W.layers.threat) for (const x of list) {
      if (x.lvl < 1 || !vb.contains(LLf(x.c.u, x.c.v))) continue;
      if (x.lvl === 1 && z < z0 + 1 && x.tier === "inferred") continue;   // overview: inferred ELEVATED stays in the zones layer
      const rg = thRingHtml(x), tagOk = PLAN.show.has("th:" + x.c.id), atk = !!(x.c.st && x.c.st.underAttack && !W.replayT);   // tag placed by the stable plan
      const th = tagOk ? thTagHtml(x, phone, atk) : "", html = rg.html + (tagOk ? `<div class="tg" style="top:${rg.r / 2}px">${th}</div>` : ""), sig = rg.sig + "|" + th;
      let mk = thRingMk.get(x.c.id);
      if (!mk) { mk = L.marker(LLf(x.c.u, x.c.v), { pane: "warThreat", interactive: false, keyboard: false }); thRingMk.set(x.c.id, mk); }
      if (mk._sig !== sig) { mk.setIcon(L.divIcon({ className: "wm-th", iconSize: [0, 0], html })); mk._sig = sig; }
      if (!G.threat.hasLayer(mk)) mk.addTo(G.threat); keep.add(x.c.id);
    }
    for (const [id, mk] of thRingMk) if (!keep.has(id)) { G.threat.removeLayer(mk); thRingMk.delete(id); }
    // links: raider -> target camp (attacker colour, animated dash), inferred origin camp -> raider (dotted, zoomed in)
    const lsig = W.layers.thlinks && !W.replayT ? list.map((x) => x.links.filter((l) => l.primary).map((l) => l.id + l.ph + l.n).join()).join(";") + z.toFixed(1) : "off";
    if (lsig === W._thLsig) return; W._thLsig = lsig; G.thlinks.clearLayers(); if (lsig === "off") return;
    const links = []; for (const x of list) for (const l of x.links) if (l.primary || l.w >= 0.3) links.push([x, l]);
    links.sort((a, b) => b[1].n * b[1].w - a[1].n * a[1].w);
    for (const [x, l] of links.slice(0, z >= z0 + 2 ? 200 : phone ? 12 : 40)) {
      const col = color(l.fac), pts = quad([l.u, l.v], [x.c.u, x.c.v], 0.18, 14);
      drawAssaultArrow(m, x, l, pts);   // tapered APP-6 axis of advance (march dashed, closing solid, assault red edge)
      if (z >= z0 + 2 && l.primary) {   // inferred origin: nearest camp the raider's faction holds
        const o = nearestCamp(l.u, l.v, 1200, (c) => c.kind !== "mutant" && c.st && c.st.owner === l.fac && holds(c.st));
        if (o) L.polyline([LLf(o.u, o.v), LLf(l.u, l.v)], { pane: "warLines", renderer: rnd(), color: col, weight: 1.2, opacity: 0.55, dashArray: "1 5", interactive: false }).addTo(G.thlinks);
      }
    }
    // camp-to-camp pressure axis for HIGH+ camps with no march: from the strongest hostile camp within 1.5 km
    for (const x of list.filter((y) => y.lvl >= 2 && !y.links.length).slice(0, phone ? 6 : 24)) {
      const o = nearestCamp(x.c.u, x.c.v, 1500, (c) => c.kind !== "mutant" && c.st && holds(c.st) && isHostile(c.st.owner, x.owner));
      if (o) L.polyline(quad([o.u, o.v], [x.c.u, x.c.v], 0.12, 10).map((p) => LLf(...p)), { pane: "warLines", renderer: rnd(), color: color(o.st.owner), weight: 2, opacity: 0.6, dashArray: "6 6", interactive: false }).addTo(G.thlinks);
    }
  }
  // pressure zones: field = sum of camp score * gaussian(350 m), isolines at 15 / 35 / 60 via the front contour code
  function drawThreatZones(force) {
    if (!W.layers.thzones) { G.thzones.clearLayers(); W._thZsig = null; return; }
    const list = W.replayT ? (W.replayTh || []) : (W.thList || []);
    const sig = list.filter((x) => x.s >= 10 && x.tier === "seen").map((x) => x.c.id + ":" + Math.round(x.s / 5)).join(",");
    if (!force && (sig === W._thZsig || (sqFresh() && now() - (W._thZt || 0) < 30) || (TOUR.on && panning()))) return;   // live: at most every 30 s
    W._thZsig = sig; W._thZt = now(); G.thzones.clearLayers();
    const F = new Float32Array(GW * GH), mask = new Uint8Array(GW * GH).fill(1), sig2 = m2px(350) / CELL, k = -1 / (2 * sig2 * sig2), R = Math.ceil(sig2 * 3);
    for (const x of list) {
      if (x.s < 10 || x.tier !== "seen") continue; const cx = x.c.u / CELL, cy = x.c.v / CELL;
      for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(GH - 1, Math.ceil(cy + R)); y++)
        for (let xx = Math.max(0, Math.floor(cx - R)); xx <= Math.min(GW - 1, Math.ceil(cx + R)); xx++) {
          const dx = xx + 0.5 - cx, dy = y + 0.5 - cy, i = y * GW + xx; F[i] = Math.min(100, F[i] + x.s * Math.exp((dx * dx + dy * dy) * k)); }
    }
    const STY = [[35, "#ff9a6a", 2, null], [60, "#ff5a3c", 2.6, null]], D = new Float32Array(GW * GH);
    for (const [lv, col, wt, dash] of STY) {
      for (let i = 0; i < D.length; i++) D[i] = F[i] - lv;
      for (const raw of contours(D, mask)) {
        if (lenCells(raw) < 4) continue;
        const ll_ = chaikin(raw, 2).filter((_, i, A) => i % 2 === 0 || i === A.length - 1).map(([x, y]) => LLf(x * CELL, y * CELL));   // no dp(): it collapses closed loops (first == last)
        if (lv >= 35) L.polyline(ll_, { pane: "warLines", renderer: rnd(), color: "#0b0a08", weight: wt + 2, opacity: 0.6, interactive: false }).addTo(G.thzones);
        L.polyline(ll_, { pane: "warLines", renderer: rnd(), color: col, weight: wt, opacity: 0.9, dashArray: dash, interactive: false }).addTo(G.thzones);
      }
    }
  }
  function thPopupLines(x) {
    if (!x) return "";
    const f1 = (v) => v.toFixed(1), parts = [["March", x.A], ["Nearby", x.P], ["Fights", x.B], ["Wounds", x.Wd], ["Front", x.L], ["Region", x.R]].filter(([, v]) => v >= 0.1);
    return `<br><b style="color:${TH_COL[x.lvl]}">PRESSURE ${x.s}${x.trend != null ? " " + trendArrow(x.trend) : ""}</b> ${TH_LVL[x.lvl] || "low"} · ${x.tier}${x.src !== "live" ? " (" + x.src + ")" : ""}` +
      `<br><span class="wm-dim">${parts.map(([k, v]) => k + " " + f1(v)).join(" · ")} · defenders ${x.def}</span>` +
      x.links.filter((l) => l.primary).map((l) => `<br><span style="color:${color(l.fac)}">${esc(l.fac)} ×${l.n}</span> ${l.ph} · ${l.dm} m${l.eta ? " · ETA " + mmss(l.eta) : ""}`).join("") +
      (x.reg && x.reg.hg ? `<br><span class="wm-dim">${esc(x.c.region)}: hostile +${x.reg.hg} in ${ago(x.reg.span)}${x.reg.dd ? " · " + x.reg.dd + " dead 6 h" : ""}</span>` : "");
  }

  /* ---------------- THREAT panel rows (SITREP and Threat tab) ---------------- */
  function thBar(s) { return `<span class="wm-thbar"><i style="width:${s}%;background:${TH_COL[thLevel(s)]}"></i></span>`; }
  function thClusterRow(g) {
    const att = g.by.length ? g.by : (g.items[0].near || []).slice(0, 2);
    return `<div class="wm-row"><div class="wm-main"><div class="wm-t"><span class="wm-pill" style="--c:${TH_COL[g.lvl]}">${g.s}${g.trend != null ? " " + trendArrow(g.trend) : ""}</span>${esc(g.name)} <span class="wm-dim">${g.grid}${g.items.length > 1 ? " · " + g.items.length + " camps" : ""}</span></div>` +
      `<div class="wm-s">${att.slice(0, 2).map(([f, n]) => `<b style="color:${color(f)}">${esc(f)} ×${n}</b>`).join(" + ") || "front / region"} → ${g.def.slice(0, 2).map(([f, n]) => `<span style="color:${color(f)}">${esc(f)}</span> ${n}`).join(", ")}${g.tier === "inferred" ? " · <i>inferred</i>" : ""}</div>${thBar(g.s)}</div>` +
      `<button class="wm-go" data-go="t:${esc(g.id)}">Go</button></div>`;
  }
  function thSitrep(mode) {
    const cl = W.thClusters || [], n = [0, 0, 0, 0]; for (const x of W.thList || []) n[x.lvl]++;
    const ix = (W.thRing || []).map((r) => r.idx);
    let h = `<div class="wm-h">Under pressure${mode === "live" ? "" : W.thSrc === "snapshot" ? " (last snapshot " + etTime(W.thT) + ")" : W.thSrc === "tracker" ? " (tracker squads + fights + census)" : ""}</div>`;
    h += `<div class="wm-s"><b style="color:${TH_COL[3]}">${n[3]}</b> critical · <b style="color:${TH_COL[2]}">${n[2]}</b> high · <b style="color:${TH_COL[1]}">${n[1]}</b> elevated · Zone index <b>${W.thIndex || 0}</b> ${ix.length > 2 ? spark(ix) : ""}</div>`;
    h += cl.slice(0, 6).map(thClusterRow).join("") || `<div class="wm-dim">No camp under pressure.</div>`;
    if (cl.length > 6) h += `<button class="wm-btn" data-tab="threat" style="width:100%;margin-top:4px">All ${cl.length} clusters</button>`;
    return h;
  }
  function thTab() {
    const own = W.thOwner || "", L_ = (W.thList || []).filter((x) => !own || x.owner === own), cl = W.thClusters || [];
    const facs = [...new Set((W.thList || []).map((x) => x.owner))].sort();
    let h = `<div class="wm-replay"><select id="wm-thown" class="wm-btn" style="flex:1"><option value="">All defenders</option>${facs.map((f) => `<option${f === own ? " selected" : ""}>${esc(f)}</option>`).join("")}</select></div>`;
    h += `<div class="wm-h">Clusters</div>` + cl.filter((g) => !own || g.def.some(([f]) => f === own)).slice(0, 15).map(thClusterRow).join("");
    h += `<div class="wm-h">Camps (${L_.length})</div>` + L_.slice(0, 40).map((x) => `<div class="wm-row" style="min-height:40px"><div class="wm-main"><div class="wm-t" style="font-size:13.5px"><span class="wm-pill" style="--c:${TH_COL[x.lvl]}">${x.s}${x.trend != null ? " " + trendArrow(x.trend) : ""}</span>${esc(x.c.name || x.c.region || "camp")} <span class="wm-dim">${gridRef(x.c.u, x.c.v)}</span></div>` +
      `<div class="wm-s"><span style="color:${color(x.owner)}">${esc(x.owner)}</span> ${x.def} · ${(x.by.length ? x.by : x.near).slice(0, 2).map(([f, n]) => `<span style="color:${color(f)}">${esc(f)} ×${n}</span>`).join(" + ") || "front / region"} · ${x.tier}</div></div><button class="wm-go" data-go="p:${x.c.u},${x.c.v}">Go</button></div>`).join("");
    const rg = [...regionalPressure().entries()].sort((a, b) => b[1].R - a[1].R).slice(0, 8);
    if (rg.length) h += `<div class="wm-h">Regional pressure (census 1 h + deaths 6 h)</div><table class="wm-tbl"><tr><th>Region · defender</th><th>Hostile +</th><th>Own ±</th><th>Dead</th></tr>` +
      rg.map(([k, r]) => { const [g, O] = k.split("|"); return `<tr><td>${esc(g)} · <b style="color:${color(O)}">${esc(O)}</b></td><td>${r.hg}</td><td>${r.og > 0 ? "+" : ""}${r.og}</td><td>${r.dd}</td></tr>`; }).join("") + `</table>`;
    h += `<div class="wm-dim" style="margin-top:6px">Score 0–100 = imbalance (attackers vs defenders) × mass. March = capture marches split over the 3 nearest target camps, weighted assault 1.5 / closing 1.0 / march 0.6. "?" = inferred from territory and census only.</div>`;
    return h;
  }

  /* ---------------- THREAT tour: dwell on the most-pressured clusters ---------------- */
  function goThreat(i) {
    clearTimers(); TOUR.paused = false;
    if (!TOUR.torder || !TOUR.torder.length || i >= TOUR.torder.length) {
      if (TOUR.torder && TOUR.torder.length && i >= TOUR.torder.length && W.tourMix !== "threat") { TOUR.torder = []; return goFront(TOUR.fi < 0 ? 0 : TOUR.fi + 1, true); }
      TOUR.torder = tourClusters().slice(0, 10); i = Math.max(0, i % Math.max(1, TOUR.torder.length));
    } else TOUR.torder = TOUR.torder.map((o) => (W.thClusters || []).find((g) => g.id === o.id) || o);
    if (!TOUR.torder.length) return goFront(TOUR.fi < 0 ? 0 : TOUR.fi, true);
    TOUR.ti = ((i % TOUR.torder.length) + TOUR.torder.length) % TOUR.torder.length;
    const g = TOUR.torder[TOUR.ti], S_ = SP(), dwell = clamp(S_.dwell * (0.6 + g.s / 100), 20, 75);
    // frame the cluster plus where its marches come from
    const r = g.raids.map(([, l]) => l), au = r.length ? r.reduce((a, l) => a + l.u * l.n, 0) / r.reduce((a, l) => a + l.n, 0) : g.cu, av = r.length ? r.reduce((a, l) => a + l.v * l.n, 0) / r.reduce((a, l) => a + l.n, 0) : g.cv;
    const fu = 0.7 * g.cu + 0.3 * au, fv = 0.7 * g.cv + 0.3 * av;
    TOUR.mode = "threat"; TOUR.cur = g; TOUR.since = now();
    phase("glide", S_.glide); renderCard(); moveTo(fu, fv, S_.glide);
    later(() => { phase("dwell", dwell); moveTo(g.cu, g.cv, dwell * 0.9); later(() => goThreat(TOUR.ti + 1), dwell); }, S_.glide + 0.1);
  }
  function thCardHtml(g, T) {
    const x = g.items[0], att = g.by.length ? g.by : x.near, aN = att.reduce((a, [, n]) => a + n, 0), dN = g.def.reduce((a, [, n]) => a + n, 0), pa = aN + dN ? Math.round(100 * aN / (aN + dN)) : 50;
    const ac = att.length ? color(att[0][0]) : TH_COL[g.lvl], dc = g.def.length ? color(g.def[0][0]) : "#8f8770";
    const comp = [["March", x.A], ["Nearby", x.P], ["Fights", x.B], ["Wounds", x.Wd], ["Front", x.L], ["Region", x.R]], ct = comp.reduce((a, [, v]) => a + v, 0) || 1;
    const CC = ["#ff5a3c", "#ff9a6a", "#C8352E", "#9c8a55", "#E8D9A8", "#6E7B3A"];
    return `<div class="wc-bar"><i style="width:${pa}%;background:${ac}"></i><i style="width:${100 - pa}%;background:${dc}"></i></div>` +
      `<div class="wc-grid"><div><b>Attackers</b></div><div><b>Defenders</b></div>` +
      `<div>${att.slice(0, 3).map(([f, n]) => `<b style="color:${color(f)}">${esc(f)} ×${n}</b>`).join("<br>") || "–"}</div><div>${g.def.slice(0, 3).map(([f, n]) => `<b style="color:${color(f)}">${esc(f)}</b> ${n}`).join("<br>")}</div></div>` +
      `<div class="wm-thcomp">${comp.map(([k, v], i) => v >= 0.1 ? `<i title="${k}" style="width:${(100 * v / ct).toFixed(1)}%;background:${CC[i]}"></i>` : "").join("")}</div>` +
      `<div class="wc-s wm-dim">${comp.filter(([, v]) => v >= 0.1).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(" · ")}</div>` +
      `<div class="wc-s">${g.raids.slice(0, 3).map(([y, l]) => `→ ${esc(y.c.name || "camp")} · <span style="color:${color(l.fac)}">${esc(l.fac)} ×${l.n}</span> ${l.ph} · ${l.dm} m${l.eta ? " · ETA " + mmss(l.eta) : ""}`).join("<br>") || `<span class="wm-dim">No capture march: ${g.tier === "inferred" ? "front and census pressure" : "hostile squads and fights nearby"}</span>`}</div>` +
      `<div class="wc-s wm-dim">${g.reg && g.reg.hg ? `${esc(g.region)}: hostile +${g.reg.hg} in ${ago(g.reg.span)}${g.reg.dd ? ", " + g.reg.dd + " dead 6 h" : ""} · ` : ""}Cluster ${TOUR.ti + 1}/${TOUR.torder.length} · ${g.tier}${W.thSrc !== "live" ? " · " + W.thSrc + (W.thSrc === "snapshot" ? " " + ago(T - W.thT) + " old" : "") : ""}</div>`;
  }

  /* ---------------- css ---------------- */
  function css() {
    const st = document.createElement("style"); st.id = "war-map-css";
    st.textContent = `
html.war-look .zh-pop{display:none!important}
html.war-look .zh-base,html.war-look .zh-base img,html.war-look .leaflet-tile-pane,html.war-look .leaflet-image-layer.zh-basemap{filter:grayscale(1) sepia(.25) brightness(.6)!important}
#war-btn{position:fixed;right:calc(70px + env(safe-area-inset-right));bottom:calc(196px + env(safe-area-inset-bottom));z-index:1200;width:52px;height:52px;border-radius:50%;
 border:2px solid #C8352E;background:rgba(14,13,10,.94);color:#efe6cc;font:800 11px/1 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.6);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:0}
#fabs #war-btn{position:static;width:46px;height:46px;min-width:44px;min-height:44px;box-shadow:none}
html.short #fabs #war-btn{width:40px;height:40px}html.vshort #fabs #war-btn{width:36px;height:36px;font-size:9.5px}
#war-btn .n{font:800 10px/1 system-ui;color:#ff5a3c}#war-btn.on{background:#3a1410}
html.wm-open #war-btn,html.wm-tour #war-btn{display:none!important}
#wm-dock{position:fixed;z-index:1240;display:flex;flex-direction:column;align-items:flex-start;gap:6px;pointer-events:none}
#wm-dock>*{pointer-events:auto}
#wm-dock .wm-card,#wm-dock .wm-status{position:static!important;left:auto;bottom:auto}
#wm-dock .wm-status{max-width:100%}
.wm-chip{font:900 10.5px/1 system-ui;letter-spacing:.06em;padding:3px 6px;border-radius:4px}
.wm-chip.live{background:#7FB02E;color:#10120a}.wm-chip.snap{background:#E0B43A;color:#141208}.wm-chip.part{background:#9c8a55;color:#141208}
.wm-tag.thr{color:#141208;background:#E0B43A}
.wc-nav button.wc-pp{font-size:13px}
@media(max-width:520px){.wc-top{flex-wrap:wrap}.wc-t{order:3;flex:0 0 100%!important;margin-top:4px}.wc-nav{margin-left:auto}.wc-nav button{width:40px;height:40px}}
html.wm-dock .wm-sheet{left:auto;right:0;bottom:0;max-height:none;border-radius:0;border:0;border-left:2px solid #C8352E;width:440px}
html.wm-dock body:not(.zh-cols) #map{right:440px!important;width:auto!important}
html.wm-dock body:not(.zh-cols) #fabs{right:450px!important}
html.wm-dock body:not(.zh-cols) #sheet{right:440px!important;width:auto!important}
html.wm-dock #alerts-panel,html.wm-dock #lf-panel{visibility:hidden!important}
html.wm-open.wm-phone .wm-card{display:none!important}
html.wm-open.wm-phone #fabs,html.wm-open.wm-phone .wm-status{visibility:hidden!important}
.wc-spd{display:flex;align-items:center;gap:4px;margin-top:6px;font:700 12px system-ui;color:#9c8a55}.wc-spd button{min-height:36px;min-width:58px;border-radius:8px;border:1px solid #3b382e;background:#1d1b16;color:#e9e1c8;font:700 12.5px system-ui}
.wc-spd button.on{border-color:#E0B43A;color:#141208;background:#E0B43A}
.wc-spd.wc-mix{flex-wrap:wrap}
#wm-card{flex-direction:column;overflow:hidden}#wm-card>*{flex:none}#wm-card>#wc-body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain}
html.wm-phone #wm-card{overflow-y:auto}html.wm-phone #wm-card>#wc-body{flex:none;overflow:visible}
.wc-ctl{display:flex;align-items:center;gap:4px;margin-top:5px}.wc-ctl .wc-prg{flex:1;min-width:0;font:800 12.5px system-ui;color:#E0B43A}
.wc-ctl button{min-height:34px;min-width:40px;border-radius:8px;border:1px solid #3b382e;background:#1d1b16;color:#e9e1c8;font:700 12.5px system-ui;padding:0 8px}
.wc-ctl .wc-exp{border-color:#E0B43A;color:#E0B43A}
.wc-nar{margin-top:5px;font:600 13.5px/1.4 system-ui;color:#f0e8cf}
.wc-tbl{display:grid;grid-template-columns:minmax(120px,1.2fr) 1fr 1fr;gap:1px 10px;margin-top:5px;font:12.5px/1.4 system-ui}.wc-tbl b{font-weight:800}
.wc-ev{margin-top:2px;font:12px/1.35 system-ui;color:#d6cdb2}.wc-ev>div{padding:1px 0;border-bottom:1px solid #24221b}
.wc-red{color:#ff5a3c}.wc-bk{border-top:1px solid #3b382e;padding-top:5px;color:#E0B43A}
html.wm-phone .wc-tbl{font-size:12px;grid-template-columns:minmax(96px,1.1fr) 1fr 1fr}html.wm-phone .wc-nar{font-size:12.5px}
.wm-units{position:absolute;left:0;top:0;pointer-events:none}
.wm-camp.hasCtr{opacity:0!important}
.wm-usvg{vertical-align:middle;margin:0 6px 0 0}
html:not(.wm-phone) .wm-arr.ph-assault{filter:drop-shadow(0 0 2px #ff5a3c)}
.wm-u{pointer-events:auto}.wm-u .bx{position:absolute;left:2px;top:8px;width:30px;height:18px;box-sizing:border-box;border:2px solid var(--c);background:rgba(14,13,9,.86);border-radius:2px;display:flex;align-items:center;justify-content:center;font:800 9.5px/1 system-ui;color:var(--c);letter-spacing:.3px;box-shadow:0 0 0 1px rgba(0,0,0,.6)}
.wm-u .bx.mv::after{content:"";position:absolute;right:-9px;top:2px;border:5px solid transparent;border-left:6px solid var(--c)}
.wm-u .bx.atk{background:var(--c);color:#12100b}
.wm-u .ech{position:absolute;top:-1px;left:0;right:0;text-align:center;font:900 9px/9px system-ui;letter-spacing:1px;text-shadow:0 0 2px #000,0 0 2px #000}
.wm-u .n{position:absolute;top:26px;left:-6px;right:-6px;text-align:center;font:800 9.5px/1 system-ui;color:#efe6cc;text-shadow:0 0 3px #000,0 0 2px #000}
.wm-blw{pointer-events:none}.wm-bl{position:absolute;left:0;top:9px;transform:translateX(-50%);white-space:nowrap;padding:0 4px;border-radius:3px;border-left:3px solid var(--c);background:rgba(14,13,9,.82);color:#efe6cc;font:800 9.5px/13px system-ui;letter-spacing:.3px}
.wm-camp.s-CONTESTED{background-image:repeating-linear-gradient(45deg,transparent 0 2px,rgba(255,90,60,.45) 2px 3px)}
.wm-bl.cfg{font-style:italic;opacity:.7}.wm-bl.con{border-color:#ff9a6a;color:#ffd0b8}
.wm-asx{width:14px;height:14px;margin:4px;transform:rotate(45deg);border:2px solid var(--s);background:var(--c);box-shadow:0 0 0 1px #000}.wm-asx.assault{animation:wmPulse 1.4s ease-in-out infinite}
@keyframes wmPulse{50%{box-shadow:0 0 0 5px rgba(255,90,60,.35)}}
.wm-as{position:absolute;left:11px;top:-24px;transform:translateX(-50%);white-space:nowrap;padding:1px 5px;border-radius:3px;background:rgba(14,13,9,.88);border:1px solid var(--s);color:var(--s);font:800 9.5px/12px system-ui;letter-spacing:.3px}
.wm-poi{width:16px;height:16px;transform:rotate(45deg);border:2px solid var(--c);background:rgba(14,13,9,.88);display:flex;align-items:center;justify-content:center;box-sizing:border-box}.wm-poi b{transform:rotate(-45deg);color:var(--c);font:900 10px/1 system-ui}
.wm-poit{position:absolute;left:21px;top:1px;white-space:nowrap;padding:0 4px;border-radius:3px;background:rgba(14,13,9,.82);color:var(--c);font:800 9px/14px system-ui;letter-spacing:.4px}
.wc-spd button.wc-rgnb{margin-left:6px;min-width:0;padding:0 10px}.wc-rgn{margin-top:4px;font:600 12px system-ui}.wc-rgnp{font-size:11px;margin-left:6px;vertical-align:middle}
.wc-grid{display:grid;grid-template-columns:1fr 1fr;gap:2px 12px;margin-top:5px;font:13px/1.35 system-ui}.wc-grid b{font-weight:800}
.wc-k{color:#9c8a55;font:700 11px system-ui;letter-spacing:.06em;text-transform:uppercase;margin-top:6px}
.wm-note{font:12px/1.35 system-ui;color:#E0B43A;background:rgba(224,180,58,.08);border:1px solid rgba(224,180,58,.3);border-radius:8px;padding:6px 8px;margin:4px 0}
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
.wm-status{position:fixed;left:8px;bottom:160px;z-index:1230;display:none;gap:6px;align-items:center;padding:4px 8px;border-radius:8px;
 background:rgba(12,11,9,.92);border:1px solid #3b382e;color:#cfc6a8;font:700 11.5px/1.2 system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:90vw}
.wm-status.on{display:flex}.wm-status .sat{background:#C8352E;color:#fff;padding:2px 6px;border-radius:4px}.wm-status .ok{color:#7FB02E}.wm-status .bad{color:#ff5a3c}
.wm-status .rp{background:#E0B43A;color:#141208;padding:2px 6px;border-radius:4px}
.wm-card{position:fixed;left:8px;bottom:190px;width:560px;z-index:1240;display:none;box-sizing:border-box;
 background:rgba(14,13,10,.96);color:#e9e1c8;border:2px solid #C8352E;border-radius:14px;padding:9px 12px 7px;font:13.5px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.6);overflow-y:auto}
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
.wm-camp.s-STALE{filter:none}.wm-tag .atkp{color:#ff5a3c;font-weight:900}.wm-camp.s-OFF{background:transparent;border:1px dashed var(--c)}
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
.wm-th{background:none!important;border:0!important;pointer-events:none}
.wm-th .r{position:absolute;left:0;top:0;transform:translate(-50%,-50%);border-radius:50%;
 -webkit-mask:radial-gradient(circle closest-side,transparent calc(100% - var(--w) - 1px),#000 calc(100% - var(--w))),repeating-conic-gradient(from -7deg,transparent 0 14deg,#000 14deg 90deg);-webkit-mask-composite:source-in;
 mask:radial-gradient(circle closest-side,transparent calc(100% - var(--w) - 1px),#000 calc(100% - var(--w))),repeating-conic-gradient(from -7deg,transparent 0 14deg,#000 14deg 90deg);mask-composite:intersect;
 filter:drop-shadow(0 0 1px #000) drop-shadow(0 0 1px #000)}
.wm-th .r.inf{background:none!important;border:2px dashed var(--c);-webkit-mask:none;mask:none;box-sizing:border-box;opacity:.8}
.wm-th .r.p{animation:wmth 2.4s ease-out infinite}
@keyframes wmth{0%{opacity:1}60%{opacity:.55}100%{opacity:1}}
.wm-th .tg{position:absolute;left:0}.wm-th .tg .wm-tag{top:0;transform:translate(-50%,3px)}
.wm-tag.th1{background:#E8D9A8;color:#141208}.wm-tag.th2{background:#ff9a6a;color:#141208}.wm-tag.th3{background:#ff5a3c;color:#fff}
.wm-thl{stroke-dasharray:10 7;animation:wmthl 1.2s linear infinite}.wm-thl.ph-march{stroke-dasharray:4 8;animation-duration:2.4s}.wm-thl.ph-assault{stroke-dasharray:none;animation:none}
@keyframes wmthl{to{stroke-dashoffset:-17}}
html.wm-phone .wm-thl,html.wm-tour .wm-thl{animation:none}
@media (prefers-reduced-motion:reduce){.wm-thl,.wm-th .r.p,.wm-bt .ring.p{animation:none}}
.wm-tha{background:none!important;border:0!important}
.wm-tha i{position:absolute;left:0;top:0;width:0;height:0;border-left:12px solid var(--c);border-top:6px solid transparent;border-bottom:6px solid transparent;transform-origin:0 0;filter:drop-shadow(0 0 1px #000)}
.wm-thbar{display:block;height:3px;background:#2a2820;border-radius:2px;margin-top:3px;overflow:hidden}.wm-thbar i{display:block;height:100%}
.wm-thcomp{display:flex;height:6px;border-radius:3px;overflow:hidden;margin-top:6px;background:#2a2820}.wm-thcomp i{display:block;height:100%}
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
    if (!on) { tourStop("off"); openSheet(false); }
    else { recompute(true); }
    layout();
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
  const sheetOpen = () => { const s = document.getElementById("wm-sheet"); return !!(s && s.classList.contains("open")); };
  function openSheet(on) {
    const s = document.getElementById("wm-sheet"); if (!s) return;
    s.classList.toggle("open", on); if (on) renderSheet(); layout();
  }
  function ui() {
    const b = document.createElement("button"); b.id = "war-btn"; b.className = "fab"; b.setAttribute("aria-label", "War map"); b.title = "War map";
    b.innerHTML = `<span>WAR</span><span class="n" id="war-btn-n">–</span>`;
    const fabs = document.getElementById("fabs"); if (fabs) fabs.insertBefore(b, fabs.firstChild); else document.body.appendChild(b);   // sits in the page's own button column
    const s = document.createElement("div"); s.className = "wm-sheet"; s.id = "wm-sheet";
    s.innerHTML = `<div class="wm-hd"><button class="wm-tab on" data-t="sitrep">SITREP</button><button class="wm-tab" data-t="threat">Threat</button><button class="wm-tab" data-t="fronts">Fronts</button><button class="wm-tab" data-t="battles">Battles</button><button class="wm-tab" data-t="layers">Layers</button><button class="wm-x" aria-label="Close">×</button></div><div class="wm-body" id="wm-body"></div>`;
    document.body.appendChild(s);
    // one dock, laid out by the browser: tour card above the status bar, so the two can never overlap whatever the card's height
    // (the WAR button lives in the page's own FAB column, also a flex column, and is hidden while the tour runs)
    const dk = document.createElement("div"); dk.id = "wm-dock"; document.body.appendChild(dk);
    const c = document.createElement("div"); c.id = "wm-card"; c.className = "wm-card"; dk.appendChild(c);
    const st = document.createElement("div"); st.className = "wm-status"; st.id = "wm-status"; dk.appendChild(st);
    // a tap whose button is replaced mid-press is lost: hold sheet re-renders for 1.5 s after any press inside it
    s.addEventListener("pointerdown", () => { W._sheetTouch = Date.now(); }, true);
    W.tab = "sitrep";
    b.onclick = (e) => { e.stopPropagation(); if (!W.on) setMode(true); openSheet(!sheetOpen()); };
    s.querySelector(".wm-x").onclick = () => openSheet(false);
    s.querySelectorAll(".wm-tab").forEach((t) => t.onclick = () => { W.tab = t.dataset.t; s.querySelectorAll(".wm-tab").forEach((x) => x.classList.toggle("on", x === t)); renderSheet(); });
    s.addEventListener("click", (e) => {
      const g = e.target.closest("[data-go]"); if (g) { const i = g.dataset.go.indexOf(":"); goTo(g.dataset.go.slice(0, i), g.dataset.go.slice(i + 1)); return; }
      const sp = e.target.closest("[data-spd]"); if (sp) { setSpeed(sp.dataset.spd); return; }
      const mx = e.target.closest("[data-mix]"); if (mx) { setMix(mx.dataset.mix); return; }
      const rg = e.target.closest("[data-rgn]"); if (rg) { setRegionOnly(!W.regionOnly); return; }
      const tb = e.target.closest("[data-tab]"); if (tb) { const t = s.querySelector(`.wm-tab[data-t="${tb.dataset.tab}"]`); if (t) t.click(); return; }
      const a = e.target.closest("[data-act]"); if (!a) return;
      const act = a.dataset.act;
      if (act === "tour") { if (TOUR.on) tourStop("off"); else tourStart(); }
      else if (act === "exit") setMode(false);
      else if (act === "live") { setReplay(null); }
      else if (act === "allflips") { W.allFlips = !W.allFlips; renderSheet(); }
    });
    s.addEventListener("change", (e) => {
      const t = e.target;
      if (t.id === "wm-thown") { W.thOwner = t.value; renderSheet(); return; }
      if (t.dataset.layer) { W.layers[t.dataset.layer] = t.checked; store.set("layers", W.layers);
        if (t.dataset.layer === "look") { document.documentElement.classList.toggle("war-look", t.checked); focusPage(t.checked); }
        if (t.dataset.layer === "grid") drawGrid(); else if (t.dataset.layer === "ral") drawRAL(); else renderAll(true); }
    });
    s.addEventListener("input", (e) => { if (e.target.id === "wm-rp") { const v = +e.target.value; setReplay(v === 0 ? null : now() - v * 60); } });
    c.addEventListener("click", (e) => {
      const sp = e.target.closest("[data-spd]"); if (sp) { setSpeed(sp.dataset.spd); return; }
      const mx = e.target.closest("[data-mix]"); if (mx) { setMix(mx.dataset.mix); return; }
      const rg = e.target.closest("[data-rgn]"); if (rg) { setRegionOnly(!W.regionOnly); return; }
      const k = e.target.closest("[data-k]"); if (!k) return; const kk = k.dataset.k;
      if (kk === "x") tourStop("off"); else if (kk === "p") tourPause(!TOUR.paused); else if (kk === "m") openSheet(true);
      else if (kk === "exp") { store.set("cexp", !W.cexp()); renderCard(); layout(); }
      else if (kk === "nf" || kk === "pf") { if (TOUR.mode === "conflict") cfStepFront(kk === "nf" ? 1 : -1); }
      else tourStepKey(+kk);
    });
    M().on("click", (e) => { if (!W.on || !W.layers.units) return; const d = unitAt(e.containerPoint);
      if (d) L.popup({ maxWidth: 300, className: "wm-upop" }).setLatLng(LLf(d.u, d.v)).setContent(unitPopup(d)).openOn(M()); });
    const m = M(), el = m.getContainer();
    const stop = () => { if (TOUR.on && now() - TOUR.startedAt > 0.6) tourStop("you moved the map"); };
    ["pointerdown", "touchstart", "wheel"].forEach((ev) => el.addEventListener(ev, stop, { passive: true }));
    m.on("dragstart", stop);
    let zl = 0; m.on("zoomend", () => { if (!W.on) return; drawCamps(W.replayStates); if (W._terrOv) W._terrOv.setOpacity(terrOpacity());
      const zi = m.getZoom() >= baseZ() + 1.5; if (zi !== zl) { zl = zi; drawLines(); } drawThreat(); });
    // v7: a pan only redraws what no longer covers the view (normally nothing); data that arrived mid-pan renders now
    m.on("moveend", () => { if (!W.on) return; if (W._dirty) { const f = W._dirty === 2; W._dirty = 0; const t0 = performance.now(); renderAll(f); W.perf.renderMs = Math.round(performance.now() - t0); } else ensureCover(); });
    document.addEventListener("keydown", (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || "")) return;
      if (e.key === "PageDown" || e.key === "PageUp") { e.preventDefault(); if (!W.on) setMode(true); tourStepKey(e.key === "PageDown" ? 1 : -1); }
      else if ((e.key === "End" || e.key === "Escape") && TOUR.on) { e.preventDefault(); tourStop("off"); }
      else if (e.key === " " && TOUR.on) { e.preventDefault(); tourPause(!TOUR.paused); }
      else if ((e.key === "+" || e.key === "=" || e.key === "-") && TOUR.on) { const ks = ["slow", "normal", "fast"], i = ks.indexOf(W.speed); setSpeed(ks[clamp(i + (e.key === "-" ? -1 : 1), 0, 2)]); }
    });
    window.addEventListener("resize", () => { clearTimeout(W._lt); W._lt = setTimeout(layout, 80); });
    // v7: Leaflet toggles body.leaflet-dragging at every drag start/end; re-laying out (getBoundingClientRect x6) then was a forced reflow per drag
    const bodyCls = () => document.body.className.replace(/\bleaflet-dragging\b/g, "").replace(/\s+/g, " ").trim();
    let lastCls = bodyCls();
    try { new MutationObserver(() => { const c = bodyCls(); if (c === lastCls) return; lastCls = c; layout(); }).observe(document.body, { attributes: true, attributeFilter: ["class"] }); } catch (e) { /* old browser */ }
  }

  /* ---------------- layout: panel docked as a column on desktop; card + status inside the visible map, clear of FABs ---------------- */
  function chromeTop() { const fl = document.getElementById("filters") || document.getElementById("topbar"); return fl ? Math.round(fl.getBoundingClientRect().bottom) + 6 : 110; }
  function layout() {
    const m = M(); if (!m) return;
    const html = document.documentElement, Wd = window.innerWidth, Hd = window.innerHeight, desk = Wd >= 900, open = sheetOpen() && W.on;
    const dock = desk && open, wasDock = html.classList.contains("wm-dock");
    html.classList.toggle("wm-dock", dock); html.classList.toggle("wm-open", open); html.classList.toggle("wm-phone", !desk); html.classList.toggle("wm-tour", !!TOUR.on);
    const sh = document.getElementById("wm-sheet"), cols = document.body.classList.contains("zh-cols");
    if (sh) {
      if (dock) { const top = cols ? (parseInt(getComputedStyle(document.body).getPropertyValue("--zh-col-t")) || chromeTop()) : chromeTop();
        sh.style.top = top + "px"; sh.style.width = cols ? getComputedStyle(document.body).getPropertyValue("--zh-col-r").trim() || "440px" : "440px"; }
      else { sh.style.top = ""; sh.style.width = ""; }
    }
    if (dock !== wasDock) { const refit = () => { m.invalidateSize({ pan: false }); if (!TOUR.on && typeof fitOverview === "function" && m.getZoom() <= baseZ() + 0.6) try { fitOverview(true); } catch (e) { /* page helper */ } };
      refit(); setTimeout(refit, 150); }
    const mr = m.getContainer().getBoundingClientRect();
    let bottom = Math.min(mr.bottom, Hd), right = Math.min(mr.right, Wd), top = Math.max(mr.top, chromeTop());
    const ps = document.getElementById("sheet");
    if (ps) { const r = ps.getBoundingClientRect(); if (r.height > 0 && r.top < bottom && r.right > mr.left + 40 && r.left < mr.right - 40) bottom = Math.min(bottom, r.top); }
    if (!desk && open && sh) { const r = sh.getBoundingClientRect(); if (r.height) bottom = Math.min(bottom, r.top); }
    const fabs = document.getElementById("fabs");
    if (fabs) { const r = fabs.getBoundingClientRect(); if (r.width && r.left < right) right = Math.min(right, r.left - 6); }
    const st = document.getElementById("wm-status"), c = document.getElementById("wm-card"), dk = document.getElementById("wm-dock");
    const left = Math.max(mr.left, 0) + 8, avail = Math.max(200, right - left - 4);
    if (dk) { dk.style.left = left + "px"; dk.style.bottom = (Hd - bottom + 6) + "px"; dk.style.width = avail + "px"; }
    const stH = st && st.offsetHeight ? st.offsetHeight + 6 : 0;
    if (c) { const ex = W.cexp(); c.style.width = Math.min(desk ? (ex ? 560 : 600) : 9999, avail) + "px";
      c.style.maxHeight = Math.max(140, Math.min(desk ? (ex ? Math.round((bottom - top) * 0.72) : 420) : ex ? Math.round(Hd * 0.46) : 300, bottom - top - stH - 80)) + "px"; }
    W.view = { top, bottom, left: mr.left, right, desk };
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
  function renderSheet(fromPoll) {
    const body = document.getElementById("wm-body"); if (!body || !document.getElementById("wm-sheet").classList.contains("open")) return;
    if (fromPoll && Date.now() - (W._sheetTouch || 0) < 1500) return;   // a press is in progress: don't swap its button out
    const mode = feedMode(), snapRows = (W.rowsAny || []).length > 0;
    const T = W.replayT || now(); let h = "";
    const tourBtn = `<div style="display:flex;gap:6px;margin:4px 0 2px"><button class="wm-btn${TOUR.on ? " on" : ""}" data-act="tour" style="flex:1">${TOUR.on ? "■ Stop war tour" : `▶ War tour (${({ conflict: "front by front, every battle", mixed: "threat + fronts + fights", ops: "assaults, threats, bases", threat: "threat", fronts: "fronts", sweep: "front sweep" })[W.tourMix] || "mixed"})`}</button><button class="wm-btn" data-act="exit">Exit war map</button></div>`;
    if (W.tab === "sitrep") {
      const alive = census(), sat = alive && alive >= POP_CAP * SAT_FRAC, DT = dataTime(), stale = now() - DT > 900;
      h += tourBtn + speedRow() + regionNote() + opsSitrep();
      const thHtml = thSitrep(mode);
      if (stale) h += `<div class="wm-note">Game not running: newest data is from <b>${etTime(DT)}</b> (${ago(now() - DT)} ago). Everything below is as of then; it goes live again when the logger sees a session.</div>`;
      h += `<div class="wm-s">${alive ? `Census <b>${alive.toLocaleString()}</b> / ${POP_CAP.toLocaleString()} cap${sat ? ` · <b style="color:#ff5a3c">SATURATED</b>: refills and attacks can stall, so a still front may be frozen, not a stalemate` : ""}` : "Census not in feed"} · ${W.hostile.size} hostile pairs${W.warEvidence && W.warEvidence.length ? " (" + W.warEvidence.length + " from war deaths)" : ""}</div>`;
      h += thHtml;
      // captures: live ones first, then what the first live look / last squad snapshot found against the config owners
      h += `<div class="wm-h">Captures and camp flips</div>`;
      const capRow = (e, how) => `<div class="wm-row" style="min-height:40px"><div class="wm-main"><div class="wm-t" style="font-size:13.5px">${esc(e.name)} <span class="wm-dim">${e.grid}</span></div><div class="wm-s">${how}</div></div><button class="wm-go" data-go="p:${e.u},${e.v}">Go</button></div>`;
      const caps = W.captures.filter((e) => e.type === "captured" || e.type === "vacant" || e.type === "activated").slice(0, 6);
      const found = W.found || [];
      const watched = W.camps.filter((c) => c.kind !== "mutant").length;
      if (!snapRows && !caps.length) {
        h += `<div class="wm-dim">Captures need the home squad feed${GH_PAGES ? ", which this copy doesn't publish" : " (not received yet)"}. Camp colours here are <b>config owners</b>, not observed ones${W.zpCaptures != null ? `. ZonePulse logged ${W.zpCaptures} lair captures last session` : ""}.</div>`;
        const nearCamp = recentFights(24).filter((f) => !f.approx && nearestCamp(f.u, f.v, 400, (c) => c.kind !== "mutant")).slice(0, 5);
        if (nearCamp.length) h += `<div class="wm-k" style="margin-top:4px">Recent fights near camps (24 h)</div>` + nearCamp.map((f) => { const c = nearestCamp(f.u, f.v, 400, (x) => x.kind !== "mutant");
          return capRow({ name: c.name || c.region || "camp", grid: gridRef(c.u, c.v), u: f.u, v: f.v }, `${f.fs.slice(0, 2).map((x) => `<span style="color:${color(x)}">${esc(x)}</span>`).join(" × ")} · ${f.dead} dead · ${etTime(f.t)}`); }).join("");
      } else {
        h += caps.map((e) => capRow(e, `${e.type === "captured" ? `<span style="color:${color(e.from)}">${esc(e.from)}</span> → <b style="color:${color(e.to)}">${esc(e.to)}</b>` : e.type === "vacant" ? `<span style="color:${color(e.from)}">${esc(e.from)}</span> gone · VACANT` : `switched on · <b style="color:${color(e.to)}">${esc(e.to)}</b>`} · ${ago(now() - e.t)} ago${e.src ? " · " + esc(e.src) : ""}`)).join("");
        if (!caps.length && mode === "live") h += `<div class="wm-dim">Watching ${watched} camps. No capture yet this session: a capture needs settled hostile squads holding the camp for 60 s (45 s when a capture march targets it).</div>`;
        if (found.length && mode === "live") {
          h += `<div class="wm-k" style="margin-top:4px">Changed since game start (first live look, ${found.length})</div>`;
          h += found.slice(0, W.allFlips ? 60 : 4).map((e) => capRow(e, `held by <b style="color:${color(e.to)}">${esc(e.to)}</b> (config: <span style="color:${color(e.from)}">${esc(e.from)}</span>)${e.n ? " · " + e.n + " men" : ""} · taken before this page was watching`)).join("");
        }
        const fl = W.flips || [];
        if (fl.length && mode !== "live") {
          h += `<div class="wm-dim" style="margin:3px 0">${W.flipCamps} camps at ${fl.length} sites held by a faction hostile to their config owner in the last squad snapshot (${etTime(fl[0].t)}), counting settled squads only:</div>`;
          h += fl.slice(0, W.allFlips ? 60 : 6).map((e) => capRow(e, `now <b style="color:${color(e.to)}">${esc(e.to)}</b> · ${e.n} men · ${e.camps} camp${e.camps > 1 ? "s" : ""}, config: ${Object.entries(e.froms || { [e.from]: 1 }).sort((x, y) => y[1] - x[1]).map(([f, n]) => `<span style="color:${color(f)}">${esc(f)}</span>${e.camps > 1 ? " " + n : ""}`).join(", ")}`)).join("");
        } else if (!caps.length && !found.length && mode !== "live") h += `<div class="wm-dim">The last squad snapshot shows no camp held by a hostile faction. ZonePulse logged ${W.zpCaptures != null ? W.zpCaptures : "no"} lair captures last session.</div>`;
        if (fl.length > 6 || found.length > 4) h += `<button class="wm-btn" data-act="allflips" style="width:100%;margin-top:4px">${W.allFlips ? "Show fewer" : "Show all"}</button>`;
      }
      // threatened camps (capture marches) and squads licking their wounds (ZonePulse loss acts)
      if (snapRows) {
        const lr = new Map();
        for (const r of W.rowsAny) if (r.loss && !r.mut) { const k = r.fac + "|" + r.region; const e = lr.get(k) || { fac: r.fac, region: r.region, lost: 0, of: 0, sq: 0, u: r.u, v: r.v }; e.lost += r.loss.lost; e.of += r.loss.of; e.sq++; lr.set(k, e); }
        const lv = [...lr.values()].sort((a, b) => b.lost - a.lost);
        if (lv.length) h += `<div class="wm-k" style="margin-top:4px">Squads resting after losses (${mode === "live" ? "now" : "as of " + etTime(W.sqT)})</div>` +
          lv.slice(0, 5).map((e) => capRow({ name: e.region || gridRef(e.u, e.v), grid: gridRef(e.u, e.v), u: e.u, v: e.v }, `<b style="color:${color(e.fac)}">${esc(e.fac)}</b> · ${e.sq} squad${e.sq > 1 ? "s" : ""} lost ${e.lost} of ${e.of}`)).join("");
      }
      h += `<div class="wm-h">Battles and fights, last 6 h of data</div>`;
      const act = W.battles.filter((b) => b.state !== "ended").slice(0, 4);
      const FT = feedNow(), asOf = mode === "live" ? "" : " (as of " + etTime(FT) + ")";
      h += act.map((b) => `<div class="wm-row"><div class="wm-main"><div class="wm-t">${esc(battleLabel(b))}</div><div class="wm-s"><span class="wm-pill" style="--c:${b.state === "active" ? "#ff5a3c" : "#E0B43A"}">${b.state.toUpperCase()}</span>${b.lost} lost · ${b.grid}${b.camp && b.camp.name ? " · " + esc(b.camp.name) : ""} · ${ago(FT - b.last)} before${asOf}</div></div><button class="wm-go" data-go="b:${esc(b.id)}">Go</button></div>`).join("");
      if (!act.length) { const lb = W.battles[0]; h += `<div class="wm-dim">No fights in the last 10 min${asOf}.${lb ? ` Last placed battle: ${esc(battleLabel(lb))}, ${etTime(lb.last)} <button class="wm-go" data-go="b:${esc(lb.id)}" style="min-height:30px">Go</button>` : ""}</div>`; }
      const rf = recentFights(6).slice(0, act.length ? 6 : 8);
      h += rf.map((f) => `<div class="wm-row"><div class="wm-main"><div class="wm-t">${f.fs.slice(0, 3).map((x) => `<span style="color:${color(x)}">${esc(x)}</span>`).join(" × ") || "Fight"}</div><div class="wm-s">${f.dead} dead${f.n > 1 ? " in " + f.n + " reports" : ""} · ${esc(f.where || gridRef(f.u, f.v))}${f.approx ? " (region-level)" : ""} · ${etTime(f.t)}</div></div><button class="wm-go" data-go="p:${f.u},${f.v}">Go</button></div>`).join("");
      if (!act.length && !rf.length) h += `<div class="wm-dim">No fight reports in the last 6 h of data (newest data ${etTime(dataTime())}).</div>`;
      const fc = {}; for (const c of W.camps) if (c.kind !== "mutant" && holds(c.st)) fc[c.st.owner] = (fc[c.st.owner] || 0) + 1;
      const agents = censusByFaction(), area = (W.terr && W.terr.area) || {}, hl = histLast(), hs = hl ? W.hist.snaps.filter((s) => hl.t - s.t <= 6 * 3600) : [];
      const facs = Object.keys(PAL).filter((f) => f !== "Mutants" && f !== "Unknown" && (fc[f] || agents[f])).sort((a, b) => (fc[b] || 0) - (fc[a] || 0));
      h += `<div class="wm-h">Factions</div><table class="wm-tbl"><tr><th>Faction</th><th>Camps</th><th>km²</th><th>Agents</th><th>6 h trend</th></tr>` +
        facs.map((f) => { const v = hs.map((s) => s.fac[f] || 0), d = v.length > 1 ? v[v.length - 1] - v[0] : 0;
          return `<tr><td><b style="color:${color(f)}">${esc(f)}</b></td><td>${fc[f] || 0}</td><td>${(area[f] || 0).toFixed(1)}</td><td>${agents[f] || "–"}</td><td>${spark(v)} <span class="wm-dim">${d > 0 ? "+" : ""}${v.length > 1 ? d : ""}</span></td></tr>`; }).join("") + `</table>`;
      h += `<div class="wm-dim">Agents and 6 h trend: census from the logger's data.json snapshots (${hs.length} in the last 6 h of data).</div>`;
      h += `<div class="wm-h">Radio</div><div class="wm-tick">${ticker().map((t) => `<div><span class="wm-dim">${ago(now() - t.t)}</span> ${esc(t.text)}</div>`).join("") || `<div class="wm-dim">No radio lines in the feed.</div>`}</div>`;
    } else if (W.tab === "threat") {
      h += tourBtn + speedRow() + regionNote() + thTab();
    } else if (W.tab === "fronts") {
      h += tourBtn;
      h += `<div class="wm-h">Hostile fronts (computed from territory)</div>`;
      h += W.fronts.length ? W.fronts.slice(0, 20).map((f, i) => `<div class="wm-row"><div class="wm-main"><div class="wm-t"><span style="color:${color(f.a)}">${esc(f.a)}</span> ✕ <span style="color:${color(f.b)}">${esc(f.b)}</span></div><div class="wm-s">${(f.lenM / 1000).toFixed(1)} km · ${gridRef(...f.mid)} · ${f.battles.length ? f.battles.length + " battle" + (f.battles.length > 1 ? "s" : "") + " · " : ""}${f.gain ? "pushing: " + esc(f.gain) + (f.gainSrc === "census" ? " (census trend)" : "") : mode === "live" ? "holding" : "pressure needs the live feed"}</div></div><button class="wm-go" data-go="f:${esc(f.key)}@${Math.round(f.mid[0])},${Math.round(f.mid[1])}">Go</button></div>`).join("")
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
      h += list.concat(scars.slice(0, 10)).map((b) => `<div class="wm-row"><div class="wm-main"><div class="wm-t">${esc(battleLabel(b))}</div><div class="wm-s"><span class="wm-pill" style="--c:${b.state === "active" ? "#ff5a3c" : b.state === "cooling" ? "#E0B43A" : "#8f8770"}">${b.state.toUpperCase()}</span>${b.lost} lost · ${b.pins} reports · ${b.grid}${b.camp && b.camp.name ? " · " + esc(b.camp.name) : ""} · ${ago(T - b.last)} ago</div></div><button class="wm-go" data-go="b:${esc(b.id)}">Go</button></div>`).join("") || `<div class="wm-dim">No placed battles in the last 24 h of stored reports${mode === "live" ? "" : " (as of " + etTime(feedNow()) + ")"}. Region-level fights are in SITREP.</div>`;
    } else {
      const L_ = [["territory", "Territory (influence)"], ["contested", "Contested hatching"], ["fronts", "Front lines + pressure barbs"], ["borders", "Allied / neutral borders (dotted)"], ["camps", "Camps"], ["mutants", "Mutant lairs (grey hatched)"], ["battles", "Battles"], ["scars", "Battle scars (history)"], ["threat", "Threat rings + tags (pressure per camp)"], ["thlinks", "Threat links (marches, pressure axes)"], ["thzones", "Pressure zones (isolines 15 / 35 / 60)"], ["units", GH_PAGES ? "Units (tracker squads only on this copy)" : "Units: squad counters, garrisons, task forces"], ["unitlabels", "Unit labels: strength, callsigns"], ["fog", "No-spoiler bubble: hide live units within 400 m of you"], ["bases", "Base holders (faction + garrison under each base)"], ["assaults", GH_PAGES ? "Active assaults (live feed only; not on this copy)" : "Active assaults (capture marches → target camp)"], ["poi", "War points of interest (contested, captures, lairs, losses)"], ["forces", GH_PAGES ? "Forces (live feed only; not on this copy)" : "Forces (big moving squads + capture marches)"], ["grid", "Lettered 1 km grid"], ["ring", "Online radius ring"], ["ral", "Real A-Life front areas"], ["look", "War look: desaturated map, page layers hidden"]];
      h += L_.map(([k, t]) => `<label class="wm-tg"><span>${t}</span><input type="checkbox" data-layer="${k}"${W.layers[k] ? " checked" : ""}></label>`).join("");
      h += `<div class="wm-dim" style="margin-top:8px">Territory: 50 m grid, Gaussian influence per camp (σ 350 m camps, 500 m bases), weighted by camp type, garrison and confidence. Fronts: zero line between hostile pairs (RAL doctrine + live war deaths). All worked out in this browser from the logger's existing feeds.</div>`;
    }
    if (h === body._h) return; body.innerHTML = body._h = h;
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
    { const md = feedMode(); p.push(md === "live" ? `<span class="wm-chip live">LIVE</span>` : md === "partial" ? `<span class="wm-chip part">PARTIAL</span>` : `<span class="wm-chip snap">SNAPSHOT</span>`); }
    if (W.replayT) p.push(`<span class="rp">REPLAY −${ago(T - W.replayT)}</span>`);
    if (TOUR.on) p.push(`tour: ${TOUR.paused ? "paused" : SPEED_LABEL[W.speed]}`);
    const sqT = W.sqT || 0;
    p.push(sqFresh() ? `<span class="ok">● squads live</span>` : (W.rowsAny && W.rowsAny.length ? `<span class="bad">● squads ${ago(T - sqT)} old (game not running)</span>` : (GH_PAGES ? `owners = config + fight reports` : `<span class="bad">● squad feed not received</span>`)));
    { const DT = dataTime(); p.push(T - DT > 900 ? `data as of ${etTime(DT)}` : `data ${dAge != null ? ago(dAge) : "–"}`); }
    if (alive) p.push(sat ? `<span class="sat">SATURATED ${alive.toLocaleString()}/${POP_CAP.toLocaleString()}</span>` : `${alive.toLocaleString()}/${POP_CAP.toLocaleString()}`);
    const nb = W.battles.filter((b) => b.state === "active").length;
    if (nb || feedMode() === "live") p.push(`${nb} battle${nb === 1 ? "" : "s"}`);
    else { const lb = W.battles[0]; p.push(lb ? `last fight ${etTime(lb.last)}` : `no placed fights 24 h`); }
    p.push(`${W.fronts.length} fronts`);
    if (!(D && D.player && D.player.u != null)) p.push(`<span class="wm-dim">no player pos</span>`);
    el.innerHTML = p.join(" · ");
    const bn = document.getElementById("war-btn-n"); if (bn) bn.textContent = nb ? nb + " ⚔" : W.fronts.length + "";
  }
  function setReplay(T) {
    W.replayT = T; if (T) tourStop("off");
    W.battles = buildBattles(T || undefined);
    W.replayStates = T ? campStatesAt(T) : null;
    W.replayTh = T ? thFromSnap(T) : null;
    W.terr = computeTerritory(W.replayStates || undefined);
    const fr = computeFronts(W.terr); W.fronts = fr.fronts; W.borders = fr.borders;
    renderAll(); renderStatus();
    const b = document.querySelector('.wm-replay .wm-btn'); if (b) b.classList.toggle("on", !!T);
  }

  /* ---------------- war tour: computed fronts + battle records, constant zoom, cached per-front data ---------------- */
  // FightCam rules (Kai approved): ActiveS 90, score = recent deaths*3 + deaths + joined*0.5 + reports + (sides-1)*2 - age/30,
  // -3 one-sided. Speeds (Kai, 29 Nov): slow is the default, about half the old pace, 45-60 s per front, gentle glides.
  const SPEEDS = {
    slow:   { pan: [45, 60], glide: 6,   dwell: 45, orbit: 110, perKm: 22 },
    normal: { pan: [28, 40], glide: 4,   dwell: 30, orbit: 75,  perKm: 14 },
    fast:   { pan: [16, 24], glide: 2.5, dwell: 20, orbit: 50,  perKm: 8 } };
  W.speed = SPEEDS[store.get("speed", "slow")] ? store.get("speed", "slow") : "slow";
  const SP = () => SPEEDS[W.speed];
  const SPEED_LABEL = { slow: "0.5× slow", normal: "1×", fast: "2×" };
  const FC = { ActiveS: 90, NotableScore: 4, SingleFightMaxS: 75 };
  const TOUR = { on: false, mode: null, startedAt: 0, order: [], fi: -1, list: [], xi: 0, cur: null, since: 0, seen: new Set(),
    cooldownUntil: 0, timers: [], tick: null, paused: false, phase: "", phaseT0: 0, phaseLen: 1, angle0: 0, manual: false, z: null, jumps: [] };
  W.tourState = TOUR;
  function setSpeed(k) {
    if (!SPEEDS[k]) return; W.speed = k; store.set("speed", k);
    document.querySelectorAll("[data-spd]").forEach((b) => b.classList.toggle("on", b.dataset.spd === k));
    if (TOUR.on && !TOUR.paused && TOUR.mode === "front") goFront(TOUR.fi);   // restart this front at the new pace
    if (TOUR.on && !TOUR.paused && TOUR.mode === "sweep") { const fi = TOUR.sw ? TOUR.sw.pts[TOUR.si || 0].fi : 0; TOUR.sw = sweepPlan(); TOUR.si = 0; if (TOUR.sw) sweepStepFront(Math.min(fi, TOUR.sw.order.length - 1)); }
    renderStatus();
  }
  const MIXES = ["conflict", "mixed", "ops", "threat", "fronts", "sweep"];
  W.tourMix = MIXES.includes(store.get("mix9", "conflict")) ? store.get("mix9", "conflict") : "conflict";   // v9: "By front" is the default
  /* ---------------- "This region only": restrict tour stops to the player's current region ---------------- */
  W.regionOnly = store.get("rgn", false) === true;
  // region of a map point = weighted vote of the nearest named camps (camp regions are what every stop is labelled with)
  function regionAt(u, v) {
    const best = [];
    for (const c of W.camps || []) {
      if (!c.region || c.region === "Somewhere in the Zone") continue;
      const d = (c.u - u) * (c.u - u) + (c.v - v) * (c.v - v);
      if (best.length < 5) { best.push([d, c.region]); best.sort((a, b) => a[0] - b[0]); }
      else if (d < best[4][0]) { best[4] = [d, c.region]; best.sort((a, b) => a[0] - b[0]); }
    }
    if (!best.length || Math.sqrt(best[0][0]) > m2px(2500)) return null;
    const w = new Map(); for (const [d, r] of best) w.set(r, (w.get(r) || 0) + 1 / (Math.sqrt(d) + m2px(50)));
    return [...w.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  W.regionAt = regionAt;
  function playerRegion() {
    const D = dataObj(), p = D && D.player;
    if (!p || p.u == null || p.v == null) return null;
    const k = p.u + "," + p.v + "," + (W.camps || []).length;
    if (W._prK !== k) { W._prK = k; W._pr = regionAt(p.u, p.v); }
    return W._pr;
  }
  W.playerRegion = playerRegion;
  W.tourStops = (R) => { R = R === undefined ? tourRegion() : R; return { region: R, fronts: (W.frontOrder || []).filter((f) => frontInRegion(f, R)).length, clusters: (W.thClusters || []).filter((g) => g.s >= TH.TOUR_MIN && clusterInRegion(g, R)).length, fights: fcRanked().filter((b) => inRegion(b.u, b.v, R)).length }; };
  const tourRegion = () => W.regionOnly ? playerRegion() : null;   // null = whole Zone
  const inRegion = (u, v, R) => !R || regionAt(u, v) === R;
  function frontInRegion(f, R) {
    if (!R) return true;
    if (f._rgK !== R + "|" + f.pts.length) { f._rgK = R + "|" + f.pts.length; const st = Math.max(1, Math.floor(f.pts.length / 8)); f._rgIn = inRegion(f.mid[0], f.mid[1], R) || f.pts.some((p, i) => i % st === 0 && regionAt(p[0], p[1]) === R); }
    return f._rgIn;
  }
  const clusterInRegion = (g, R) => !R || g.region === R || g.items.some((x) => x.c && x.c.region === R) || inRegion(g.cu, g.cv, R);
  const tourClusters = () => { const R = tourRegion(); return (W.thClusters || []).filter((g) => g.s >= TH.TOUR_MIN && clusterInRegion(g, R)); };
  const tourFights = () => { const R = tourRegion(), r = fcRanked(); return R ? r.filter((b) => inRegion(b.u, b.v, R)) : r; };
  function regionNote() {
    if (!W.regionOnly) return "";
    const R = playerRegion();
    return R ? `<div class="wm-dim wc-rgn">Touring <b>${esc(R)}</b> only (player's ${feedMode() === "live" ? "current" : "last known"} region)</div>`
      : `<div class="wm-dim wc-rgn">Player region unknown, so touring the whole Zone</div>`;
  }
  function setRegionOnly(on) {
    W.regionOnly = !!on; store.set("rgn", W.regionOnly);
    if (TOUR.on && !TOUR.paused) startMix(W.tourMix !== "sweep" && W.tourMix !== "conflict");
    renderSheet(); renderCard();
  }
  function startMix(withFights) {   // (re)start the tour in the selected mode
    TOUR.order = []; TOUR.torder = []; TOUR.olist = []; TOUR.sw = null; TOUR.cp = null;
    if (W.tourMix === "sweep") return goSweep(null);
    if (W.tourMix === "conflict") return goConflict(null);
    const r = withFights ? tourFights() : [];
    if (r.length) { TOUR.list = r; return goFight(0); }
    if (W.tourMix === "ops") return goOps(0);
    if (W.tourMix !== "fronts" && tourClusters().length) return goThreat(0);
    goFront(0, true);
  }
  function setMix(k) { if (!MIXES.includes(k)) return; W.tourMix = k; store.set("mix9", k); document.querySelectorAll("[data-mix]").forEach((b) => b.classList.toggle("on", b.dataset.mix === k)); if (TOUR.on && !TOUR.paused && (TOUR.mode !== "fight" || k === "sweep" || k === "conflict")) startMix(false); renderCard(); }
  const speedRow = () => `<div class="wc-spd">Tour speed ${["slow", "normal", "fast"].map((k) => `<button data-spd="${k}" class="${W.speed === k ? "on" : ""}">${SPEED_LABEL[k]}</button>`).join("")}</div>` +
    `<div class="wc-spd wc-mix">Tour ${[["conflict", "By front"], ["mixed", "Mixed"], ["ops", "Ops"], ["threat", "Threat"], ["fronts", "Fronts"], ["sweep", "Front sweep"]].map(([k, t]) => `<button data-mix="${k}" class="${W.tourMix === k ? "on" : ""}">${t}</button>`).join("")}<button data-rgn="1" class="wc-rgnb${W.regionOnly ? " on" : ""}" aria-pressed="${W.regionOnly}" title="Only tour fronts, threatened camps and fights in the region the player is in">This region</button></div>`;
  function tourPause(on) {
    if (!TOUR.on) return;
    TOUR.paused = !!on;
    if (on) { clearTimers(); TOUR.pausedPhase = TOUR.phase; phase("paused", 1); }
    else if (TOUR.mode === "fight") goFight(TOUR.xi, TOUR.manual); else if (TOUR.mode === "threat") goThreat(TOUR.ti || 0);
    else if (TOUR.mode === "ops") goOps(TOUR.oi || 0); else if (TOUR.mode === "sweep") goSweep(TOUR.si || 0); else if (TOUR.mode === "conflict") goConflict(TOUR.cp ? TOUR.cp.ci : null, TOUR.cp ? TOUR.cp.bi : -1); else if (!TOUR.mode) startMix(false); else goFront(TOUR.fi < 0 ? 0 : TOUR.fi);
    renderCard(); renderStatus();
  }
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
  function frontOrder() {   // hottest first; cached at recompute so a jump never waits on it
    const thNear = (f) => (W.thClusters || []).filter((g) => g.s >= 35 && f.pts.some((p) => dpx(p, [g.cu, g.cv]) < m2px(1000))).reduce((a, g) => a + g.s, 0);
    const heat = (f) => thNear(f) * 0.5 + f.battles.filter((b) => b.state === "active").length * 100 + f.battles.length * 20 + (f.gain ? 10 : 0) + ((f.facts && f.facts.fights.length) || 0) * 3 + Math.min(9, f.lenM / 1000);
    return W.fronts.filter((f) => f.lenM >= 400).slice().sort((a, b) => heat(b) - heat(a)).slice(0, 14);
  }
  function clearTimers() { TOUR.timers.forEach(clearTimeout); TOUR.timers = []; const m = M(); if (m) m.stop(); }
  function later(fn, s) { TOUR.timers.push(setTimeout(() => { if (TOUR.on) fn(); }, s * 1000)); }
  function viewCenter(u, v, z, ox, oy) {   // put the target in the clear band between the top chrome and the card
    const m = M(), card = document.getElementById("wm-card"), H = m.getSize().y, cr = m.getContainer().getBoundingClientRect();
    const top = Math.max(10, chromeTop() - cr.top) + 10;
    const kr = card && card.style.display !== "none" ? card.getBoundingClientRect() : null;
    const cardTop = kr && kr.height > 40 ? kr.top - cr.top : H - 300, Wm = m.getSize().x;
    if (kr && kr.height > 40 && W.view && W.view.desk && cardTop < H * 0.55 && Wm - (kr.right - cr.left) > 360) {   // v9: tall panel -> aim right of it
      const right = kr.right - cr.left, dx = Wm / 2 - (right + Wm) / 2, dy2 = H / 2 - (top + H) / 2;
      return m.unproject(m.project(LLf(u, v), z).add([dx + (ox || 0), dy2 + (oy || 0)]), z);
    }
    const dy = H / 2 - (top + Math.max(top + 60, cardTop)) / 2;
    return m.unproject(m.project(LLf(u, v), z).add([ox || 0, dy + (oy || 0)]), z);
  }
  const baseZ = () => ((typeof S !== "undefined" && S.fitZoom) || M().getMinZoom());
  function phase(n, len) { TOUR.phase = n; TOUR.phaseT0 = now(); TOUR.phaseLen = len; }
  function samplePath(pts, n) {
    const L_ = lenCells(pts), out = []; if (pts.length < 2 || !L_) return [pts[0]];
    for (let k = 0; k < n; k++) {
      const want = L_ * k / (n - 1); let acc = 0;
      for (let i = 1; i < pts.length; i++) { const d = dpx(pts[i], pts[i - 1]); if (acc + d >= want || i === pts.length - 1) { const t = d ? clamp((want - acc) / d, 0, 1) : 0; out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]); break; } acc += d; }
    }
    return out;
  }
  // one zoom for the whole tour: moving between fronts is a pure pan (no zoom-out/in, no re-render of the page layers)
  /* v8: the tour zoom must sit on the map's zoomSnap grid (0.25). baseZ() is the fractional fit zoom (e.g. -1.06), so
     TOUR.z was 1.94 while Leaflet snapped the map to 2.00; every glide then saw a "zoom change" and used flyTo, which
     re-runs map._move() (zoom + move events: every marker, canvas and SVG repositioned) on every frame -> the constant
     10-20 fps micro-stutter. On the grid, every same-zoom glide is a panTo: one composited, sub-pixel CSS transform of
     the map pane per frame, with nothing else redrawn until moveend. */
  function snapZ(z) {
    const m = M(), s = (m && m.options.zoomSnap) || 0; if (!s) return z;
    const q = Math.round(z / s) * s; return m && q > m.getMaxZoom() ? q - s : q;
  }
  /* v8 glide: the map pane is moved by ONE Web Animation on its transform, which Chrome runs on the compositor thread at
     display rate with sub-pixel interpolation. The main thread does nothing per frame (Leaflet's own panTo sets the
     transform from JS every frame: a main-thread frame + re-layerize each time). Leaflet's state jumps to the end at the
     start (as its own pan does at moveend); markers for the landing view were pre-drawn by ensureCover(), the unit canvas
     is drawn over start + end, and moveend fires when the animation finishes, exactly like panTo. */
  function glide(tgt, dur, linear) {
    const m = M(), pane = m._mapPane; cancelGlide();
    const off = m._getCenterOffset(tgt).round();
    if (!off.x && !off.y) { m.fire("moveend"); return; }
    if (!(dur > 0) || !pane.animate) { m.panTo(tgt, { animate: true, duration: dur || 0.25, easeLinearity: linear ? 1 : 0.3, noMoveStart: true }); return; }
    const from = L.DomUtil.getPosition(pane), to = from.subtract(off), tf = (p) => `translate3d(${p.x}px,${p.y}px,0)`;
    L.DomUtil.setPosition(pane, to);
    const a = pane.animate([{ transform: tf(from) }, { transform: tf(to) }], { duration: dur * 1000, easing: linear ? "linear" : "cubic-bezier(0.2,0.75,0.4,1)" });   // ~ Leaflet easeOut(0.3)
    W._glide = { a, m, t0: performance.now(), dur };
    if (W.unitLayer && W.unitLayer._m) W.unitLayer.redraw(true, off);
    m.fire("move");
    a.onfinish = () => { if (!W._glide || W._glide.a !== a) return; W._glide = null; m.fire("move"); m.fire("moveend"); };
  }
  function cancelGlide() {   // a drag, a wheel zoom, setView or a tour stop mid-glide: freeze where the pane is on screen, then moveend
    const g = W._glide; if (!g) return; W._glide = null;
    const cur = new DOMMatrix(getComputedStyle(g.m._mapPane).transform);
    g.a.cancel(); L.DomUtil.setPosition(g.m._mapPane, L.point(Math.round(cur.m41), Math.round(cur.m42)));
    g.m.fire("move"); g.m.fire("moveend");
  }
  W.glide = glide;
  function moveTo(u, v, dur, ox, oy, linear) {
    const m = M(); TOUR.z = snapZ(TOUR.z); const tgt = viewCenter(u, v, TOUR.z, ox, oy);
    if (linear || Math.abs(m.getZoom() - TOUR.z) < 0.01) {   // v7: markers for the landing view exist before the glide starts (no pop-in, no rebuild at landing)
      const c = m.project(tgt, m.getZoom()), h = m.getSize().divideBy(2);
      W._goal = L.latLngBounds(m.unproject(c.subtract(h), m.getZoom()), m.unproject(c.add(h), m.getZoom())); ensureCover();
    } else W._goal = null;
    if (linear || Math.abs(m.getZoom() - TOUR.z) < 0.01) glide(tgt, dur, linear);   // sweep legs: always a pure pan at the current zoom
    else m.flyTo(tgt, TOUR.z, { duration: Math.max(dur, 2.5) });
  }
  function frontPlan(f) {   // cached path + timing per front and speed
    const S_ = SP(), key = W.speed;
    if (f._plan && f._plan.key === key) return f._plan;
    const panS = clamp(f.lenM / 1000 * S_.perKm + S_.pan[0] * 0.6, S_.pan[0], S_.pan[1]), legs = Math.max(3, Math.round(panS / 5));
    return (f._plan = { key, panS, legs, path: samplePath(f.pts, legs + 1) });
  }
  function goFront(i, fromThreat) {
    clearTimers(); TOUR.paused = false;
    // Mixed: after the last front, hand over to the pressure clusters (and they hand back)
    if (!fromThreat && W.tourMix !== "fronts" && TOUR.order.length && i >= TOUR.order.length && tourClusters().length) { TOUR.order = []; TOUR.torder = []; return goThreat(0); }
    // the order is ranked once per loop (re-ranking mid-loop skipped or repeated fronts); fresh front objects are matched by pair + place
    if (!TOUR.order.length || i >= TOUR.order.length) { const R = tourRegion(); TOUR.order = (W.frontOrder && W.frontOrder.length ? W.frontOrder : frontOrder()).filter((f) => frontInRegion(f, R)); if (i >= 0) i = 0; }
    else TOUR.order = TOUR.order.map((o) => W.fronts.find((f) => f.key === o.key && dpx(f.mid, o.mid) < m2px(400)) || o);
    if (!TOUR.order.length) { if (W.tourMix !== "fronts" && tourClusters().length) { TOUR.torder = []; return goThreat(0); } TOUR.mode = null; return renderCard(); }
    TOUR.fi = ((i % TOUR.order.length) + TOUR.order.length) % TOUR.order.length;
    const f = TOUR.order[TOUR.fi], S_ = SP(), pl = frontPlan(f), m = M();
    TOUR.mode = "front"; TOUR.cur = f; TOUR.since = now();
    const t0 = performance.now(); m.once("moveend", () => TOUR.jumps.push({ ms: Math.round(performance.now() - t0), glide: S_.glide }));
    phase("glide", S_.glide); renderCard();
    moveTo(pl.path[0][0], pl.path[0][1], S_.glide);
    frontPlan(TOUR.order[(TOUR.fi + 1) % TOUR.order.length]);   // next front's path ready before we need it
    later(() => {
      phase("pan", pl.panS);
      for (let k = 1; k < pl.path.length; k++) later(() => moveTo(pl.path[k][0], pl.path[k][1], pl.panS / pl.legs), (k - 1) * pl.panS / pl.legs + 0.02);
      later(() => goFront(TOUR.fi + 1), pl.panS + 0.4);
    }, S_.glide + 0.1);
  }
  function goFight(i, manual) {
    clearTimers(); TOUR.paused = false;
    const n = TOUR.list.length; if (!n) return backToFronts();
    TOUR.xi = ((i % n) + n) % n;
    const b = TOUR.list[TOUR.xi], S_ = SP();
    if (TOUR.mode !== "fight") TOUR.resume = TOUR.mode;
    TOUR.mode = "fight"; TOUR.cur = b; TOUR.since = now(); TOUR.manual = !!manual; TOUR.seen.add(b.id);
    TOUR.angle0 = ((parseInt(String(b.id).replace(/\D/g, "").slice(0, 9), 10) || 1) * 2.399963) % (2 * Math.PI);
    phase("glide", S_.glide); renderCard(); moveTo(b.u, b.v, S_.glide);
    later(orbit, S_.glide + 0.1);
  }
  function orbit() {
    const b = TOUR.cur; if (!b || TOUR.mode !== "fight") return;
    const S_ = SP(); if (TOUR.phase !== "orbit") phase("orbit", TOUR.manual ? S_.dwell + 15 : S_.dwell);
    const a = TOUR.angle0 + (now() - TOUR.since) * (2 * Math.PI / S_.orbit), r = 30;
    moveTo(b.u, b.v, 3, Math.cos(a) * r, Math.sin(a) * r * 0.5);
    later(orbit, 3);
  }
  function backToFronts() { TOUR.cooldownUntil = now() + 60; TOUR.seen = new Set(); if (TOUR.resume === "ops" && W.tourMix === "ops") return goOps((TOUR.oi || 0) + 1); if (TOUR.resume === "threat" && W.tourMix !== "fronts") return goThreat(TOUR.ti || 0); goFront(TOUR.fi < 0 ? 0 : TOUR.fi + (TOUR.mode === "front" ? 0 : 1)); }
  function tourOnData() {
    if (!TOUR.on) return;
    if (TOUR.mode === "conflict" || (W.tourMix === "conflict" && TOUR.mode !== "fight")) {   // v9: no cut-ins, battles come front by front
      if (TOUR.paused) return renderCard();
      if (TOUR.mode !== "conflict") return startMix(false);
      cfRefresh(); return renderCard();
    }
    const T = now(), ranked = tourFights(), S_ = SP();
    if (TOUR.mode !== "fight") {
      if (TOUR.paused) return renderCard();
      // cut to a battle only between legs (glide) or for a big fight; never mid-pan for a middling score
      if (W.tourMix !== "sweep" && ranked.length && T >= TOUR.cooldownUntil && ((TOUR.phase !== "pan" && TOUR.phase !== "dwell") || ranked[0].fc >= 8)) { TOUR.list = ranked; TOUR.seen = new Set(); return goFight(0); }
      if (!TOUR.mode) startMix(false);
      return renderCard();
    }
    if (TOUR.paused) return renderCard();
    const keep = ranked.find((b) => sameFight(b, TOUR.cur)); TOUR.list = ranked;
    if (keep) { TOUR.xi = ranked.indexOf(keep); TOUR.cur = keep; }
    const nx = () => ranked.findIndex((b) => !TOUR.seen.has(b.id));
    if (!keep) { const j = nx(); return j >= 0 ? goFight(j) : backToFronts(); }
    if (T - TOUR.since >= (TOUR.manual ? S_.dwell + 15 : S_.dwell)) {
      const j = nx(); if (j >= 0) return goFight(j);
      if (ranked.length === 1 && T - TOUR.since < FC.SingleFightMaxS) return renderCard();
      return backToFronts();
    }
    renderCard();
  }
  function tourStart() {
    if (W.replayT) setReplay(null);
    const m = M(); TOUR.z = snapZ(Math.min(m.getMaxZoom(), baseZ() + 3));
    TOUR.on = true; TOUR.paused = false; TOUR.order = []; TOUR.startedAt = now(); TOUR.cooldownUntil = 0; TOUR.seen = new Set();
    if (RND) RND.options.padding = 1.5;   // v7: long glides need the wide SVG margin; a hand pan does not
    if (!(W.view && W.view.desk)) openSheet(false);
    document.getElementById("wm-card").style.display = "flex"; layout();   // v9: flex column, only the body scrolls
    startMix(true);
    clearInterval(TOUR.tick); TOUR.tick = setInterval(tourOnData, 1000);
    renderSheet();
  }
  function tourStop() {
    TOUR.on = false; TOUR.paused = false; clearTimers(); clearInterval(TOUR.tick); TOUR.mode = null; W._goal = null; cancelGlide(); layout();
    if (RND) { RND.options.padding = 0.6; if (RND._map) RND._update(); }
    const c = document.getElementById("wm-card"); if (c) c.style.display = "none";
    renderSheet(); renderStatus();
  }
  function tourStepKey(dir) {
    const ranked = tourFights();
    if (!TOUR.on) { tourStart(); if (!ranked.length) return; }
    if (TOUR.mode === "sweep") return sweepStepFront(dir);
    if (TOUR.mode === "conflict") return cfStep(dir);
    if (TOUR.mode === "ops") return goOps((TOUR.oi || 0) + dir);
    if (ranked.length && TOUR.mode === "fight") { TOUR.list = ranked; return goFight(TOUR.xi + dir, true); }
    if (TOUR.mode === "threat") return goThreat(TOUR.ti + dir);
    goFront(TOUR.mode === "front" ? TOUR.fi + dir : 0);
  }
  W.tour = { start: tourStart, stop: tourStop, step: tourStepKey, front9: (d) => cfStepFront(d), pause: tourPause, ranked: fcRanked, score: fcScore, front: (i) => goFront(i), speed: setSpeed };


  /* ================= v9: CONFLICTS — the tour grouped by front + the expanded conflict panel =================
     A conflict is one hostile faction pair on one front line (fights away from any mapped line: the pair in one region).
     "By front" tour: conflicts hottest first; in each, one pass along the stretch of front with fighting, then every
     battle on it in order along the line, then the next front. Fronts without battles get one pass. The card shows a
     full summary of the conflict on screen, built only from what the map already holds (no guesses). */
  const CF = { MATCH_M: 3000, NEAR_M: 900, MAX_B: 8, PAD_M: 350 };
  const cfSides = (b) => b.sides.map((s) => s.f).filter((f) => f && f !== "Unknown" && f !== "?" && f !== "Mutants");
  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, t = L2 ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2, 0, 1) : 0;
    return [Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t)), t];
  }
  function onLine(pts, p) {   // [distance to the polyline, arc position along it] in data px
    if (pts.length < 2) return [dpx(pts[0], p), 0];
    let bd = 1e12, bs = 0, acc = 0;
    for (let i = 1; i < pts.length; i++) { const seg = dpx(pts[i - 1], pts[i]), [d, t] = segDist(p, pts[i - 1], pts[i]); if (d < bd) { bd = d; bs = acc + t * seg; } acc += seg; }
    return [bd, bs];
  }
  function subPath(pts, s0, s1, n) {   // n points evenly from arc s0 to arc s1 (s1 < s0 runs backwards)
    const at = (s) => { let acc = 0; for (let i = 1; i < pts.length; i++) { const d = dpx(pts[i - 1], pts[i]); if (acc + d >= s || i === pts.length - 1) { const t = d ? clamp((s - acc) / d, 0, 1) : 0; return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; } acc += d; } return pts[0]; };
    const out = []; for (let k = 0; k < n; k++) out.push(at(s0 + (s1 - s0) * k / Math.max(1, n - 1))); return out;
  }
  function cfBattles(all) {   // battles worth a stop: live or cooling, two named sides or real losses (feed time, so the Pages copy works too)
    if (W.replayT) return [];
    const T = feedNow(), R = all ? null : tourRegion();
    return W.battles.filter((b) => {
      if (b.state === "ended" || !cfSides(b).length) return false; const k = fcSides(b); if (!(k >= 2 || (k === 1 && b.lost >= 1))) return false;
      b.fc = fcScore(b, T); return inRegion(b.u, b.v, R);   // every live or cooling battle (10 min) counts: "all the battles on the front"
    });
  }
  const cfFronts = (all) => { const R = all ? null : tourRegion(); return (W.fronts || []).filter((f) => f.pts && f.pts.length > 1 && f.lenM >= 400 && frontInRegion(f, R)); };
  const frontId = (f) => "f:" + f.key + "@" + Math.round(f.mid[0]) + "," + Math.round(f.mid[1]);
  function cfKey(b, fr) {   // which conflict a battle belongs to
    const fs = cfSides(b), pk = fs.length >= 2 ? keyPair(fs[0], fs[1]) : null, p = [b.u, b.v];
    if (fs.length === 1 && b.sides.some((s) => s.f === "Mutants")) { const reg = regionAt(b.u, b.v) || "the Zone"; return { id: "p:" + fs[0] + "|Mutants@" + reg, f: null, a: fs[0], b: "Mutants", region: reg, mut: true }; }
    let best = null, bd = 1e12;
    for (const f of fr) {
      const match = pk ? f.key === pk : fs.length === 1 && (f.a === fs[0] || f.b === fs[0]);
      if (!match) continue;   // a Spark × Ward fight is not part of the Bandits × Spark front, however close
      const [d] = onLine(f.pts, p); if (d > m2px(pk ? CF.MATCH_M : CF.NEAR_M)) continue;
      if (d < bd) { bd = d; best = f; }
    }
    if (best) return { id: frontId(best), f: best, a: best.a, b: best.b, region: null };
    const own = b.camp && b.camp.st && b.camp.st.owner, other = fs[1] || (own && own !== fs[0] && isHostile(own, fs[0]) ? own : null);
    const reg = regionAt(b.u, b.v) || "the Zone", ab = other ? [fs[0], other].sort() : [fs[0], null];
    return { id: "p:" + ab[0] + "|" + (ab[1] || "?") + "@" + reg, f: null, a: ab[0], b: ab[1], region: reg };
  }
  function cfOrder(c, from) {   // battles in order along the line (or nearest-next), starting at the end nearer `from`; front pass path
    const bs = c.battles;
    if (c.f) {
      const pts = c.f.pts, len = lenCells(pts);
      for (const b of bs) b._s = onLine(pts, [b.u, b.v])[1];
      bs.sort((x, y) => x._s - y._s);
      let s0 = bs.length ? bs[0]._s : 0, s1 = bs.length ? bs[bs.length - 1]._s : len;
      s0 = Math.max(0, s0 - m2px(CF.PAD_M)); s1 = Math.min(len, s1 + m2px(CF.PAD_M));
      if (s1 - s0 < m2px(500)) { const mid = (s0 + s1) / 2; s0 = Math.max(0, mid - m2px(250)); s1 = Math.min(len, mid + m2px(250)); }
      const e0 = subPath(pts, s0, s0, 1)[0], e1 = subPath(pts, s1, s1, 1)[0];
      // the pass starts at the end nearer the camera and runs to the far end; the battles then come back from the far end
      const fwd = !from || dpx(from, e0) <= dpx(from, e1);
      const spanM = Math.abs(s1 - s0) / PPM, n = Math.max(3, Math.round(spanM / 250) + 1);
      c.intro = fwd ? subPath(pts, s0, s1, n) : subPath(pts, s1, s0, n); c.spanM = spanM;
      if (fwd) bs.reverse();
    } else {
      c.intro = null; c.spanM = 0;
      const left = bs.slice(), out = []; let p = from || (left[0] ? [left[0].u, left[0].v] : null);
      while (left.length) { let bi = 0, bd = 1e12; left.forEach((b, i) => { const d = dpx(p, [b.u, b.v]); if (d < bd) { bd = d; bi = i; } }); const b = left.splice(bi, 1)[0]; out.push(b); p = [b.u, b.v]; }
      c.battles = out;
    }
    const lb = c.battles[c.battles.length - 1];
    return lb ? [lb.u, lb.v] : c.intro ? c.intro[c.intro.length - 1] : from;
  }
  function conflictPlan(from) {
    const fr = cfFronts(), groups = new Map();
    for (const b of cfBattles()) {
      const k = cfKey(b, fr), g = groups.get(k.id) || groups.set(k.id, Object.assign(k, { battles: [], total: 0 })).get(k.id);
      g.battles.push(b);
    }
    const list = [...groups.values()];
    for (const g of list) {
      g.total = g.battles.length; g.active = g.battles.filter((b) => b.state === "active").length;
      g.heat = (g.battles.reduce((a, b) => a + Math.max(0, b.fc || 0), 0) + g.active * 6 + g.total * 2 + (g.f ? 3 : 0)) * (g.mut ? 0.3 : 1);
      g.battles = g.battles.slice().sort((x, y) => (y.fc || 0) - (x.fc || 0)).slice(0, CF.MAX_B);
    }
    list.sort((x, y) => (x.mut ? 1 : 0) - (y.mut ? 1 : 0) || y.heat - x.heat);   // faction conflicts first, mutant fights after them
    const used = new Set(list.filter((g) => g.f).map((g) => g.f));   // then the quiet fronts, hottest first, one pass each
    for (const f of (W.frontOrder && W.frontOrder.length ? W.frontOrder : frontOrder()).filter((f) => fr.includes(f) && !used.has(f)))
      list.push({ id: frontId(f), f, a: f.a, b: f.b, region: null, battles: [], total: 0, active: 0, heat: 0 });
    let p = from; for (const c of list) p = cfOrder(c, p);
    return { list, ci: 0, bi: -1, region: tourRegion(), t: now() };
  }
  W.conflictPlan = conflictPlan;
  function goConflict(ci, bi, manual) {
    clearTimers(); TOUR.paused = false;
    let P = TOUR.cp;
    if (!P || ci == null || ci >= P.list.length) { TOUR.cp = P = conflictPlan(TOUR.lastUV); ci = 0; bi = -1; }
    if (!P.list.length) { TOUR.mode = null; TOUR.cur = null; return renderCard(); }
    ci = ((ci % P.list.length) + P.list.length) % P.list.length;
    const c = P.list[ci];
    if (bi === -1 && !c.intro) bi = 0;
    if (bi >= c.battles.length) return goConflict(ci + 1, -1);
    P.ci = ci; P.bi = bi; TOUR.mode = "conflict"; TOUR.cur = c; TOUR.since = now(); TOUR.manual = !!manual;
    const S_ = SP(), from = TOUR.lastUV;
    if (bi === -1) {   // one pass along the stretch of front with the fighting (or the whole front when it is quiet)
      TOUR.cb = null; const path = c.intro, km = c.spanM / 1000;
      const dur = clamp(km * S_.perKm * 0.7, S_.dwell * 0.25, S_.pan[0]), legs = path.length - 1, legS = dur / legs;
      const gS = from ? clamp(dpx(from, path[0]) / PPM / 1000 * 2.2, 1.5, S_.glide) : S_.glide;
      TOUR.lastUV = path[path.length - 1];
      phase("glide", gS); renderCard(); moveTo(path[0][0], path[0][1], gS);
      later(() => {
        phase("pan", dur);
        for (let k = 1; k <= legs; k++) later(() => moveTo(path[k][0], path[k][1], legS, 0, 0, true), (k - 1) * legS + 0.02);
        later(() => goConflict(ci, 0), dur + 0.3);
      }, gS + 0.1);
      return;
    }
    const b0 = c.battles[bi], b = W.battles.find((x) => x.id === b0.id) || W.battles.find((x) => sameFight(x, b0)) || b0;
    c.battles[bi] = b; TOUR.cb = b; TOUR.seen.add(b.id);
    const gS = from ? clamp(dpx(from, [b.u, b.v]) / PPM / 1000 * 2.2, 1.5, S_.glide) : S_.glide, dwell = manual ? S_.dwell : Math.round(S_.dwell * 0.55);
    TOUR.lastUV = [b.u, b.v];
    TOUR.angle0 = ((parseInt(String(b.id).replace(/\D/g, "").slice(0, 9), 10) || 1) * 2.399963) % (2 * Math.PI);
    phase("battle", gS + dwell); renderCard(); moveTo(b.u, b.v, gS);
    later(cfDrift, gS + 0.1);
    later(() => goConflict(ci, bi + 1), gS + dwell);
  }
  function cfDrift() {   // slow circle round the battle while the card is read (linear legs: one even motion)
    const b = TOUR.cb; if (!b || TOUR.mode !== "conflict") return;
    const S_ = SP(), a = TOUR.angle0 + (now() - TOUR.since) * (2 * Math.PI / S_.orbit), r = 30;
    moveTo(b.u, b.v, 3, Math.cos(a) * r, Math.sin(a) * r * 0.5, true);
    later(cfDrift, 3);
  }
  function cfStep(dir) {
    const P = TOUR.cp; if (!P || !P.list.length) return goConflict(null);
    let ci = P.ci, bi = P.bi + dir; const c = P.list[ci];
    if (bi >= c.battles.length) { ci++; bi = -1; }
    else if (bi < (c.intro ? -1 : 0)) { ci = (ci - 1 + P.list.length) % P.list.length; const pc = P.list[ci]; bi = pc.battles.length ? pc.battles.length - 1 : -1; }
    goConflict(ci, bi, true);
  }
  function cfStepFront(dir) { const P = TOUR.cp; if (!P || !P.list.length) return goConflict(null); goConflict(((P.ci + dir) % P.list.length + P.list.length) % P.list.length, -1, true); }
  function cfRefresh() {   // a new battle on the conflict being shown joins its queue (no re-plan mid-front)
    const P = TOUR.cp, c = TOUR.cur; if (!P || !c || TOUR.mode !== "conflict" || now() - (P._rt || 0) < 5) return; P._rt = now();
    const fr = cfFronts();
    for (const b of cfBattles()) {
      if (c.battles.length >= CF.MAX_B) break;
      if (c.battles.some((x) => x.id === b.id || sameFight(x, b)) || cfKey(b, fr).id !== c.id) continue;
      c.battles.push(b); c.total++;
    }
  }
  function conflictOf(x) {   // the conflict a battle or a front belongs to, with all its current battles (for the other tour modes)
    const k = x.pts ? { id: frontId(x), f: x, a: x.a, b: x.b, region: null } : cfKey(x, cfFronts(true));
    const ck = W._cfOf; if (ck && ck.id === k.id && ck.src === W.battles) return ck.c;
    const fr = cfFronts(true), c = Object.assign(k, { battles: cfBattles(true).filter((b) => cfKey(b, fr).id === k.id), total: 0 });
    c.total = c.battles.length; c.active = c.battles.filter((b) => b.state === "active").length;
    W._cfOf = { id: k.id, src: W.battles, c }; return c;
  }

  /* ---- conflict facts (all from data the map holds) ---- */
  function cfFacts(c) {
    const A = c.a, B = c.b, sides = [A, B].filter(Boolean), T = feedNow(), Tw = now(), D = dataObj();
    const P = c.f ? c.f.pts : c.battles.map((b) => [b.u, b.v]);
    const near = (u, v, mM) => { if (!P.length) return false; const r = m2px(mM); for (const p of P) if (Math.abs(p[0] - u) <= r && Math.abs(p[1] - v) <= r && dpx(p, [u, v]) <= r) return true; return false; };
    const S = {}; for (const f of sides) S[f] = { sq: 0, men: 0, lost: 0, kills: 0, held: 0, took: 0, lostC: 0, cen: null, d1: null };
    for (const r of W.rowsAny || []) if (S[r.fac] && !r.mut && near(r.u, r.v, 1000)) { S[r.fac].sq++; S[r.fac].men += r.n; }
    let down = 0, first = null, last = 0, live = 0;
    for (const b of c.battles) {
      first = first == null ? b.first : Math.min(first, b.first); last = Math.max(last, b.last); if (b.state === "active") live++; down += b.lost || 0;
      const bs = new Map(b.sides.map((s) => [s.f, s.lost || 0]));
      for (const f of sides) if (bs.has(f)) { S[f].lost += bs.get(f); const o = sides.find((x) => x !== f); if (o && bs.has(o)) S[f].kills += bs.get(o); }
    }
    const attacked = [], contested = [];
    for (const k of W.camps || []) {
      if (k.kind === "mutant" || !k.st || !near(k.u, k.v, 1500)) continue;
      const st = k.st, mine = S[st.owner];
      if (mine && holds(st)) mine.held++;
      const rel = B ? mine && (!st.vs || st.vs === "?" || S[st.vs]) : mine || S[st.vs];   // this pair's camps only (a Ward camp hit by Bandits is another conflict)
      if (rel && (st.underAttack || st.state === "CONTESTED")) (st.underAttack ? attacked : contested).push(k);
    }
    for (const e of W.captures || []) if (e.type === "captured" && Tw - e.t < 6 * 3600 && near(e.u, e.v, 1500)) { if (S[e.to]) S[e.to].took++; if (S[e.from]) S[e.from].lostC++; }
    const assaults = opsAssaults().filter((a) => (S[a.fac] || S[a.owner]) && (!B || (S[a.fac] && S[a.owner])) && near(a.c.u, a.c.v, 1500));
    const fx = c.f && c.f.facts, regs = fx && fx.region ? fx.region.split(" / ") : c.region ? [c.region] : [...new Set(c.battles.map((b) => regionAt(b.u, b.v)).filter(Boolean))].slice(0, 2);
    const hl = histLast(), h1 = hl ? histAt(hl.t - 3600) : null, cnt = (s, fa) => s ? regs.reduce((a, r) => a + ((s.reg[r] || {})[fa] || 0), 0) : null;
    for (const f of sides) { S[f].cen = cnt(hl, f); S[f].d1 = h1 && S[f].cen != null ? S[f].cen - cnt(h1, f) : null; }
    const pk = B ? [A, B].sort().join("|") : null, h3 = hl ? histAt(hl.t - 3 * 3600) : null;
    const warDead = fx ? fx.warDead : pk && hl && h3 && hl.wars[pk] != null && h3.wars[pk] != null ? Math.max(0, hl.wars[pk] - h3.wars[pk]) : null;
    const rec = B && ((D && D.wars) || []).find((w) => { const p = String(w.pair || "").split(/\s+vs\s+/i).map(name); return p.length === 2 && p.includes(A) && p.includes(B); });
    // momentum: the front's own push (territory, else census) and the camp captures of the last 6 h
    let gain = c.f ? c.f.gain : null, gainSrc = c.f ? c.f.gainSrc : null;
    const net = B ? S[A].took - S[B].took : 0;
    if (!gain && B && Math.abs(net) >= 1) { gain = net > 0 ? A : B; gainSrc = "captures"; }
    // events: camp changes, logged fights between these two, radio traffic naming them
    const ev = [], seen = new Set(), add = (t, k, txt) => { if (!txt || seen.has(txt)) return; seen.add(txt); ev.push({ t, k, txt }); };
    for (const e of W.captures || []) {
      if (Tw - e.t > 6 * 3600 || !(S[e.from] || S[e.to]) || !near(e.u, e.v, 2000)) continue;
      add(e.t, e.type, e.type === "captured" ? `${e.to} took ${e.name} from ${e.from}` : e.type === "attack" ? (e.to && e.to !== "?" ? `${e.to} attacked ${e.name} (${e.from} hold)` : `${e.name} under attack (${e.from} hold)`) :
        e.type === "vacant" ? `${e.from} left ${e.name}` : e.type === "activated" ? `${e.to} moved into ${e.name}` : null);
    }
    let nCh = 0;
    for (const x of (D && D.conflicts) || []) {
      if (T - x.t > 3 * 3600) continue; const fs = (x.factions || []).map(name);
      if (B ? !(fs.includes(A) && fs.includes(B)) : !fs.includes(A)) continue;
      if (x.u != null ? !near(x.u, x.v, 2500) : !regs.some((r) => regName(x.location) === r)) continue;
      ev.push({ t: x.t, k: "fight", txt: x.text || `${fs.join(" vs ")}, ${x.dead} dead` }); nCh++;
    }
    for (const m of (W.live && W.live.messages) || []) {
      if (Tw - m.t > 6 * 3600 || m.reply_to || m.cat === "chatter") continue; const fs = (m.factions || []).map(name);
      const both = B ? fs.includes(A) && fs.includes(B) : fs.includes(A), one = sides.some((f) => fs.includes(f));
      if (!(both || (one && ((m.u != null && near(m.u, m.v, 2500)) || (m.area && regs.includes(m.area)))))) continue;
      add(m.t, "radio", (m.label ? m.label + ": " : "") + String(m.text || "").slice(0, 140));
    }
    ev.sort((x, y) => y.t - x.t);
    return { S, sides, down, first, last, live, attacked, contested, assaults, regs, warDead, rec, gain, gainSrc, net, ev: ev.slice(0, 7), nCh };
  }
  function cfFactsC(c) { const k = c.id + "|" + c.battles.length; if (c._fx && c._fx.k === k && c._fx.src === W.battles && now() - c._fx.t < 5) return c._fx.x; const x = cfFacts(c); c._fx = { k, src: W.battles, t: now(), x }; return x; }
  const cfName = (c) => c.b ? `<span style="color:${color(c.a)}">${esc(c.a)}</span> ✕ <span style="color:${color(c.b)}">${esc(c.b)}</span>` : `<span style="color:${color(c.a)}">${esc(c.a)}</span> losses`;
  const cfPlain = (c) => c.b ? `${c.a} × ${c.b}` : `${c.a} losses`;
  function cfNarrative(c, x) {
    const A = c.a, B = c.b, n = c.total || c.battles.length, where = x.regs.length ? x.regs.join(" / ") : c.f ? gridRef(...c.f.mid) : "the Zone";
    const p = [];
    p.push(x.gain ? `<b style="color:${color(x.gain)}">${esc(x.gain)}</b> pushing` : B ? "Neither side clearly gaining" : `${esc(A)} taking losses`);
    p.push(c.f ? `on ${(c.f.lenM / 1000).toFixed(1)} km of front in ${esc(where)}` : `in ${esc(where)} (no mapped front line)`);
    let s = p.join(" ") + ". ";
    s += n ? `${n} battle${n > 1 ? "s" : ""} here (${x.live} live), ${x.down} down` : "No battles on it right now";
    if (B && (x.S[A].lost || x.S[B].lost)) s += `: ${esc(A)} lost ${x.S[A].lost}, ${esc(B)} ${x.S[B].lost}`;
    s += ". ";
    if (B && (x.S[A].took || x.S[B].took)) s += `Camps taken in 6 h: ${esc(A)} ${x.S[A].took}, ${esc(B)} ${x.S[B].took}. `;
    if (x.attacked.length) s += `${x.attacked.length} camp${x.attacked.length > 1 ? "s" : ""} under attack. `;
    if (x.assaults.length) s += `${x.assaults.length} assault${x.assaults.length > 1 ? "s" : ""} on the move.`;
    return s.trim();
  }
  function battleHtml(b, T, stepped) {
    return `<div class="wc-s">${b.sides.slice(0, 4).map((s) => `<span style="color:${color(s.f)}">${esc(s.f)}${s.n ? " " + s.n : ""}${s.lost ? " −" + s.lost : ""}</span>`).join(" · ")}</div>` +
      `<div class="wc-s">${b.men ? b.men + " involved · " : ""}${b.lost} down · ${b.pins} reports · started ${ago(T - b.first)} ago · ${b.state === "active" ? "fighting now" : "last shot " + ago(T - b.last) + " ago"} · ${b.grid}${b.camp ? " · " + esc(b.camp.name || "camp") + (b.camp.st && b.camp.st.underAttack ? " UNDER ATTACK" : "") : ""}</div>` +
      `<div class="wc-s wm-dim">${esc(b.src.join(", "))} · FightCam score ${b.fc != null ? b.fc.toFixed(1) : "?"}${stepped ? " · stepped" : ""}</div>`;
  }
  W.cexp = () => { const v = store.get("cexp", null); return v == null ? window.innerWidth >= 900 : !!v; };
  function cfSummary(c, x, T) {   // the expanded part: sides table, camps, assaults, momentum, timeline, events
    const A = c.a, B = c.b, sides = x.sides, S = x.S, num = (v) => v == null ? "–" : v;
    const dd = (n) => n == null ? "" : ` <span class="wm-dim">(${n > 0 ? "+" : ""}${n} 1 h)</span>`;
    const row = (lab, f, cls) => `<div class="wm-dim">${lab}</div>` + sides.map((s) => `<div${cls ? ` class="${cls}"` : ""}>${f(S[s], s)}</div>`).join("") + (sides.length < 2 ? "<div></div>" : "");
    const snap = (W.rowsAny || []).length > 0, men = (s) => snap ? s.men : s.cen || 0, wa = men(S[A]), wb = B ? men(S[B]) : 0, pa = wa + wb ? Math.round(100 * wa / (wa + wb)) : 50;
    let h = B ? `<div class="wc-bar"><i style="width:${pa}%;background:${color(A)}"></i><i style="width:${100 - pa}%;background:${color(B)}"></i></div>` : "";
    h += `<div class="wc-tbl"><div></div>${sides.map((s) => `<div style="color:${color(s)}"><b>${esc(s)}</b></div>`).join("")}${sides.length < 2 ? "<div></div>" : ""}` +
      (snap ? row("Squads ≤1 km", (s) => `<b>${s.sq}</b>`) + row("Men ≤1 km", (s) => `<b>${s.men}</b>`) : "") +
      row(`In ${esc(x.regs.join(" / ") || "region")}`, (s) => s.cen == null ? "–" : `<b>${s.cen}</b>${dd(s.d1)}`) +
      row("Lost in these battles", (s) => `<b>${s.lost}</b>`) +
      (B ? row("Kills (enemy lost)", (s) => `<b>${s.kills}</b>`) : "") +
      row(c.f ? "Camps held ≤1.5 km" : "Camps held nearby", (s) => `<b>${s.held}</b>`) +
      row("Camps taken / lost 6 h", (s) => `<b>${s.took}</b> / <b>${s.lostC}</b>`) + `</div>`;
    const campLs = (ks) => { const g = new Map(); for (const k of ks) { const t = `${esc(campName(k))} <span class="wm-dim">(${esc(k.st.owner)}${k.st.vs && k.st.vs !== "?" ? " vs " + esc(k.st.vs) : ""})</span>`; g.set(t, (g.get(t) || 0) + 1); }
      const a = [...g.entries()]; return a.slice(0, 4).map(([t, n]) => t + (n > 1 ? ` ×${n}` : "")).join(" · ") + (a.length > 4 ? ` +${a.length - 4} more` : ""); };
    h += `<div class="wc-k">Camps</div><div class="wc-s">${x.attacked.length ? `<b class="wc-red">Under attack:</b> ${campLs(x.attacked)}` : "None under attack"}` +
      `${x.contested.length ? `<br><b>Contested:</b> ${campLs(x.contested)}` : ""}</div>`;
    h += `<div class="wc-k">Assaults</div><div class="wc-s">${x.assaults.length ? x.assaults.slice(0, 4).map((a) => `<b style="color:${SYM.assault.col[a.ph]}">${SYM.assault.label[a.ph]}</b> <span style="color:${color(a.fac)}">${esc(a.fac)}</span> ×${a.n} → ${esc(campName(a.c))} <span class="wm-dim">(${esc(a.owner)}) ${a.dm} m${a.eta ? " · ETA " + mmss(a.eta) : ""}</span>`).join("<br>") : "No capture marches on these camps"}</div>`;
    const src = { live: "territory, last 10 min", census: "census, 1 h", captures: "camp captures, 6 h" }[x.gainSrc] || "";
    h += `<div class="wc-k">Momentum</div><div class="wc-s">${x.gain ? `<b style="color:${color(x.gain)}">${esc(x.gain)}</b> gaining${src ? ` <span class="wm-dim">(${src})</span>` : ""}` : "No clear push"}` +
      `${B ? ` · captures 6 h: ${esc(A)} ${S[A].took}, ${esc(B)} ${S[B].took}` : ""}${x.warDead ? ` · ${x.warDead} war deaths logged in 3 h` : ""}</div>`;
    h += `<div class="wc-k">Timeline</div><div class="wc-s">${x.first != null ? `First battle on this ${c.f ? "front" : "pairing"} ${ago(T - x.first)} ago (${etTime(x.first)}) · fighting for ${ago(Math.max(0, x.last - x.first))} · last shot ${ago(T - x.last)} ago` : "No battle in the last 10 min"}` +
      `${x.rec ? `<br><span class="wm-dim">War record (logger): ${Number(x.rec.dead).toLocaleString("en-US")} dead in ${x.rec.events} incidents, last ${etTime(x.rec.last)}</span>` : ""}</div>`;
    h += `<div class="wc-k">Recent events</div><div class="wc-ev">${x.ev.length ? x.ev.map((e) => `<div><span class="wm-dim">${ago(Math.max(0, now() - e.t))}</span> ${e.k === "captured" ? "⚑ " : e.k === "attack" ? "⚔ " : e.k === "radio" ? "📻 " : e.k === "fight" ? "✕ " : ""}${esc(e.txt)}</div>`).join("") : `<div class="wm-dim">Nothing logged for these two here</div>`}</div>`;
    return h;
  }
  function cfCard(T) {
    const P = TOUR.cp, c = TOUR.cur, x = cfFactsC(c), exp = W.cexp(), n = c.battles.length, b = TOUR.cb;
    const pill = `<span class="wm-pill" style="--c:${c.active ? "#ff5a3c" : c.f && x.gain ? "#E0B43A" : "#9c8a55"}">FRONT ${P.ci + 1}/${P.list.length}</span>`;
    const title = cfName(c);
    const ctl = `<div class="wc-ctl"><span class="wc-prg">Front ${P.ci + 1}/${P.list.length} · ${esc(cfPlain(c))} · ${n ? (P.bi < 0 ? `pass along the line, then ${n} battle${n > 1 ? "s" : ""}` : `Battle ${P.bi + 1}/${n}`) : "quiet front, one pass"}${c.total > n ? ` <span class="wm-dim">(top ${n} of ${c.total})</span>` : ""}</span>` +
      `<button data-k="pf" aria-label="Previous front" title="Previous front">⏮</button><button data-k="nf" aria-label="Next front" title="Next front">⏭</button><button data-k="exp" class="wc-exp" aria-expanded="${exp}">${exp ? "Less ▴" : "Details ▾"}</button></div>`;
    let h = `<div class="wc-nar">${cfNarrative(c, x)}</div>`;
    h += `<div class="wc-s wm-dim">${c.f ? `${cfPlain(c)} front · ${(c.f.lenM / 1000).toFixed(1)} km · ${gridRef(...c.f.mid)}` : `${esc(cfPlain(c))} · fights away from any front line`} · ${n ? `${c.total} battle${c.total > 1 ? "s" : ""}` : "no battles"}${b ? ` · on battle ${P.bi + 1} of ${n} on ${esc(cfPlain(c))}${x.regs[0] ? ", " + esc(x.regs[0]) : ""}` : ""}${TOUR.paused ? " · <b>paused</b>" : ""}</div>`;
    if (b) h += `<div class="wc-k wc-bk">Battle ${P.bi + 1} of ${n} · ${esc(battleLabel(b))}</div>${battleHtml(b, T, TOUR.manual)}`;
    else if (n) { const nb = c.battles[0]; h += `<div class="wc-k wc-bk">Next: battle 1 of ${n}</div><div class="wc-s">${esc(battleLabel(nb))} · ${nb.lost} down · ${nb.grid}${nb.camp ? " · " + esc(nb.camp.name || "camp") : ""}</div>`; }
    if (exp) h += `<div class="wc-k wc-bk">Conflict summary</div>` + cfSummary(c, x, T);
    return { pill, title, ctl, h };
  }

  function cfAttach(c, h, T, battleFirst) {   // other tour modes: the same conflict summary under their own card, behind Details
    const exp = W.cexp(), n = c.total || 0;
    const ctl = `<div class="wc-ctl"><span class="wc-prg">${cfPlain(c)}${c.f ? " front" : ""} · ${n} battle${n === 1 ? "" : "s"}</span><button data-k="exp" class="wc-exp" aria-expanded="${exp}">${exp ? "Less ▴" : "Conflict ▾"}</button></div>`;
    if (!exp) return { ctl, h };
    const x = cfFactsC(c);
    return { ctl, h: (battleFirst ? `<div class="wc-k wc-bk">This battle</div>` + h : h) + `<div class="wc-k wc-bk">Conflict · ${cfName(c)}</div><div class="wc-nar">${cfNarrative(c, x)}</div>` + cfSummary(c, x, T) };
  }
  /* ---------------- per-front facts, computed once per recompute (never during a jump) ---------------- */
  function frontFacts(f) {
    const near = (u, v, mM) => { const r = m2px(mM); for (const p of f.pts) if (Math.abs(p[0] - u) <= r && Math.abs(p[1] - v) <= r && dpx(p, [u, v]) <= r) return true; return false; };
    const head = { [f.a]: 0, [f.b]: 0 }, sq = { [f.a]: 0, [f.b]: 0 }, camps = { [f.a]: 0, [f.b]: 0 }, regions = new Map();
    for (const r of W.rowsAny || []) if (head[r.fac] != null && near(r.u, r.v, 1000)) { head[r.fac] += r.n; sq[r.fac]++; }
    for (const c of W.camps) if (c.kind !== "mutant" && camps[c.st.owner] != null && holds(c.st) && near(c.u, c.v, 1500)) { camps[c.st.owner]++; if (c.region) regions.set(c.region, (regions.get(c.region) || 0) + 1); }
    let cont = 0; const t = W.terr;
    if (t) { const ia = t.facs.indexOf(f.a), ib = t.facs.indexOf(f.b); for (let i = 0; i < t.own.length; i++) if (t.contested[i] && ((t.own[i] === ia && t.second[i] === ib) || (t.own[i] === ib && t.second[i] === ia))) cont++; }
    const regs = [...regions.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]).slice(0, 2);
    // census in the front's regions now and ~1 h earlier (stored history) -> real headcounts and a trend
    const hl = histLast(), h1 = hl ? histAt(hl.t - 3600) : null, cnt = (s, fa) => s ? regs.reduce((a, r) => a + ((s.reg[r] || {})[fa] || 0), 0) : null;
    const cen = { [f.a]: cnt(hl, f.a), [f.b]: cnt(hl, f.b) }, d1 = h1 ? { [f.a]: cen[f.a] - cnt(h1, f.a), [f.b]: cen[f.b] - cnt(h1, f.b) } : null;
    const h3 = hl ? histAt(hl.t - 3 * 3600) : null, pk = [f.a, f.b].sort().join("|");
    const warDead = hl && h3 && hl.wars[pk] != null && h3.wars[pk] != null ? Math.max(0, hl.wars[pk] - h3.wars[pk]) : null;
    const mid = f.mid || f.pts[0], fights = recentFights(6, mid[0], mid[1], Math.max(1500, f.lenM / 2 + 500)).filter((x) => x.fs.includes(f.a) || x.fs.includes(f.b));
    let hgain = null; if (d1 && Math.abs(d1[f.a] - d1[f.b]) >= 4) hgain = d1[f.a] > d1[f.b] ? f.a : f.b;
    return { head, sq, camps, cont: cont * CELL_M * CELL_M / 1e6, region: regs.join(" / "), live: sqFresh(), snap: (W.rowsAny || []).length > 0, sqT: W.sqT,
      cen, d1, span: hl && h1 ? hl.t - h1.t : 0, warDead, fights, hgain };
  }
  function computeFacts() {
    for (const f of W.fronts) {
      f.facts = frontFacts(f);
      if (f._liveGain === undefined) f._liveGain = f.gain || null;   // from the territory history in computeFronts
      f.gain = f._liveGain || f.facts.hgain || null; f.gainSrc = f._liveGain ? "live" : f.gain ? "census" : null;
    }
  }
  // the card's buttons are built once; only the text parts are swapped (and only when they change), so taps are never lost
  const setH = (el, h) => { if (el && el._h !== h) { el.innerHTML = h; el._h = h; } };
  function cardShell(c) {
    if (c._shell) return; c._shell = 1;
    c.innerHTML = `<div class="wc-top"><span id="wc-pill"></span><span class="wc-t" id="wc-t"></span><div class="wc-nav">
      <button data-k="-1" aria-label="Previous">◀</button><button data-k="p" class="wc-pp" id="wc-pp" aria-label="Pause">❚❚</button>
      <button data-k="1" aria-label="Next">▶</button><button data-k="m" aria-label="War panel">☰</button><button data-k="x" aria-label="Stop">✕</button></div></div>
      <div id="wc-ctl"></div><div id="wc-body"></div><div id="wc-spdrow"></div><div class="wc-prog"><i id="wc-prog"></i></div>`;
  }
  function renderCard() {
    const c = document.getElementById("wm-card"); if (!c || !TOUR.on) return;
    cardShell(c);
    const T = now(), prog = TOUR.paused ? 0 : clamp((T - TOUR.phaseT0) / (TOUR.phaseLen || 1), 0, 1);
    let h = "", pill = "", title = "", ctl = "";
    if (TOUR.mode === "conflict" && TOUR.cur && TOUR.cp) { ({ pill, title, ctl, h } = cfCard(T));
    } else if (TOUR.mode === "fight" && TOUR.cur) {
      const b = TOUR.cur;
      pill = `<span class="wm-pill" style="--c:#ff5a3c">BATTLE ${TOUR.xi + 1}/${TOUR.list.length}</span>`; title = esc(battleLabel(b));
      h = battleHtml(b, T, TOUR.manual);
      ({ ctl, h } = cfAttach(conflictOf(b), h, T, true));
    } else if (TOUR.mode === "front" && TOUR.cur) {
      const f = TOUR.cur, x = f.facts || frontFacts(f), A = f.a, B = f.b;
      const ha = x.head[A], hb = x.head[B], ca = x.cen[A], cb = x.cen[B];
      const wa = x.snap ? ha : ca || 0, wb = x.snap ? hb : cb || 0, tot = wa + wb, pa = tot ? Math.round(100 * wa / tot) : 50;
      const st = f.battles.some((b) => b.state === "active") ? ["BATTLE", "#ff5a3c"] : f.gain ? ["PUSH", "#E0B43A"] : ["HOLDING", "#9c8a55"];
      const dd = (n) => n == null ? "" : ` <span class="wm-dim">(${n > 0 ? "+" : ""}${n} in ${ago(x.span)})</span>`;
      const snapNote = x.live ? "live" : x.snap ? `squad snapshot ${ago(T - x.sqT)} old` : "squad positions are home-only";
      pill = `<span class="wm-pill" style="--c:${st[1]}">${st[0]}</span>`; title = `<span style="color:${color(A)}">${esc(A)}</span> ✕ <span style="color:${color(B)}">${esc(B)}</span>`;
      h = `<div class="wc-bar"><i style="width:${pa}%;background:${color(A)}"></i><i style="width:${100 - pa}%;background:${color(B)}"></i></div>` +
        `<div class="wc-grid"><div style="color:${color(A)}"><b>${esc(A)}</b></div><div style="color:${color(B)}"><b>${esc(B)}</b></div>` +
        `<div>${x.snap ? `<b>${ha}</b> men in ${x.sq[A]} squads ≤1 km` : "–"}</div><div>${x.snap ? `<b>${hb}</b> men in ${x.sq[B]} squads ≤1 km` : "–"}</div>` +
        `<div>${ca != null ? `<b>${ca}</b> in ${esc(x.region || "region")}${dd(x.d1 && x.d1[A])}` : ""}</div><div>${cb != null ? `<b>${cb}</b> in region${dd(x.d1 && x.d1[B])}` : ""}</div>` +
        `<div><b>${x.camps[A]}</b> camps held</div><div><b>${x.camps[B]}</b> camps held</div></div>` +
        `<div class="wc-s">${(f.lenM / 1000).toFixed(1)} km front · ${x.cont.toFixed(2)} km² contested · ${f.gain ? `<b>${esc(f.gain)}</b> gaining (${f.gainSrc === "census" ? "census, 1 h" : "territory, " + ago(f.since)})` : "no clear push"}${x.warDead != null ? ` · ${x.warDead} war deaths in 3 h` : ""} · ${gridRef(...f.mid)}</div>` +
        `<div class="wc-k">Recent fights near this front (6 h of data)</div>` +
        `<div class="wc-s">${f.battles.slice(0, 2).map((b) => `⚔ ${esc(battleLabel(b))} · ${b.lost} lost · ${ago(feedNow() - b.last)} before${feedMode() === "live" ? "" : " " + etTime(b.last)}`).join("<br>")}${f.battles.length && x.fights.length ? "<br>" : ""}` +
        `${x.fights.slice(0, 3).map((q) => `• ${q.fs.slice(0, 2).map((s) => esc(s)).join(" × ")} · ${q.dead} dead · ${esc(q.where)}${q.approx ? " (region)" : ""} · ${etTime(q.t)}`).join("<br>") || (f.battles.length ? "" : `<span class="wm-dim">None logged near here</span>`)}</div>` +
        `<div class="wc-s wm-dim">Front ${TOUR.fi + 1}/${TOUR.order.length} · men: ${snapNote}${TOUR.paused ? " · <b>paused</b> (Space or ❚❚ to resume)" : ""}${T < TOUR.cooldownUntil ? " · battle cut-ins resume in " + Math.ceil((TOUR.cooldownUntil - T) / 10) * 10 + "s" : ""}</div>`;
      ({ ctl, h } = cfAttach(conflictOf(f), h, T, false));
    } else if (TOUR.mode === "threat" && TOUR.cur) {
      const g = TOUR.cur;
      pill = `<span class="wm-pill" style="--c:${TH_COL[g.lvl]}">PRESSURE ${g.s}${g.trend != null ? " " + trendArrow(g.trend) : ""}</span>`;
      title = `${esc(g.name)} <span class="wm-dim">${g.grid}${g.items.length > 1 ? " · " + g.items.length + " camps" : ""}</span>`;
      h = thCardHtml(g, T);
    } else if (TOUR.mode === "ops" && TOUR.cur) { ({ pill, title, h } = opsCard(TOUR.cur, T));
    } else if (TOUR.mode === "sweep") { ({ pill, title, h } = sweepCard(T)); if (TOUR.cur && TOUR.cur.pts) ({ ctl, h } = cfAttach(conflictOf(TOUR.cur), h, T, false));
    } else { const R = tourRegion(); title = R ? `Nothing to tour in ${esc(R)}` : "No hostile fronts or battles to show"; h = R ? `<div class="wc-s">No fronts, threatened camps or fights in ${esc(R)} right now. Turn off <b>This region</b> to tour the whole Zone.</div>` : ""; }
    { const R = tourRegion(); if (TOUR.mode && R) pill += `<span class="wm-pill wc-rgnp" style="--c:#b8a874">${esc(R)} only</span>`; else if (TOUR.mode && W.regionOnly && !R) pill += `<span class="wm-pill wc-rgnp" style="--c:#8f8770">Region ? · whole Zone</span>`; }
    setH(document.getElementById("wc-pill"), pill); setH(document.getElementById("wc-t"), title); setH(document.getElementById("wc-ctl"), ctl); setH(document.getElementById("wc-body"), h);
    setH(document.getElementById("wc-spdrow"), speedRow());
    const pp = document.getElementById("wc-pp"); if (pp) { const t = TOUR.paused ? "▶" : "❚❚"; if (pp.textContent !== t) { pp.textContent = t; pp.setAttribute("aria-label", TOUR.paused ? "Resume" : "Pause"); } }
    const pr = document.getElementById("wc-prog"); if (pr) pr.style.width = Math.round(prog * 100) + "%";
  }

  /* ---------------- go to ---------------- */
  function goTo(k, i) {
    const m = M(), z0 = baseZ(); tourStop("off");
    if (!(W.view && W.view.desk)) openSheet(false);
    if (k === "b") { const b = W.battles.find((x) => x.id === i); if (b) { m.flyTo(LLf(b.u, b.v), Math.min(m.getMaxZoom(), z0 + 3.5), { duration: 1.2 }); setTimeout(() => b._mk && b._mk.openPopup(), 1300); } }
    else if (k === "f") { const [key, at] = i.split("@"), [mu, mv] = (at || "0,0").split(",").map(Number); let f = null, bd = 1e9;
      for (const x of W.fronts) if (x.key === key) { const d = dpx(x.mid, [mu, mv]); if (d < bd) { bd = d; f = x; } } if (f) m.flyToBounds(L.latLngBounds(f.pts.map((p) => LLf(...p))), { padding: [40, 40], maxZoom: z0 + 3.5, duration: 1.2 }); }
    else if (k === "r") { const f = (W.ralFronts || []).find((x) => x.n === +i); if (f) { if (!W.layers.ral) { W.layers.ral = true; drawRAL(); } m.flyTo(LLf(...f.center), z0 + 2.5, { duration: 1.2 }); } }
    else if (k === "t") { const g = (W.thClusters || []).find((x) => x.id === i); if (g) { const pts = g.items.map((x) => LLf(x.c.u, x.c.v)).concat(g.raids.map(([, l]) => LLf(l.u, l.v)));
      m.flyToBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: z0 + 3.5, duration: 1.2 }); } }
    else if (k === "p") { const [u, v] = i.split(",").map(Number); m.flyTo(LLf(u, v), Math.min(m.getMaxZoom(), z0 + 3.5), { duration: 1.2 }); }
  }

  /* ---------------- compute loop ---------------- */
  const panning = () => { const m = M(); return !!(W._glide || (m && ((m._panAnim && m._panAnim._inProgress) || m._flyToFrame))); };
  function campSig() { let s = ""; for (const c of W.camps) if (c.kind !== "mutant") s += (c.st.owner || "").slice(0, 2) + (c.st.state || "")[0] + Math.round((c.st.conf || 0) * 4); return s; }
  function recompute(force) {
    updateHostility(); ingestPins(); mergeCensusHist();
    const T = now();
    if (!W.replayT) W.battles = buildBattles();
    updateCamps(); seedFromSnapshot();
    if (!W.on) { saveCamps(); return; }
    let full = !!force;
    if (!W.replayT) {
      const sig = campSig() + "|" + W.hostile.size;
      const due = force || !W.terr || (sig !== W._sig && T - W.lastTerr >= 30) || T - W.lastTerr >= 300;
      if (due && !(TOUR.on && panning() && !force)) {
        const t0 = performance.now();
        W.terr = computeTerritory(); const fr = computeFronts(W.terr); W.fronts = fr.fronts; W.borders = fr.borders; W.lastTerr = T; W._sig = sig;
        computeFacts(); W.frontOrder = frontOrder(); for (const f of W.frontOrder) frontPlan(f);
        W.perf.terrMs = Math.round(performance.now() - t0);
      } else {
        for (const f of W.fronts) f.battles = W.battles.filter((b) => b.state !== "ended" && f.pts.some((p) => dpx(p, [b.u, b.v]) < m2px(600)));
        if (T - (W._factsT || 0) > 20) { computeFacts(); W._factsT = T; }
      }
    }
    if (!W.replayT) { const t0 = performance.now(); computeThreat(); W.perf.threatMs = Math.round(performance.now() - t0); }
    if (force) { drawGrid(); drawRAL(); }
    if (!W.replayT) {
      if (userMoving()) W._dirty = full || W._dirty === 2 ? 2 : 1;   // v7: never rebuild markers under a moving map; moveend renders it
      else { W._dirty = 0; const t0 = performance.now(); renderAll(full); W.perf.renderMs = Math.round(performance.now() - t0); }
    }
    saveCamps(); renderStatus();
    const ae = document.activeElement; if (!(ae && ae.closest && ae.closest("#wm-sheet") && ae.tagName === "INPUT") && !panning()) renderSheet(true);
    tourOnData(); if (!userMoving()) layout();
  }
  W.perf = {};
  W.TH = TH;   // tunable from the console (W.TH.HOME = …; W._thKey = null; W.debug.threat())
  W.debug = { drawLines, renderAll, recompute: (f) => recompute(f), layout, threat: computeThreat, regional: regionalPressure };
  function bump(k) { W.fails[k] = (W.fails[k] || 0) + 1; W.fails[k + "At"] = Date.now(); }
  function skip(k) { return (W.fails[k] || 0) >= 3 && Date.now() - (W.fails[k + "At"] || 0) < 60000; }
  async function poll() {
    try {
      const bbp = window.BBP && BBP.d && (Date.now() - (BBP.fetchedAt || 0) < 15000) ? BBP.d : null;
      if (!bbp && (GH_PAGES || skip("sq"))) throw 0;
      const d = bbp || await getJSON("squads_live.json");
      W.status.sq = { ok: true }; W.fails.sq = 0;
      if (!W.sq || d.rev !== W.sq.rev) { W.sq = d; tickRows(); }
    } catch (e) { W.status.sq = { ok: false, why: GH_PAGES ? "not published" : "" }; if (e !== 0) bump("sq"); W.rows = []; }
    try { if (GH_PAGES || skip("live")) throw 0; W.live = await getJSON("live.json"); W.status.live = { ok: true }; W.fails.live = 0; }
    catch (e) { W.status.live = { ok: false }; if (e !== 0) bump("live"); }
    if (!GH_PAGES && !skip("zp") && now() - (W._zpT || 0) > 60) {
      W._zpT = now();
      try { const z = await getJSON("zonepulse.json"); const m = /captures\s+(\d+)/.exec((z.chronicle_summary && z.chronicle_summary.text) || ""); W.zpCaptures = m ? +m[1] : null; W.fails.zp = 0; } catch (e) { bump("zp"); }
    }
    if (typeof S === "undefined" || !S.data) { try { W.data = await getJSON("data.json"); } catch (e) { /* page will retry */ } }
    try { recompute(false); } catch (e) { console.error("war map", e); }
    setTimeout(poll, document.hidden ? 20000 : POLL_MS);
  }
  async function init() {
    const m = M(); if (!m || typeof L === "undefined") return setTimeout(init, 500);
    css(); panes();
    if (!m._zhStop) { const st = m._stop; m._zhStop = true; m._stop = function () { cancelGlide(); return st.apply(this, arguments); }; }   // v8: drag / zoom / setView end a tour glide
    for (const k of ["terr", "lines", "camps", "scars", "battles", "forces", "grid", "ring", "ral", "threat", "thlinks", "thzones", "units", "bases", "assaults", "poi"]) G[k] = L.layerGroup();
    W.unitLayer = new UnitCanvas(); G.units.addLayer(W.unitLayer);   // one canvas for every unit counter (Claude A9)
    await Promise.all([
      getJSON("camps_static.json").then(initCamps).catch((e) => console.warn("war map: no camps_static.json", e)),
      getJSON("ral_fronts.json").then((j) => { W.ralFronts = j.fronts || []; }).catch(() => { W.ralFronts = []; }),
      loadHist()]);
    ui();
    for (const e of W.captures.concat(W.found || [])) { if (e.from) e.from = name(e.from); if (e.to) e.to = name(e.to); }   // Noontide -> Noon in saved logs
    document.addEventListener("visibilitychange", () => { if (document.hidden) saveCamps(true); });
    if (store.get("on", false)) setMode(true);
    poll();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
