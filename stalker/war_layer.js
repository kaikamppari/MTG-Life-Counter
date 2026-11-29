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
      mutants: true, battles: true, scars: true, forces: true, grid: false, ring: true, look: true, ral: false, threat: true, thlinks: true, thzones: true }, store.get("layers", {})),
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
    const ci = (k) => d.cols.indexOf(k), I = { id: ci("id"), u: ci("u"), v: ci("v"), fac: ci("fac"), n: ci("n"), reg: ci("region"), act: ci("act"), mv: ci("moving"), roles: ci("roles") };
    return d.squads.map((r) => {
      const fa = (d.facs || [])[r[I.fac]] || {}, ac = (d.acts || [])[r[I.act]] || null, dd = (ac && ac.d) || "";
      const rm = RAID_RE.exec(dd), lm = LOSS_RE.exec(dd), tm = TREK_RE.exec(dd), act = ac ? ac.a : "", moving = !!r[I.mv];
      return { id: String(r[I.id]), u: r[I.u], v: r[I.v], n: r[I.n] || 0, fac: fa.m ? "Mutants" : name(fa.f), mut: !!fa.m, kind: fa.kind || "",
        region: (d.regions || {})[String(r[I.reg])] || "", act, actD: dd, moving, roles: I.roles >= 0 ? r[I.roles] || "" : "",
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
    const D = dataObj(), out = [];
    for (const s of (D && D.squads) || []) if (s.u != null && s.alive !== false && !s.mutant)
      out.push({ id: "ds" + s.id, u: s.u, v: s.v, n: s.n || 0, fac: name(s.faction), mut: false, settled: false, raid: null, loss: null, tracker: true, region: s.region || "" });
    return { rows: out, src: out.length ? "tracker" : "none" };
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
  const rnd = () => RND || (RND = L.svg({ pane: "warLines", padding: 1.5 }));
  function panes() {
    const m = M();
    const mk = (n, z, pe) => { if (!m.getPane(n)) { m.createPane(n); m.getPane(n).style.zIndex = z; m.getPane(n).style.pointerEvents = pe ? "" : "none"; } };
    mk("warTerr", 260); mk("warLines", 430); mk("warThreat", 445); mk("warCamps", 452, true); mk("warScars", 455, true); mk("warForce", 642, true); mk("warBattle", 648, true); mk("warTop", 652, true);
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
    const col = color(st.owner), op = st.state === "STALE" ? (st.lastObs && now() - st.lastObs < 86400 ? .62 + .38 * (st.conf || 0) : .35 + .5 * (st.conf || 0)) : st.state === "CONFIG" ? .7 : st.state === "OFF" ? .5 : 1;
    let tag = "";
    if (st.underAttack) tag = `<span class="wm-tag atk">UNDER ATTACK</span>`;
    else if (st.state === "VACANT" && !st.vacGuess) { const left = VACANT_S - (T - (st.vacantSince || T)); tag = `<span class="wm-tag vac">VACANT${left > 0 ? " " + mmss(left) : ""}</span>`; }
    else if (st.state === "CONTESTED") tag = `<span class="wm-tag con">CONTESTED</span>`;
    else if (st.threat && !(st.th && st.th.lvl && W.layers.threat)) tag = `<span class="wm-tag thr">THREATENED · ${esc(st.threat.by)} ×${st.threat.n}</span>`;
    const q = st.state === "STALE" ? `<em>?</em>` : "";
    const cls = `wm-camp k-${c.kind} s-${st.state}${st.underAttack ? " atk" : ""}`;
    const sig = [st.owner, st.state, st.underAttack ? 1 : 0, st.threat ? st.threat.by + st.threat.n : "", st.state === "VACANT" ? Math.floor((T - (st.vacantSince || T)) / 15) : 0, Math.round(op * 10)].join("|");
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
        L.polyline([LLf(tr.u, tr.v), LLf(tr.target.u, tr.target.v)], { pane: "warForce", color: col, weight: 2, opacity: .9, dashArray: "8 6", interactive: false }).addTo(G.forces);
        L.marker(LLf((tr.u + tr.target.u) / 2, (tr.v + tr.target.v) / 2), { pane: "warForce", interactive: false, icon: L.divIcon({ className: "wm-axis", iconSize: [0, 0], html: `<span style="color:${col}">→ ${esc(tr.target.name || tr.target.region || gridRef(tr.target.u, tr.target.v))}</span>` }) }).addTo(G.forces);
      }
      L.marker(LLf(tr.u, tr.v), { pane: "warForce", keyboard: false, icon: L.divIcon({ className: "wm-nato", iconSize: [30, 30], iconAnchor: [15, 15],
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
  function renderAll(full) {   // territory + lines only when they changed (the territory PNG is the expensive part)
    const T = W.replayT || now();
    const lsig = W.fronts.map((f) => f.key + (f.gain || "") + (f.battles.some((b) => b.state === "active") ? "!" : "")).join(",") + "|" + W.borders.length + JSON.stringify(W.layers);
    if (full || W._terrDrawn !== W.terr || W._terrLayers !== W.layers.territory + "" + W.layers.contested) { drawTerritory(W.terr); W._terrDrawn = W.terr; W._terrLayers = W.layers.territory + "" + W.layers.contested; }
    if (full || W._lsig !== lsig) { drawLines(); W._lsig = lsig; }
    drawCamps(W.replayStates); drawBattles(T); drawForces(); drawRing(); drawThreat(); drawThreatZones(full);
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
  function thTagHtml(x, phone) {
    const att = x.by.length ? x.by : x.near.slice(0, 1), ar = trendArrow(x.trend);
    const who = att.slice(0, phone ? 1 : 2).map(([f, n]) => `${esc(phone ? f.slice(0, 3).toUpperCase() : f)} ×${n}`).join(" + ");
    return `<span class="wm-tag th${x.lvl}">⚠ ${x.s}${ar ? " " + ar : ""}${who ? " · " + who : ""}${x.tier === "inferred" ? " ?" : ""}</span>`;
  }
  function quad(a, b, bend, n) {   // quadratic curve a->b bowed to the left of travel
    const cx = (a[0] + b[0]) / 2 - (b[1] - a[1]) * bend, cy = (a[1] + b[1]) / 2 + (b[0] - a[0]) * bend, out = [];
    for (let i = 0; i <= n; i++) { const t = i / n, s = 1 - t; out.push([s * s * a[0] + 2 * s * t * cx + t * t * b[0], s * s * a[1] + 2 * s * t * cy + t * t * b[1]]); }
    return out;
  }
  const thRingMk = new Map();
  function drawThreat() {
    const m = M(), z = m.getZoom(), z0 = baseZ(), phone = !(W.view && W.view.desk), list = W.replayT ? (W.replayTh || []) : (W.thList || []);
    const keep = new Set(), placed = [], vb = m.getBounds().pad(TOUR.on ? 0.8 : 0.15), mb = m.getBounds();
    // rings (+ tag on the ring marker, collision-culled in screen space, best score first)
    if (W.layers.threat) for (const x of list) {
      if (x.lvl < 1 || !vb.contains(LLf(x.c.u, x.c.v))) continue;
      if (x.lvl === 1 && z < z0 + 1 && x.tier === "inferred") continue;   // overview: inferred ELEVATED stays in the zones layer
      const rg = thRingHtml(x), p = m.latLngToContainerPoint(LLf(x.c.u, x.c.v)), tw = phone ? 86 : 150;
      const box = [p.x - tw / 2, p.y + rg.r / 2, p.x + tw / 2, p.y + rg.r / 2 + 16];
      const tagOk = mb.contains(LLf(x.c.u, x.c.v)) && !placed.some((b) => b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3]) && placed.length < (phone ? 8 : 24);
      if (tagOk) placed.push(box);
      const html = rg.html + (tagOk ? `<div class="tg" style="top:${rg.r / 2}px">${thTagHtml(x, phone)}</div>` : ""), sig = rg.sig + "|" + (tagOk ? thTagHtml(x, phone) : "");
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
      const col = color(l.fac), pts = quad([l.u, l.v], [x.c.u, x.c.v], 0.18, 14), ll_ = pts.map((p) => LLf(...p));
      const wt = (1.5 + Math.sqrt(l.n) * 0.9) * (l.primary ? 1 : 0.6);
      L.polyline(ll_, { pane: "warLines", renderer: rnd(), color: "#0b0a08", weight: wt + 2.5, opacity: 0.7, interactive: false }).addTo(G.thlinks);
      L.polyline(ll_, { pane: "warLines", renderer: rnd(), color: col, weight: wt, opacity: l.primary ? 0.95 : 0.5, interactive: false, className: "wm-thl ph-" + l.ph }).addTo(G.thlinks);
      const a = pts[pts.length - 2], b = pts[pts.length - 1], deg = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
      L.marker(LLf(...b), { pane: "warThreat", interactive: false, keyboard: false, icon: L.divIcon({ className: "wm-tha", iconSize: [0, 0], html: `<i style="--c:${col};transform:rotate(${deg}deg) translate(-${Math.round(clamp(16 + 5 * Math.sqrt(x.raw), 18, 58) / 2 + 12)}px,-6px)"></i>` }) }).addTo(G.thlinks);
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
      TOUR.torder = (W.thClusters || []).filter((g) => g.s >= TH.TOUR_MIN).slice(0, 10); i = Math.max(0, i % Math.max(1, TOUR.torder.length));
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
      const k = e.target.closest("[data-k]"); if (!k) return; const kk = k.dataset.k;
      if (kk === "x") tourStop("off"); else if (kk === "p") tourPause(!TOUR.paused); else if (kk === "m") openSheet(true); else tourStepKey(+kk);
    });
    const m = M(), el = m.getContainer();
    const stop = () => { if (TOUR.on && now() - TOUR.startedAt > 0.6) tourStop("you moved the map"); };
    ["pointerdown", "touchstart", "wheel"].forEach((ev) => el.addEventListener(ev, stop, { passive: true }));
    m.on("dragstart", stop);
    let zl = 0; m.on("zoomend", () => { if (!W.on) return; drawCamps(W.replayStates); if (W._terrOv) W._terrOv.setOpacity(terrOpacity());
      const zi = m.getZoom() >= baseZ() + 1.5; if (zi !== zl) { zl = zi; drawLines(); } drawThreat(); });
    m.on("moveend", () => { if (W.on) drawThreat(); });   // also during the tour, so rings are there when a glide lands
    document.addEventListener("keydown", (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || "")) return;
      if (e.key === "PageDown" || e.key === "PageUp") { e.preventDefault(); if (!W.on) setMode(true); tourStepKey(e.key === "PageDown" ? 1 : -1); }
      else if ((e.key === "End" || e.key === "Escape") && TOUR.on) { e.preventDefault(); tourStop("off"); }
      else if (e.key === " " && TOUR.on) { e.preventDefault(); tourPause(!TOUR.paused); }
      else if ((e.key === "+" || e.key === "=" || e.key === "-") && TOUR.on) { const ks = ["slow", "normal", "fast"], i = ks.indexOf(W.speed); setSpeed(ks[clamp(i + (e.key === "-" ? -1 : 1), 0, 2)]); }
    });
    window.addEventListener("resize", () => { clearTimeout(W._lt); W._lt = setTimeout(layout, 80); });
    try { new MutationObserver(() => layout()).observe(document.body, { attributes: true, attributeFilter: ["class"] }); } catch (e) { /* old browser */ }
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
    if (c) { c.style.width = Math.min(desk ? 600 : 9999, avail) + "px"; c.style.maxHeight = Math.max(140, Math.min(desk ? 420 : 300, bottom - top - stH - 80)) + "px"; }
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
    const tourBtn = `<div style="display:flex;gap:6px;margin:4px 0 2px"><button class="wm-btn${TOUR.on ? " on" : ""}" data-act="tour" style="flex:1">${TOUR.on ? "■ Stop war tour" : "▶ War tour (threat + fronts + fights)"}</button><button class="wm-btn" data-act="exit">Exit war map</button></div>`;
    if (W.tab === "sitrep") {
      const alive = census(), sat = alive && alive >= POP_CAP * SAT_FRAC, DT = dataTime(), stale = now() - DT > 900;
      h += tourBtn + speedRow();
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
      h += tourBtn + speedRow() + thTab();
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
      const L_ = [["territory", "Territory (influence)"], ["contested", "Contested hatching"], ["fronts", "Front lines + pressure barbs"], ["borders", "Allied / neutral borders (dotted)"], ["camps", "Camps"], ["mutants", "Mutant lairs (grey hatched)"], ["battles", "Battles"], ["scars", "Battle scars (history)"], ["threat", "Threat rings + tags (pressure per camp)"], ["thlinks", "Threat links (marches, pressure axes)"], ["thzones", "Pressure zones (isolines 15 / 35 / 60)"], ["forces", GH_PAGES ? "Forces (live feed only; not on this copy)" : "Forces (big moving squads + capture marches)"], ["grid", "Lettered 1 km grid"], ["ring", "Online radius ring"], ["ral", "Real A-Life front areas"], ["look", "War look: desaturated map, page layers hidden"]];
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
    renderStatus();
  }
  W.tourMix = ["mixed", "threat", "fronts"].includes(store.get("mix", "mixed")) ? store.get("mix", "mixed") : "mixed";
  function setMix(k) { W.tourMix = k; store.set("mix", k); document.querySelectorAll("[data-mix]").forEach((b) => b.classList.toggle("on", b.dataset.mix === k)); if (TOUR.on && !TOUR.paused && TOUR.mode !== "fight") { TOUR.order = []; TOUR.torder = []; k === "fronts" ? goFront(0, true) : goThreat(0); } }
  const speedRow = () => `<div class="wc-spd">Tour speed ${["slow", "normal", "fast"].map((k) => `<button data-spd="${k}" class="${W.speed === k ? "on" : ""}">${SPEED_LABEL[k]}</button>`).join("")}</div>` +
    `<div class="wc-spd">Tour ${[["mixed", "Mixed"], ["threat", "Threat"], ["fronts", "Fronts"]].map(([k, t]) => `<button data-mix="${k}" class="${W.tourMix === k ? "on" : ""}">${t}</button>`).join("")}</div>`;
  function tourPause(on) {
    if (!TOUR.on) return;
    TOUR.paused = !!on;
    if (on) { clearTimers(); TOUR.pausedPhase = TOUR.phase; phase("paused", 1); }
    else if (TOUR.mode === "fight") goFight(TOUR.xi, TOUR.manual); else if (TOUR.mode === "threat") goThreat(TOUR.ti || 0); else goFront(TOUR.fi < 0 ? 0 : TOUR.fi);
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
    const cardTop = kr && kr.height > 40 ? kr.top - cr.top : H - 300;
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
  function moveTo(u, v, dur, ox, oy) {
    const m = M(), tgt = viewCenter(u, v, TOUR.z, ox, oy);
    if (Math.abs(m.getZoom() - TOUR.z) < 0.01) m.panTo(tgt, { animate: true, duration: dur, easeLinearity: 0.3, noMoveStart: true });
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
    if (!fromThreat && W.tourMix !== "fronts" && TOUR.order.length && i >= TOUR.order.length && (W.thClusters || []).some((g) => g.s >= TH.TOUR_MIN)) { TOUR.order = []; TOUR.torder = []; return goThreat(0); }
    // the order is ranked once per loop (re-ranking mid-loop skipped or repeated fronts); fresh front objects are matched by pair + place
    if (!TOUR.order.length || i >= TOUR.order.length) { TOUR.order = (W.frontOrder && W.frontOrder.length ? W.frontOrder : frontOrder()).slice(); if (i >= 0) i = 0; }
    else TOUR.order = TOUR.order.map((o) => W.fronts.find((f) => f.key === o.key && dpx(f.mid, o.mid) < m2px(400)) || o);
    if (!TOUR.order.length) { TOUR.mode = null; return renderCard(); }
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
  function backToFronts() { TOUR.cooldownUntil = now() + 60; TOUR.seen = new Set(); if (TOUR.resume === "threat" && W.tourMix !== "fronts") return goThreat(TOUR.ti || 0); goFront(TOUR.fi < 0 ? 0 : TOUR.fi + (TOUR.mode === "front" ? 0 : 1)); }
  function tourOnData() {
    if (!TOUR.on) return;
    const T = now(), ranked = fcRanked(), S_ = SP();
    if (TOUR.mode !== "fight") {
      if (TOUR.paused) return renderCard();
      // cut to a battle only between legs (glide) or for a big fight; never mid-pan for a middling score
      if (ranked.length && T >= TOUR.cooldownUntil && ((TOUR.phase !== "pan" && TOUR.phase !== "dwell") || ranked[0].fc >= 8)) { TOUR.list = ranked; TOUR.seen = new Set(); return goFight(0); }
      if (!TOUR.mode) goFront(0);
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
    const m = M(); TOUR.z = Math.min(m.getMaxZoom(), baseZ() + 3);
    TOUR.on = true; TOUR.paused = false; TOUR.order = []; TOUR.startedAt = now(); TOUR.cooldownUntil = 0; TOUR.seen = new Set();
    if (!(W.view && W.view.desk)) openSheet(false);
    document.getElementById("wm-card").style.display = "block"; layout();
    const ranked = fcRanked();
    if (ranked.length) { TOUR.list = ranked; goFight(0); }
    else if (W.tourMix !== "fronts" && (W.thClusters || []).some((g) => g.s >= TH.TOUR_MIN)) goThreat(0); else goFront(0, true);
    clearInterval(TOUR.tick); TOUR.tick = setInterval(tourOnData, 1000);
    renderSheet();
  }
  function tourStop() {
    TOUR.on = false; TOUR.paused = false; clearTimers(); clearInterval(TOUR.tick); TOUR.mode = null; layout();
    const c = document.getElementById("wm-card"); if (c) c.style.display = "none";
    renderSheet(); renderStatus();
  }
  function tourStepKey(dir) {
    const ranked = fcRanked();
    if (!TOUR.on) { tourStart(); if (!ranked.length) return; }
    if (ranked.length && TOUR.mode === "fight") { TOUR.list = ranked; return goFight(TOUR.xi + dir, true); }
    if (TOUR.mode === "threat") return goThreat(TOUR.ti + dir);
    goFront(TOUR.mode === "front" ? TOUR.fi + dir : 0);
  }
  W.tour = { start: tourStart, stop: tourStop, step: tourStepKey, pause: tourPause, ranked: fcRanked, score: fcScore, front: (i) => goFront(i), speed: setSpeed };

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
      <div id="wc-body"></div><div id="wc-spdrow"></div><div class="wc-prog"><i id="wc-prog"></i></div>`;
  }
  function renderCard() {
    const c = document.getElementById("wm-card"); if (!c || !TOUR.on) return;
    cardShell(c);
    const T = now(), prog = TOUR.paused ? 0 : clamp((T - TOUR.phaseT0) / (TOUR.phaseLen || 1), 0, 1);
    let h = "", pill = "", title = "";
    if (TOUR.mode === "fight" && TOUR.cur) {
      const b = TOUR.cur;
      pill = `<span class="wm-pill" style="--c:#ff5a3c">BATTLE ${TOUR.xi + 1}/${TOUR.list.length}</span>`; title = esc(battleLabel(b));
      h =
        `<div class="wc-s">${b.sides.slice(0, 4).map((s) => `<span style="color:${color(s.f)}">${esc(s.f)}${s.n ? " " + s.n : ""}${s.lost ? " −" + s.lost : ""}</span>`).join(" · ")}</div>` +
        `<div class="wc-s">${b.men ? b.men + " involved · " : ""}${b.lost} down · ${b.pins} reports · started ${ago(T - b.first)} ago · ${b.grid}${b.camp ? " · " + esc(b.camp.name || "camp") + (b.camp.st && b.camp.st.underAttack ? " UNDER ATTACK" : "") : ""}</div>` +
        `<div class="wc-s wm-dim">${esc(b.src.join(", "))} · FightCam score ${b.fc != null ? b.fc.toFixed(1) : "?"}${TOUR.manual ? " · stepped" : ""}</div>`;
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
    } else if (TOUR.mode === "threat" && TOUR.cur) {
      const g = TOUR.cur;
      pill = `<span class="wm-pill" style="--c:${TH_COL[g.lvl]}">PRESSURE ${g.s}${g.trend != null ? " " + trendArrow(g.trend) : ""}</span>`;
      title = `${esc(g.name)} <span class="wm-dim">${g.grid}${g.items.length > 1 ? " · " + g.items.length + " camps" : ""}</span>`;
      h = thCardHtml(g, T);
    } else { title = "No hostile fronts or battles to show"; h = ""; }
    setH(document.getElementById("wc-pill"), pill); setH(document.getElementById("wc-t"), title); setH(document.getElementById("wc-body"), h);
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
  const panning = () => { const m = M(); return !!(m && ((m._panAnim && m._panAnim._inProgress) || m._flyToFrame)); };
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
    if (!W.replayT) { const t0 = performance.now(); renderAll(full); W.perf.renderMs = Math.round(performance.now() - t0); }
    saveCamps(); renderStatus();
    const ae = document.activeElement; if (!(ae && ae.closest && ae.closest("#wm-sheet") && ae.tagName === "INPUT") && !panning()) renderSheet(true);
    tourOnData(); layout();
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
    for (const k of ["terr", "lines", "camps", "scars", "battles", "forces", "grid", "ring", "ral", "threat", "thlinks", "thzones"]) G[k] = L.layerGroup();
    await Promise.all([
      getJSON("camps_static.json").then(initCamps).catch((e) => console.warn("war map: no camps_static.json", e)),
      getJSON("ral_fronts.json").then((j) => { W.ralFronts = j.fronts || []; }).catch(() => { W.ralFronts = []; }),
      loadHist()]);
    ui();
    document.addEventListener("visibilitychange", () => { if (document.hidden) saveCamps(true); });
    if (store.get("on", false)) setMode(true);
    poll();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
