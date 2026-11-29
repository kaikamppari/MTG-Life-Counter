/* War layer for Zone Heat: "Fronts" + "Battles" (Voynich, 29 Nov 2026).
   Add-on like muster_layer.js: include after the page's own scripts:
     <script src="war_layer.js?v=1"></script>
   Needs ral_fronts.json next to index.html. Reads what the page/logger already serve:
     - squads_live.json  (bb_squads.py: every Black Box squad, 5 s)    -> people at each front, "fighting" squads, member drops
     - live.json         (Zone Wanderers live fights, LAN only)         -> fights with sides / fielded / lost
     - data.json         (S.data: conflicts = DLFR chronicle, Zone Messages, Zone Wanderers)
   Nothing here writes anything. No logger change needed for this file.
   Phone first: one round "War" button, bottom sheet with two tabs, 44 px rows, Go buttons, Tour + Follow. */
(function () {
  "use strict";
  const FRONTS_URL = "ral_fronts.json", SQ_URL = "squads_live.json", LIVE_URL = "live.json";
  const POLL_MS = 5000, PPM = 0.18772;               // map.jpg px per metre
  const FRONT_R_M = 900, BATTLE_R_M = 300, BATTLE_KEEP_S = 900, HALF_LIFE_S = 300;
  const EN = { Neutrals: "Loners", Neutral: "Loners", Stalker: "Loners", Varta: "Ward", Militaries: "Military", Army: "Military",
    Iskra: "Spark", Corpus: "Corps", Noon: "Noontide", Mercs: "Mercenaries", Merc: "Mercenaries", Bandit: "Bandits",
    SultanBandits: "Bandits", Ecologists: "Scientists", Scientist: "Scientists" };
  const PAL = { Bandits: "#FF8A1F", Loners: "#FFE03D", Duty: "#F03A2E", Freedom: "#3FDC4A", Ward: "#27C6F5", Mercenaries: "#7E8CFF",
    Spark: "#C77DFF", Monolith: "#FFFFFF", Military: "#A4B53A", Noontide: "#FF5FAE", Corps: "#D4A84B", Scientists: "#7FE0C8", Mutants: "#9A9A9A" };
  const STATE = { battle: ["BATTLE", "#ff3b30"], hot: ["HOT", "#ff9500"], massing: ["MASSING", "#ffd60a"], quiet: ["QUIET", "#8e8e93"], dormant: ["DORMANT", "#636366"] };
  const W = window.WarLayer = { fronts: [], battles: [], prev: new Map(), losses: [], sq: null, live: null, tab: "fronts",
    follow: false, tour: false, tourIdx: 0, lastUser: 0, lastFollowId: null, status: {} };

  const M = () => (typeof map !== "undefined" ? map : window.map);
  const LLf = (u, v) => (typeof ll === "function" ? ll(u, v) : L.latLng(-v, u));
  const name = (f) => { if (!f) return "Unknown"; f = String(f); return EN[f] || f; };
  const color = (f) => PAL[name(f)] || (typeof lvTextColor === "function" ? lvTextColor(f) : "#cccccc");
  const now = () => Date.now() / 1000;
  const dpx = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const ago = (s) => { s = Math.max(0, Math.round(s)); return s < 60 ? s + "s" : s < 3600 ? Math.floor(s / 60) + "m" : Math.floor(s / 3600) + "h"; };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  async function getJSON(u) { const r = await fetch(u + (u.includes("?") ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" }); if (!r.ok) throw new Error(r.status); return r.json(); }

  /* ---------------- css + ui ---------------- */
  function css() {
    const st = document.createElement("style"); st.id = "war-layer-css";
    st.textContent = `
.war-btn{position:fixed;right:calc(76px + env(safe-area-inset-right));bottom:calc(160px + env(safe-area-inset-bottom));z-index:1200;
 width:56px;height:56px;border-radius:50%;border:2px solid #ff3b30;background:rgba(10,11,8,.94);color:#f2eee2;font:800 12px/1 system-ui,sans-serif;
 box-shadow:0 2px 10px rgba(0,0,0,.6);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;cursor:pointer}
.war-btn .n{font:800 11px/1 system-ui;color:#ff3b30}
.war-sheet{position:fixed;left:0;right:0;bottom:0;z-index:1250;max-height:58vh;display:none;flex-direction:column;background:rgba(14,15,12,.97);
 color:#e8e3d1;border-top:2px solid #ff3b30;border-radius:14px 14px 0 0;padding-bottom:env(safe-area-inset-bottom);font:14px/1.35 system-ui,-apple-system,sans-serif}
@media(min-width:900px){.war-btn{right:calc(84px + env(safe-area-inset-right));bottom:24px}.war-sheet{left:auto;right:12px;bottom:12px;width:420px;border-radius:14px;border:2px solid #ff3b30;max-height:70vh}}
.war-sheet.open{display:flex}
.war-hd{display:flex;align-items:center;gap:6px;padding:8px 10px 6px}
.war-tab{flex:1;min-height:44px;border:1px solid #3a3a36;background:#1c1d19;color:#e8e3d1;border-radius:10px;font:700 15px system-ui}
.war-tab.on{background:#ff3b30;border-color:#ff3b30;color:#fff}
.war-x{width:44px;height:44px;border:0;background:none;color:#aaa;font:700 22px system-ui}
.war-tools{display:flex;gap:6px;padding:0 10px 6px}
.war-tool{flex:1;min-height:40px;border:1px solid #3a3a36;background:#1c1d19;color:#e8e3d1;border-radius:10px;font:600 13px system-ui}
.war-tool.on{border-color:#ffd60a;color:#ffd60a}
.war-list{overflow-y:auto;-webkit-overflow-scrolling:touch;padding:0 10px 8px}
.war-row{display:flex;align-items:center;gap:10px;min-height:56px;padding:6px 0;border-bottom:1px solid #26261f}
.war-num{flex:none;width:30px;height:30px;border-radius:50%;border:2px solid var(--c);display:flex;align-items:center;justify-content:center;font:800 13px system-ui}
.war-main{flex:1;min-width:0}.war-t{font:700 15px system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.war-s{font:12.5px/1.3 system-ui;color:#b9b4a0}.war-pill{display:inline-block;padding:1px 6px;border-radius:8px;font:800 11px system-ui;color:#0a0b08;background:var(--c);margin-right:4px}
.war-go{flex:none;min-width:56px;min-height:44px;border-radius:10px;border:1px solid #ff3b30;background:#2a0f0d;color:#fff;font:800 14px system-ui}
.war-bar{display:flex;height:6px;border-radius:3px;overflow:hidden;margin-top:4px;background:#333}
.war-foot{padding:6px 10px 10px;font:11.5px/1.35 system-ui;color:#8c8873}
.war-badge{background:none!important;border:0!important}
.war-badge div{width:30px;height:30px;border-radius:50%;background:rgba(10,11,8,.92);border:3px solid var(--c);color:#fff;
 font:800 13px/24px system-ui;text-align:center;box-shadow:0 0 0 1px #000,0 0 10px var(--c)}
.war-boom{background:none!important;border:0!important;pointer-events:auto}
.war-boom div{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:50%;border:3px solid #ff3b30;background:rgba(255,59,48,.18)}
.war-boom div.p{animation:warp 1.6s ease-out infinite}
@keyframes warp{0%{opacity:.9;transform:translate(-50%,-50%) scale(.6)}100%{opacity:0;transform:translate(-50%,-50%) scale(1.6)}}
.war-boom span{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font:800 12px system-ui;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap}
`;
    document.head.appendChild(st);
  }
  function ui() {
    const b = document.createElement("button"); b.className = "war-btn"; b.id = "war-btn";
    b.innerHTML = `<span>WAR</span><span class="n" id="war-btn-n">–</span>`; document.body.appendChild(b);
    const s = document.createElement("div"); s.className = "war-sheet"; s.id = "war-sheet";
    s.innerHTML = `<div class="war-hd"><button class="war-tab on" data-t="fronts">Fronts</button><button class="war-tab" data-t="battles">Battles</button><button class="war-x" aria-label="Close">×</button></div>
<div class="war-tools"><button class="war-tool" id="war-tour">▶ Tour fronts</button><button class="war-tool" id="war-follow">◎ Follow top battle</button><button class="war-tool on" id="war-lines" style="flex:.6">Lines</button></div>
<div class="war-list" id="war-list"></div><div class="war-foot" id="war-foot"></div>`;
    document.body.appendChild(s);
    b.onclick = () => { s.classList.toggle("open"); render(); };
    s.querySelector(".war-x").onclick = () => s.classList.remove("open");
    s.querySelectorAll(".war-tab").forEach((t) => t.onclick = () => { W.tab = t.dataset.t; s.querySelectorAll(".war-tab").forEach((x) => x.classList.toggle("on", x === t)); render(); });
    document.getElementById("war-tour").onclick = () => { W.tour = !W.tour; if (W.tour) { W.follow = false; W.tourIdx = 0; tourStep(); } tools(); };
    document.getElementById("war-follow").onclick = () => { W.follow = !W.follow; if (W.follow) { W.tour = false; W.lastFollowId = null; followStep(true); } tools(); };
    document.getElementById("war-lines").onclick = (e) => { const m = M(), on = m.hasLayer(LG); if (on) { m.removeLayer(LG); m.removeLayer(BG); } else { LG.addTo(m); BG.addTo(m); } e.target.classList.toggle("on", !on); };
    s.addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (!g) return; const [k, i] = g.dataset.go.split(":"); go(k, i); });
    const m = M(); if (m) { m.on("dragstart", () => { W.lastUser = now(); if (W.tour || W.follow) { W.tour = W.follow = false; tools(); } }); }
  }
  function tools() { document.getElementById("war-tour").classList.toggle("on", W.tour); document.getElementById("war-follow").classList.toggle("on", W.follow); }

  /* ---------------- map drawing ---------------- */
  let LG = null, BG = null;
  function pane() { const m = M(); if (!m.getPane("warPane")) { m.createPane("warPane"); m.getPane("warPane").style.zIndex = 655; m.getPane("warPane").style.pointerEvents = "none"; } }
  function drawFronts() {
    const m = M(); LG.clearLayers();
    for (const f of W.fronts) {
      const dorm = f.status !== "active", dash = dorm ? "10 8" : null, c = LLf(...f.center);
      for (const cp of f.camps) L.polyline([c, LLf(...cp.uv)], { pane: "warPane", color: color(cp.faction), weight: 2.5, opacity: dorm ? .45 : .8, dashArray: "6 6", interactive: false }).addTo(LG);
      if (f.axis) {
        // stretch the ~290 m DF line to at least 900 m so it reads at Zone zoom (true geometry is in ral_fronts.json)
        let [a, b] = f.axis, L0 = dpx(a, b), need = 900 * PPM;
        if (L0 < need) { const ux = (b[0] - a[0]) / (L0 || 1), uy = (b[1] - a[1]) / (L0 || 1); a = [f.center[0] - ux * need / 2, f.center[1] - uy * need / 2]; b = [f.center[0] + ux * need / 2, f.center[1] + uy * need / 2]; }
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        L.polyline([LLf(...a), LLf(...b)], { pane: "warPane", color: "#000", weight: 11, opacity: .8, interactive: false }).addTo(LG);
        L.polyline([LLf(...a), LLf(...mid)], { pane: "warPane", color: color(f.A), weight: 7, dashArray: dash, interactive: false }).addTo(LG);
        L.polyline([LLf(...mid), LLf(...b)], { pane: "warPane", color: color(f.B), weight: 7, dashArray: dash, interactive: false }).addTo(LG);
      }
      const st = STATE[f.live ? f.live.state : (dorm ? "dormant" : "quiet")];
      const mk = L.marker(c, { pane: "warPane", icon: L.divIcon({ className: "war-badge", iconSize: [30, 30], iconAnchor: [15, 40],
        html: `<div style="--c:${st[1]}">${f.n}</div>` }), keyboard: false }).addTo(LG);
      mk.getElement && mk.on("add", () => { const el = mk.getElement(); if (el) el.style.pointerEvents = "auto"; });
      mk.bindPopup(() => frontPopup(f), { maxWidth: 280 });
      f._mk = mk;
    }
  }
  function frontPopup(f) {
    const lv = f.live || {}, st = STATE[lv.state || (f.status !== "active" ? "dormant" : "quiet")];
    return `<b>${esc(f.name)} front</b> <span class="war-pill" style="--c:${st[1]}">${st[0]}</span><br>` +
      `<span style="color:${color(f.A)}">${esc(f.A)}</span> ${lv.a != null ? lv.a : "?"} vs <span style="color:${color(f.B)}">${esc(f.B)}</span> ${lv.b != null ? lv.b : "?"} people within ${FRONT_R_M} m` +
      (f.extra && f.extra.length ? `<br>also: ${esc(f.extra.join(", "))}` : "") +
      `<br>${lv.deaths ? lv.deaths + " dead nearby in 30 min" : "no deaths reported nearby in 30 min"}` +
      (f.status === "dormant" ? `<br><i>Dormant in RAL: Duty–Freedom ${f.relation}; wakes at −800.</i>` : "") +
      (f.status === "sandbox" ? `<br><i>RAL front with no linked camp.</i>` : "") +
      `<br><small>Camps: ${esc(f.camps.map((c) => c.name).join(", ") || "none linked")}</small>` +
      `<br><small>State is derived from live squads + fights; RAL's own front phase is not in any log.</small>`;
  }
  function drawBattles() {
    BG.clearLayers();
    W.battles.slice(0, 15).forEach((b, i) => {
      const r = Math.max(34, Math.min(80, 26 + Math.sqrt(b.size) * 7)), fresh = now() - b.last < 120;
      const mk = L.marker(LLf(b.u, b.v), { pane: "warPane", icon: L.divIcon({ className: "war-boom", iconSize: [r, r], iconAnchor: [r / 2, r / 2],
        html: `<div class="${fresh ? "p" : ""}" style="width:${r}px;height:${r}px;opacity:${fresh ? 1 : .55}"></div><span>${i + 1}</span>` }), keyboard: false }).addTo(BG);
      mk.bindPopup(() => battlePopup(b, i), { maxWidth: 280 });
      b._mk = mk;
    });
  }
  function battlePopup(b, i) {
    return `<b>#${i + 1} ${esc(b.title)}</b><br>${b.sides.map((s) => `<span style="color:${color(s.f)}">${esc(s.f)}</span>${s.lost ? " −" + s.lost : ""}${s.n ? " (" + s.n + " there)" : ""}`).join(" vs ")}` +
      `<br>${b.lost} lost · last ${ago(now() - b.last)} ago · ${b.src.join(", ")}` + (b.approx ? "<br><i>Region-level position (DLFR chronicle)</i>" : "");
  }

  /* ---------------- live model ---------------- */
  function bbRows() {
    const d = W.sq; if (!d || !Array.isArray(d.squads)) return [];
    const ci = (k) => d.cols.indexOf(k), I = { id: ci("id"), u: ci("u"), v: ci("v"), fac: ci("fac"), n: ci("n"), reg: ci("region"), act: ci("act") };
    return d.squads.map((r) => {
      const fa = (d.facs || [])[r[I.fac]] || {}, ac = (d.acts || [])[r[I.act]] || null;
      return { id: String(r[I.id]), u: r[I.u], v: r[I.v], n: r[I.n] || 0, fac: fa.m ? "Mutants" : name(fa.f), mut: !!fa.m,
        region: (d.regions || {})[String(r[I.reg])] || "", act: ac ? ac.a : "" };
    });
  }
  function ingestTick() {
    const rows = bbRows(), t = W.sq && (W.sq.wall_epoch || W.sq.now) || now(), cur = new Map();
    for (const r of rows) {
      cur.set(r.id, r);
      const p = W.prev.get(r.id);
      if (p && r.n < p.n && !r.mut) W.losses.push({ t, u: r.u, v: r.v, f: r.fac, lost: p.n - r.n, region: r.region });
    }
    W.prev = cur; W.rows = rows;
    W.losses = W.losses.filter((x) => t - x.t < BATTLE_KEEP_S);
  }
  function signals() {
    const T = now(), out = [];
    // 1) member drops between Black Box ticks (people only)
    for (const x of W.losses) out.push({ t: x.t, u: x.u, v: x.v, sides: [{ f: x.f, lost: x.lost }], lost: x.lost, src: "Black Box losses", region: x.region });
    // 2) squads the Black Box reader marks "fighting" (a death within 100 m / 60 s)
    for (const r of W.rows || []) if (r.act === "fighting" && !r.mut) out.push({ t: T, u: r.u, v: r.v, sides: [{ f: r.fac, n: r.n }], lost: 0, src: "Black Box fighting", region: r.region });
    // 3) Zone Wanderers live fights (live.json, LAN)
    for (const f of (W.live && W.live.fights) || []) if (f.u != null && T - (f.last || 0) < BATTLE_KEEP_S + 60)
      out.push({ t: f.last, u: f.u, v: f.v, sides: (f.sides || []).map((s) => ({ f: name(s.faction), lost: s.lost || 0, n: s.fielded || 0 })), lost: f.lost || 0, src: "Zone Wanderers", near: f.near, active: f.active });
    // 4) data.json conflicts (DLFR chronicle = region-level, Zone Messages, Zone Wanderers)
    const D = (typeof S !== "undefined" && S.data) ? S.data : W.data;
    for (const c of (D && D.conflicts) || []) {
      if (c.u == null || T - c.t > BATTLE_KEEP_S * 2) continue;
      out.push({ t: c.t, u: c.u, v: c.v, sides: (c.factions || []).map((f) => ({ f: name(f), lost: 0 })), lost: c.dead || 0, src: c.source || c.kind, approx: c.kind === "chronicle", region: c.location });
    }
    return out;
  }
  function buildBattles() {
    const sig = signals().sort((a, b) => b.lost - a.lost), R = BATTLE_R_M * PPM, cl = [];
    for (const s of sig) {
      // region-level chronicle entries only group with each other (same region name), never with placed fights
      let c = cl.find((c) => s.approx ? (c.approx && c.region === s.region) : (!c.approx && dpx([c.u, c.v], [s.u, s.v]) <= R));
      if (!c) { c = { u: s.u, v: s.v, n: 0, lost: 0, fs: new Map(), src: new Set(), last: 0, first: 1e18, approx: !!s.approx, region: s.region, near: s.near, live: false }; cl.push(c); }
      c.n++; c.lost += s.lost; c.last = Math.max(c.last, s.t); c.first = Math.min(c.first, s.t); c.src.add(s.src);
      if (!s.approx) { c.u = (c.u * (c.n - 1) + s.u) / c.n; c.v = (c.v * (c.n - 1) + s.v) / c.n; }
      if (s.near && !c.near) c.near = s.near; if (s.active) c.live = true; if (!c.region && s.region) c.region = s.region;
      for (const x of s.sides) { const e = c.fs.get(x.f) || { f: x.f, lost: 0, n: 0 }; e.lost += x.lost || 0; e.n = Math.max(e.n, x.n || 0); c.fs.set(x.f, e); }
    }
    const T = now();
    W.battles = cl.map((c) => {
      const sides = [...c.fs.values()].sort((a, b) => b.lost - a.lost || b.n - a.n), men = sides.reduce((a, s) => a + s.n, 0);
      const size = c.lost * 2 + men * 0.3 + (c.live ? 6 : 0) + (sides.length >= 2 ? 4 : 0);
      const score = size * Math.pow(0.5, Math.max(0, T - c.last) / HALF_LIFE_S) * (c.approx ? 0.35 : 1);   // unplaced reports rank lower
      const fr = nearestFront(c.u, c.v);
      const where = c.approx ? ((c.region || "") + (fr && fr.d < 2000 * PPM ? " ~" + fr.f.name : "") + " (rough)") : ((c.near && (c.near.name || c.near)) || (fr && fr.d < 1200 * PPM ? fr.f.name + " front" : "") || c.region || "");
      return { u: c.u, v: c.v, sides, lost: c.lost, size, score, last: c.last, src: [...c.src], approx: c.approx,
        title: (sides.length >= 2 ? sides.slice(0, 2).map((s) => s.f).join(" vs ") : (sides[0] ? sides[0].f + " fighting" : "Fight")) + (where ? " · " + where : ""),
        id: Math.round(c.u / 20) + ":" + Math.round(c.v / 20) };
    }).filter((b) => b.sides.length >= 2 || b.lost >= 2 || b.src.includes("Zone Wanderers") || b.src.includes("Black Box fighting"))
      .sort((a, b) => b.score - a.score).slice(0, 25);
  }
  function nearestFront(u, v) { let best = null; for (const f of W.fronts) { const d = dpx(f.center, [u, v]); if (!best || d < best.d) best = { f, d }; } return best; }
  function frontState() {
    const R = FRONT_R_M * PPM, T = now(), D = (typeof S !== "undefined" && S.data) ? S.data : W.data;
    for (const f of W.fronts) {
      let a = 0, b = 0;
      for (const r of W.rows || []) if (!r.mut && dpx(f.center, [r.u, r.v]) <= R) { if (r.fac === f.A) a += r.n; else if (r.fac === f.B) b += r.n; }
      let deaths = 0;
      for (const c of (D && D.conflicts) || []) if (c.u != null && T - c.t < 1800 && c.kind !== "chronicle" && dpx(f.center, [c.u, c.v]) <= R) deaths += c.dead || 0;
      for (const x of W.losses) if (T - x.t < 1800 && dpx(f.center, [x.u, x.v]) <= R) deaths += x.lost;
      // a fight belongs to its nearest front only (Cordon / Lesser Zone / Wild Island sit < 1 km apart)
      const bt = W.battles.find((x) => !x.approx && T - x.last < 300 && dpx(f.center, [x.u, x.v]) <= R && nearestFront(x.u, x.v).f === f);
      const state = bt ? "battle" : deaths >= 3 ? "hot" : (Math.min(a, b) >= 30) ? "massing" : (f.status !== "active" ? "dormant" : "quiet");
      f.live = { a: W.rows ? a : null, b: W.rows ? b : null, deaths, state, battle: bt || null };
    }
  }

  /* ---------------- list ---------------- */
  function render() {
    const list = document.getElementById("war-list"); if (!list) return;
    const T = now(); let h = "";
    if (W.tab === "fronts") {
      const order = { battle: 0, hot: 1, massing: 2, quiet: 3, dormant: 4 };
      [...W.fronts].sort((x, y) => order[x.live ? x.live.state : "quiet"] - order[y.live ? y.live.state : "quiet"] || x.n - y.n).forEach((f) => {
        const lv = f.live || {}, st = STATE[lv.state || "quiet"], tot = (lv.a || 0) + (lv.b || 0);
        const pa = tot ? Math.round(100 * lv.a / tot) : 50;
        h += `<div class="war-row"><div class="war-num" style="--c:${st[1]}">${f.n}</div><div class="war-main"><div class="war-t">${esc(f.name)}</div>` +
          `<div class="war-s"><span class="war-pill" style="--c:${st[1]}">${st[0]}</span><span style="color:${color(f.A)}">${esc(f.A)} ${lv.a ?? "?"}</span> vs <span style="color:${color(f.B)}">${esc(f.B)} ${lv.b ?? "?"}</span>${lv.deaths ? " · " + lv.deaths + " dead/30m" : ""}${(lv.a || lv.b) && Math.max(lv.a, lv.b) >= 3 * Math.max(1, Math.min(lv.a, lv.b)) ? " · held by " + esc(lv.a > lv.b ? f.A : f.B) : ""}${f.status === "dormant" ? " · RAL dormant" : f.status === "sandbox" ? " · no camps linked" : ""}</div>` +
          `<div class="war-bar"><i style="width:${pa}%;background:${color(f.A)}"></i><i style="width:${100 - pa}%;background:${color(f.B)}"></i></div></div>` +
          `<button class="war-go" data-go="f:${f.n}">Go</button></div>`;
      });
    } else {
      if (!W.battles.length) h = `<div class="war-row"><div class="war-main"><div class="war-t">No notable fights right now</div><div class="war-s">Fights show here from the Black Box, Zone Wanderers and the chronicle.</div></div></div>`;
      W.battles.slice(0, 15).forEach((b, i) => {
        const fresh = T - b.last < 120;
        h += `<div class="war-row"><div class="war-num" style="--c:${fresh ? "#ff3b30" : "#8e8e93"}">${i + 1}</div><div class="war-main"><div class="war-t">${esc(b.title)}</div>` +
          `<div class="war-s">${b.sides.slice(0, 3).map((s) => `<span style="color:${color(s.f)}">${esc(s.f)}${s.lost ? " −" + s.lost : ""}</span>`).join(" · ")} · ${b.lost} lost · ${ago(T - b.last)} ago${b.approx ? " · region only" : ""}</div></div>` +
          `<button class="war-go" data-go="b:${i}">Go</button></div>`;
      });
    }
    list.innerHTML = h;
    const st = W.status, ok = (k) => st[k] ? (st[k].ok ? "✓" : "✗") : "…";
    document.getElementById("war-foot").innerHTML = `Black Box ${ok("sq")} · Zone Wanderers live ${ok("live")} · data.json ${ok("data")}. ` +
      `Front lines are Real A-Life's 11 fronts; their state here is worked out from live squads and fights (RAL keeps its own front phase inside the save).`;
    const n = W.battles.filter((b) => T - b.last < 300).length, bn = document.getElementById("war-btn-n"); if (bn) bn.textContent = n ? n + " ⚔" : "0";
  }
  function flyTo(u, v, mk) {
    const m = M(), z = Math.max(m.getZoom(), ((typeof S !== "undefined" && S.fitZoom) || m.getMinZoom()) + 2.5);
    m.flyTo(LLf(u, v), Math.min(z, m.getMaxZoom()), { duration: 0.8 });
    if (mk) m.once("moveend", () => mk.openPopup());
    if (window.innerWidth < 900) { const s = document.getElementById("war-sheet"); if (s && !W.tour && !W.follow) s.classList.remove("open"); }
  }
  function go(k, i) {
    if (k === "f") { const f = W.fronts.find((x) => x.n === +i); if (f) flyTo(f.center[0], f.center[1], f._mk); }
    else { const b = W.battles[+i]; if (b) flyTo(b.u, b.v, b._mk); }
  }
  function tourStep() {
    if (!W.tour) return;
    const list = W.fronts.filter((f) => f.status === "active").sort((a, b) => ({ battle: 0, hot: 1, massing: 2, quiet: 3 }[a.live ? a.live.state : "quiet"] - ({ battle: 0, hot: 1, massing: 2, quiet: 3 }[b.live ? b.live.state : "quiet"])));
    const f = list[W.tourIdx % list.length]; W.tourIdx++;
    if (f) flyTo(f.center[0], f.center[1], f._mk);
    setTimeout(tourStep, 12000);
  }
  function followStep(force) {
    if (!W.follow || !W.battles.length) return;
    const b = W.battles[0];
    if (force || b.id !== W.lastFollowId) { W.lastFollowId = b.id; flyTo(b.u, b.v, b._mk); }
  }

  /* ---------------- polling ---------------- */
  async function poll() {
    try {
      const bbp = window.BBP && BBP.d && (Date.now() - (BBP.fetchedAt || 0) < 15000) ? BBP.d : null;   // reuse the page's own Black Box fetch
      const d = bbp || await getJSON(SQ_URL);
      if (!W.sq || d.rev !== W.sq.rev) { W.sq = d; ingestTick(); }
      W.status.sq = { ok: true };
    } catch (e) { W.status.sq = { ok: false }; }
    try { W.live = await getJSON(LIVE_URL); W.status.live = { ok: true }; } catch (e) { W.status.live = { ok: false }; }
    if (typeof S === "undefined" || !S.data) { try { W.data = await getJSON((typeof DATA_URL !== "undefined" && DATA_URL) || "data.json"); W.status.data = { ok: true }; } catch (e) { W.status.data = { ok: false }; } }
    else W.status.data = { ok: true };
    buildBattles(); frontState(); drawFronts(); drawBattles(); render(); followStep(false);
    setTimeout(poll, document.hidden ? 20000 : POLL_MS);
  }
  async function init() {
    const m = M(); if (!m || typeof L === "undefined") return setTimeout(init, 500);
    css(); pane(); LG = L.layerGroup().addTo(m); BG = L.layerGroup().addTo(m); ui();
    try { W.fronts = (await getJSON(FRONTS_URL)).fronts || []; } catch (e) { console.warn("war layer: no " + FRONTS_URL, e); }
    poll();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
