/* =====================================================================================================
   Person cards for the Zone Heat map  ("every NPC is a real person" - Gray's Zone Brain build)
   square, 2026-11-28.   Written against Gray's REAL sidecar schema: gray.real_people.sidecar.v1
   (/workspace/stalker2/proposals/gray_real_people/sidecar_schema.json).  Unknown extra fields are ignored.

   Tap / click a person (or a squad with known people in it), or search, to open a card: identity, status
   (alive / death), story, path trail (drawn on the map while the card is open), kills, deaths witnessed,
   squadmates, promotions.  Every fact carries src + conf in the sidecar; low-confidence facts are shown dimmed
   with a "?" and their source/confidence is in the hover text and in the card's "Show sources" list.

   Reads the page's own globals only: map, L, ll(u,v), theaterOf(), factionKey(), lvTextColor(), BBP (Black Box
   squads).  Writes nothing to the game, the logger or the page's data.  No blue / teal / cyan anywhere.

   >>> If the schema changes, edit ONLY the "ADAPTER" block below (paths, enums, coordinate transform, feed keys). <<<
   ===================================================================================================== */
(function () {
  "use strict";
  if (typeof L === "undefined" || typeof map === "undefined") return;
  if (window.PCARD) return;

  /* ===================================================================================================
     ADAPTER  -  every schema field name, enum and transform lives here and nowhere else.
     "Sourced" leaves are objects { value|raw|en|..., src, conf, note }.  Paths are dotted.
     =================================================================================================== */
  const ADAPTER = {
    SCHEMA_ID: "gray.real_people.sidecar.v1",
    URL: "people.json",                       // sidecar, same folder as index.html (test: ?people=other.json)
    INDEX_URL: "people_index.json",           // Gray's light lookup (key, callsign, faction, last pos). Loaded first.
    INDEX_SCHEMA: "gray.real_people.sidecar.v1.index",
    INDEX_PEOPLE: "people",                   // array of light records in the index file
    INDEX_REC: { key: "key", callsign: "callsign", name: "name", faction: "faction_en", role: "role", status: "status", x: "x_m", y: "y_m", last: "last_gts", part: "part" },
    // Gray's real index (layout=parts) has index.by_uid_line and people[].part ("AA.json" under people/parts/).
    // Default builder layout is still a single people.json; parts are written with IndexLayout=parts.
    PART_URL: "people/parts/${prefix}.json",  // prefix = first 2 chars of person_key; body is a sidecar fragment {people:{...}} or a people object
    PERSON_URL: "people/${key}.json",         // optional one-person file
    SLOT_HOLDERS: "index.slot_holders",       // optional additive: {"<uid>@<line>": ["person_key", ...]} all holders of a recycled slot
    POLL_MS: 30000,                           // re-fetch period; failures are silent (no sidecar = no UI)
    // ---- file level
    PEOPLE: "people",                         // object keyed by person_key (an array is accepted too)
    BY_UID_LINE: "index.by_uid_line",         // "<uid>@<line>" -> person_key   (uid = decimal integer, line = full line id)
    LINES: "line_lineage",                    // full save-line ids this file covers
    GENERATED: "generated_et",
    NOTE: "note",                             // a note starting with "EXAMPLE" makes the card footer say EXAMPLE DATA
    STATUS: "status",                         // optional person/index field: "alive" | "dead" (used when `alive` is absent)
    // ---- person record: path -> leaf.  `v` = which key of the leaf holds the value.
    P: {
      key:       { path: "person_key" },
      name:      { path: "identity.name", v: "value" },            // null until the engine name probe exists
      callsign:  { path: "identity.callsign", v: "value" },        // shown when name is null
      faction:   { path: "identity.faction", v: "en", raw: "raw" },
      sid:       { path: "identity.sid", v: "value" },
      role:      { path: "identity.role", v: "value" },
      rank:      { path: "identity.rank", v: "value", label: "label" },   // raw 0-3; label unconfirmed -> shown only if present
      title:     { path: "identity.title", v: "value" },
      home:      { path: "identity.home_camp", v: "value", x: "x_m", y: "y_m" },
      first:     { path: "first_seen" },                           // {gts, wall_et?}
      last:      { path: "last_seen" },
      lastPos:   { path: "last_pos" },                             // {x_m, y_m, region_id}
      alive:     { path: "alive" },                                // boolean
      status:    { path: "status" },                               // "alive" | "dead" (Gray also writes this; used if `alive` is absent)
      skirm:     { path: "skirmishes_survived" },
      uidHist:   { path: "uid_history" },                          // [{uid, uid_hex, line}]
      trail:     { path: "trail" },
      mates:     { path: "squadmates" },
      witnessed: { path: "deaths_witnessed" },
      kills:     { path: "kills" },
      promos:    { path: "promotions" },
      death:     { path: "death" },
      story:     { path: "story" }
    },
    // ---- inside list items / records
    X: "x_m", Y: "y_m", GTS: "gts", WALL: "wall_et",                // world metres, game-time seconds, ET wall clock string
    TRAIL: { region: "region", place: "place" },
    MATE: { key: "person_key", uid: "uid", sid: "sid", faction: "faction_en", fate: "fate" },
    SEEN: { relation: "relation", uid: "victim_uid", key: "victim_person_key", sid: "victim_sid", faction: "victim_faction_en", online: "online", dist: "dist_m", killerHex: "killer_uid_hex", text: "text", where: "where" },
    KILL: { uid: "victim_uid", key: "victim_person_key", sid: "victim_sid", faction: "victim_faction_en" },
    POS:  { x: "x_m", y: "y_m", src: "xy_src", conf: "xy_conf", trailIdx: "trail_idx" },  // additive event positions on kills / deaths_witnessed / story
    PROMO: { from: "from", to: "to", label: "label", kind: "kind" },
    DEATH: { kind: "killer_kind", killer: "killer", killerKey: "killer_person_key", reason: "reason", online: "online", where: "where_text" },
    STORY: { kind: "kind", text: "text" },
    CONF_ORDER: ["high", "medium", "low", "none"],
    // ---- Black Box feed (squads_live.json) -> person lookup.  A squad row id is its lowest member uid (hex string, bb_squads.py `sid = min(uid)`).
    FEED_FILE: (d) => (d && d.file) || "",                         // BB file name, e.g. bb-20261125-194552-E3FF8DA1-custom.tsv
    FEED_LINE_RE: /^bb-\d{8}-\d{6}-([0-9A-Fa-f]{8})-/,              // 8-hex prefix of the save-line id inside that file name (bb-<date>-<time>-<LINE8>-...)
    FEED_UIDS: (rawRow) => (rawRow && Array.isArray(rawRow[10]) ? rawRow[10] : null),   // OPTIONAL feed extension: member uids of a squad (see bb_squads_uids.diff)
    uidOf: (x) => { if (typeof x === "number") return x; const s = String(x == null ? "" : x).trim(); return /^[0-9A-Fa-f]+$/.test(s) ? parseInt(s, 16) : NaN; },   // feed uids are hex strings (numbers = decimal)
    // ---- world metres -> map.jpg pixels (u,v).  Same transform as logger_to_json.py (CALIB mapjpg_true_v1).
    CALIB: "mapjpg_true_v1",
    MAPJPG_TO_4096: [[2.6852416669615606, 2.7215561066982584e-05, 70.50689885041429], [-1.431933762208025e-05, 2.6832150694737193, 457.8912822915556]],
    CM_PER_PX_4096: 812900.0 / 4096.0,
    // ---- names
    FACTION_EN: { Neutrals: "Loners", Neutral: "Loners", Loner: "Loners", Varta: "Ward", Army: "Military", Militaries: "Military", Sparks: "Spark", Iskra: "Spark",
      Corpus: "Corps", Korpus: "Corps", Noon: "Noontide", Mercs: "Mercenaries", Merc: "Mercenaries", Bandit: "Bandits", Ecologists: "Scientists" },
    SID_ROLE_RE: /^GeneralNPC_[A-Za-z]+_(.+)$/                    // "GeneralNPC_Bandit_Recon" -> "Recon"
  };
  /* ================================ end of ADAPTER ================================================== */

  const OPT = {
    AUTO_OPEN_SINGLE: true,      // tapping a squad with exactly one known person opens that card directly
    LIST_CAP: 8, SEARCH_CAP: 60, TRAIL_CHUNKS: 24, KILL_NEAR_GTS: 1500,
    TRAIL_COLOR: "#FFB020", TRAIL_HEAD: "#FFE08A", KILL_COLOR: "#FF4A3A", SEEN_COLOR: "#E8E3D1", DEAD_COLOR: "#FF4A3A", HOME_COLOR: "#F0B420", FIGHT_COLOR: "#C8A060"
  };

  /* ---------- helpers ---------- */
  const E = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const get = (o, path) => { let c = o; for (const k of String(path).split(".")) { if (c == null || typeof c !== "object") return undefined; c = c[k]; } return c; };
  const num = (x) => (typeof x === "number" && isFinite(x) ? x : null);
  const str = (x) => (x == null || typeof x === "object" ? "" : String(x));
  const arr = (x) => (Array.isArray(x) ? x : []);
  const llOf = (u, v) => (typeof ll === "function" ? ll(u, v) : L.latLng(-v, u));

  /* ---------- world metres -> u,v ---------- */
  const W2UV = (function () {
    const S = ADAPTER.CM_PER_PX_4096, a = ADAPTER.MAPJPG_TO_4096;
    const P = [[S * a[0][0], S * a[0][1], S * (a[0][2] + 0.5)], [S * a[1][0], S * a[1][1], S * (a[1][2] + 0.5)]];
    const det = P[0][0] * P[1][1] - P[0][1] * P[1][0];
    const ia = P[1][1] / det, ib = -P[0][1] / det, id = -P[1][0] / det, ie = P[0][0] / det;
    return [[ia, ib, -(ia * P[0][2] + ib * P[1][2])], [id, ie, -(id * P[0][2] + ie * P[1][2])]];
  })();
  function toUV(x_m, y_m) {
    const x = num(x_m), y = num(y_m); if (x == null || y == null) return null;
    const cx = x * 100, cy = y * 100;
    return { u: W2UV[0][0] * cx + W2UV[0][1] * cy + W2UV[0][2], v: W2UV[1][0] * cx + W2UV[1][1] * cy + W2UV[1][2] };
  }

  /* ---------- normalisation: Gray's sidecar -> the fixed shape the UI uses ---------- */
  function leaf(o) {                                        // sourced leaf -> {src, conf, note}
    const l = o && typeof o === "object" ? o : {};
    return { src: str(l.src), conf: ADAPTER.CONF_ORDER.indexOf(l.conf) >= 0 ? l.conf : "", note: str(l.note) };
  }
  const infoOf = (L0) => (L0.src || L0.conf ? `source: ${L0.src || "?"} · confidence: ${L0.conf || "not stated"}${L0.note ? " — " + L0.note : ""}` : "");
  function facEn(raw) {
    const s = str(raw).trim(); if (!s) return "";
    if (ADAPTER.FACTION_EN[s]) return ADAPTER.FACTION_EN[s];
    if (typeof factionKey === "function") { const k = factionKey(s); if (k && k !== "Unknown" && k !== "Mutants") return ADAPTER.FACTION_EN[k] || k; }
    return s;                                               // mutant kinds keep their raw name
  }
  function facColour(en) {
    const k = en === "Noontide" ? "Noon" : en;
    try { if (typeof lvTextColor === "function") return lvTextColor(k) || "#C4BEA8"; } catch (e) { /* ignore */ }
    return "#C4BEA8";
  }
  const roleOfSid = (sid) => { const m = ADAPTER.SID_ROLE_RE.exec(str(sid)); return m ? m[1] : str(sid); };
  const hexOf = (uid) => (num(uid) == null ? "" : Math.round(uid).toString(16).toUpperCase());
  function callsignOf(faction, sid, uid) { return `${faction || "Unknown"} ${roleOfSid(sid) || "stalker"}${uid != null ? " #" + hexOf(uid) : ""}`.replace(/\s+/g, " ").trim(); }
  function when_(o) { return { gts: num(o && o[ADAPTER.GTS]), wall: str(o && o[ADAPTER.WALL]) }; }
  function pt(o) {
    if (!o || typeof o !== "object") return null;
    const x = num(o[ADAPTER.X]), y = num(o[ADAPTER.Y]); if (x == null || y == null) return null;
    const uv = toUV(x, y); return { x, y, u: uv.u, v: uv.v };
  }
  /* Event position (kills / deaths_witnessed / story): x_m/y_m first, else trail[trail_idx], else nearest-in-time snap (<= 1500 gts). */
  function xyConfOf(raw) {
    const P = ADAPTER.POS, src = str(raw && raw[P.src]), c = str(raw && raw[P.conf]);
    if (ADAPTER.CONF_ORDER.indexOf(c) >= 0) return c;
    return src === "derived_place_name" ? "low" : "";
  }
  function eventXY(raw, trail) {                                 // known at parse time (xy or trail_idx)
    if (!raw || typeof raw !== "object") return null;
    const P = ADAPTER.POS, src = str(raw[P.src]), conf = xyConfOf(raw), idx = num(raw[P.trailIdx]);
    const xy = pt(raw);
    if (xy) return Object.assign(xy, { how: "xy", src, conf, idx });
    if (idx != null && trail && trail[idx]) { const t = trail[idx]; return { x: t.x, y: t.y, u: t.u, v: t.v, how: "trail_idx", src, conf, idx }; }
    return null;
  }
  function eventPos(p, ev) {                                     // includes the time-snap fallback
    if (ev && ev.pos && ev.pos.u != null) return ev.pos;
    const snap = p && ev ? nearestTrail(p, ev.gts) : null;
    return snap ? { x: snap.x, y: snap.y, u: snap.u, v: snap.v, how: "snap", src: (ev && ev.xySrc) || "", conf: (ev && ev.xyConf) || "", idx: null } : null;
  }
  function posIsLow(pos) { return !!(pos && (pos.conf === "low" || pos.conf === "none" || pos.src === "derived_place_name")); }
  function posHowTxt(pos) {
    if (!pos) return "";
    if (pos.how === "xy") return pos.src ? `place · ${pos.src}` : "recorded place";
    if (pos.how === "trail_idx") return "trail point #" + pos.idx;
    return "≈ nearest trail point";
  }
  function normPerson(raw, fallbackKey) {
    if (!raw || typeof raw !== "object") return null;
    const P = ADAPTER.P, g = (k) => get(raw, P[k].path);
    const key = str(g("key")) || str(fallbackKey); if (!key) return null;
    const lf = (k) => { const o = g(k); return o && typeof o === "object" ? o : null; };
    const nameL = lf("name"), csL = lf("callsign"), facL = lf("faction"), sidL = lf("sid"), roleL = lf("role"), rankL = lf("rank"), titleL = lf("title"), homeL = lf("home");
    const facRaw = str(facL && facL[P.faction.raw]), faction = facEn(facL && facL[P.faction.v]) || facEn(facRaw) || "Unknown";
    const uidHist = arr(g("uidHist")).filter((h) => h && typeof h === "object" && num(h.uid) != null).map((h) => ({ uid: h.uid, line: str(h.line) }));
    const lastUid = uidHist.length ? uidHist[uidHist.length - 1].uid : null;
    const sid = str(sidL && sidL[P.sid.v]);
    const name = str(nameL && nameL[P.name.v]).trim();
    const callsign = str(csL && csL[P.callsign.v]).trim() || callsignOf(faction, sid, lastUid);
    const death = g("death") && typeof g("death") === "object" ? g("death") : null;
    const aliveV = g("alive");
    const stRaw = str(g("status")).toLowerCase();
    const alive = typeof aliveV === "boolean" ? aliveV : /dead/.test(stRaw) ? false : /alive/.test(stRaw) ? true : (death ? false : null);
    const trail = arr(g("trail")).map((t) => { const p = pt(t); if (!p) return null; const w = when_(t); const pl = t[ADAPTER.TRAIL.place];
      return Object.assign(p, w, { region: str(t[ADAPTER.TRAIL.region]), place: pl && typeof pl === "object" ? str(pl.name) : "", dist: pl && typeof pl === "object" ? num(pl.dist_m) : null, lf: leaf(t) }); })
      .filter(Boolean).sort((a, b) => (a.gts || 0) - (b.gts || 0));
    const evFields = (m) => {
      const pos = eventXY(m, trail);
      return { pos, xySrc: str(m[ADAPTER.POS.src]), xyConf: xyConfOf(m), trailIdx: num(m[ADAPTER.POS.trailIdx]) };
    };
    const rankV = rankL ? num(rankL[P.rank.v]) : null;
    const lp = g("lastPos") && typeof g("lastPos") === "object" ? g("lastPos") : null;
    const home = homeL ? Object.assign(pt(homeL) || {}, { value: str(homeL[P.home.v]), lf: leaf(homeL) }) : null;
    const p = {
      key, name, hasName: !!name, callsign, title: name || callsign, partial: false,
      faction, factionRaw: facRaw, color: facColour(faction), facL: leaf(facL),
      nameL: leaf(nameL), csL: leaf(csL), sidL: leaf(sidL), roleL: leaf(roleL), rankL: leaf(rankL), titleL: leaf(titleL), homeL: home ? home.lf : leaf(null),
      sid, role: str(roleL && roleL[P.role.v]) || roleOfSid(sid),
      rank: rankV, rankLabel: str(rankL && rankL[P.rank.label]), rankTitle: str(titleL && titleL[P.title.v]),
      home: home && (home.value || home.u != null) ? home : null,
      skirm: num(g("skirm")),
      first: when_(g("first")), firstL: leaf(g("first")), last: when_(g("last")), lastL: leaf(g("last")),
      pos: pt(lp), posL: leaf(lp), regionId: lp ? num(lp.region_id) : null,
      alive, uidHist, lastUid, keyL: leaf(raw.key_src),
      trail,
      mates: arr(g("mates")).filter((m) => m && typeof m === "object").map((m) => ({ key: str(m[ADAPTER.MATE.key]), uid: num(m[ADAPTER.MATE.uid]), sid: str(m[ADAPTER.MATE.sid]), faction: facEn(m[ADAPTER.MATE.faction]), fate: str(m[ADAPTER.MATE.fate]), lf: leaf(m) })),
      witnessed: arr(g("witnessed")).filter((m) => m && typeof m === "object").map((m) => Object.assign(when_(m), evFields(m), { rel: str(m[ADAPTER.SEEN.relation]), uid: num(m[ADAPTER.SEEN.uid]), key: str(m[ADAPTER.SEEN.key]), sid: str(m[ADAPTER.SEEN.sid]), faction: facEn(m[ADAPTER.SEEN.faction]),
        online: m[ADAPTER.SEEN.online], dist: num(m[ADAPTER.SEEN.dist]), text: str(m[ADAPTER.SEEN.text]), where: str(m[ADAPTER.SEEN.where]), lf: leaf(m) })).sort((a, b) => (a.gts || 0) - (b.gts || 0)),
      kills: arr(g("kills")).filter((m) => m && typeof m === "object").map((m) => Object.assign(when_(m), evFields(m), { uid: num(m[ADAPTER.KILL.uid]), key: str(m[ADAPTER.KILL.key]), sid: str(m[ADAPTER.KILL.sid]), faction: facEn(m[ADAPTER.KILL.faction]), lf: leaf(m) })).sort((a, b) => (a.gts || 0) - (b.gts || 0)),
      promos: arr(g("promos")).filter((m) => m && typeof m === "object").map((m) => Object.assign(when_(m), { from: num(m[ADAPTER.PROMO.from]), to: num(m[ADAPTER.PROMO.to]), label: str(m[ADAPTER.PROMO.label]), kind: str(m[ADAPTER.PROMO.kind]), lf: leaf(m) })).sort((a, b) => (a.gts || 0) - (b.gts || 0)),
      death: death && Object.assign(when_(death), pt(death) || {}, { kind: str(death[ADAPTER.DEATH.kind]), killer: str(death[ADAPTER.DEATH.killer]), killerKey: str(death[ADAPTER.DEATH.killerKey]), reason: num(death[ADAPTER.DEATH.reason]), online: death[ADAPTER.DEATH.online], where: str(death[ADAPTER.DEATH.where]), lf: leaf(death) }),
      story: arr(g("story")).filter((m) => m && typeof m === "object" && str(m[ADAPTER.STORY.text])).map((m) => Object.assign(when_(m), evFields(m), { kind: str(m[ADAPTER.STORY.kind]), text: str(m[ADAPTER.STORY.text]), lf: leaf(m) })).sort((a, b) => (a.gts || 0) - (b.gts || 0))
    };
    return p;
  }

  /* ---------- state ---------- */
  const ST = { people: [], byKey: new Map(), byUidLine: new Map(), lines: [], meta: { example: false, generated: "" }, sig: "", idxSig: "", loaded: false, full: false, layout: "sidecar",
    openId: null, mode: null, stack: [], filter: "all", query: "", expanded: {}, trailOn: true, srcOpen: false, fetching: new Map(), timings: {}, slotHolders: new Map() };
  const PCARD = window.PCARD = { adapter: ADAPTER, opt: OPT, state: ST, hookSeen: false, toUV };

  function qs(name, fallback) { try { return new URLSearchParams(location.search).get(name) || fallback; } catch (e) { return fallback; } }
  function bust(url) { return url + (url.indexOf("?") < 0 ? "?" : "&") + "_=" + Date.now(); }
  async function fetchJson(url) {
    const t0 = performance.now();
    try {
      const r = await fetch(bust(url), { cache: "no-store" });
      if (!r.ok) return { ok: false, status: r.status, ms: performance.now() - t0 };
      const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (e) { return { ok: false, status: "bad-json", ms: performance.now() - t0, bytes: txt.length }; }
      return { ok: true, json: j, txt, ms: performance.now() - t0, bytes: txt.length };
    } catch (e) { return { ok: false, status: "err", ms: performance.now() - t0 }; }
  }
  function applyMeta(json) {
    const note = str(get(json, ADAPTER.NOTE));
    if (note || json && json.schema) ST.meta = { example: ST.meta.example || /^EXAMPLE/i.test(note), generated: str(get(json, ADAPTER.GENERATED)) || ST.meta.generated, schema: str(json && json.schema) || ST.meta.schema };
    const lines = arr(get(json, ADAPTER.LINES)).map(str); if (lines.length) ST.lines = lines;
  }
  function addHolder(slot, rec) {
    if (!slot || !rec || !rec.key) return;
    if (!ST.slotHolders.has(slot)) ST.slotHolders.set(slot, []);
    const list = ST.slotHolders.get(slot);
    const prev = list.find((h) => h.key === rec.key);
    if (prev) Object.assign(prev, rec); else list.push(rec);
  }
  function ingestSlotHolders(raw) {                            // optional index.slot_holders: all keys that ever held a uid@line
    if (!raw || typeof raw !== "object") return;
    for (const [slot, keys] of Object.entries(raw)) {
      for (const k of arr(keys)) {
        const key = str(k) || (k && typeof k === "object" ? str(k.key) : ""); if (!key) continue;
        const p = ST.byKey.get(key);
        addHolder(slot, { key, title: (p && p.title) || key, faction: p && p.faction, alive: p ? p.alive : (k && k.alive), last: p && p.last && p.last.gts });
      }
    }
  }
  function fillLinesFromUidIndex() {
    if (ST.lines.length || !ST.byUidLine.size) return;
    const set = new Set();
    for (const k of ST.byUidLine.keys()) { const line = String(k).split("@")[1]; if (line) set.add(line); }
    ST.lines = [...set];
  }
  function addUidLines(p, idx) {
    if (idx && typeof idx === "object") for (const [k, v] of Object.entries(idx)) if (typeof v === "string") ST.byUidLine.set(k, v);
    if (p) for (const h of p.uidHist || []) if (h.line) {
      const k = h.uid + "@" + h.line;
      if (!ST.byUidLine.has(k)) ST.byUidLine.set(k, p.key);
      addHolder(k, { key: p.key, title: p.title, faction: p.faction, alive: p.alive, last: p.last && p.last.gts });
    }
    fillLinesFromUidIndex();
  }
  function slotsOfKey(key) {
    const out = [];
    for (const [slot, k] of ST.byUidLine) if (k === key && out.indexOf(slot) < 0) out.push(slot);
    const p = ST.byKey.get(key);
    if (p) for (const h of p.uidHist || []) if (h.line) { const s = h.uid + "@" + h.line; if (out.indexOf(s) < 0) out.push(s); }
    return out;
  }
  function slotHoldersOf(p) {                                  // previous holders of this person's recycled uid@line slots
    if (!p) return [];
    const groups = [];
    for (const slot of slotsOfKey(p.key)) {
      const others = (ST.slotHolders.get(slot) || []).filter((h) => h.key !== p.key);
      if (others.length) groups.push({ slot, others, current: ST.byUidLine.get(slot) || null });
    }
    return groups;
  }
  PCARD.slotHoldersOf = slotHoldersOf;
  function rebuildPeople() { ST.people = [...ST.byKey.values()]; ST.loaded = ST.people.length > 0; ST.full = ST.loaded && ST.people.every((p) => !p.partial); }
  function afterChange() {
    rowCache = { rows: null };
    syncFab();
    if (ST.mode === "card" && ST.openId && !ST.byKey.get(ST.openId)) closePanel();
    else if (ST.mode) { render(); if (ST.mode === "card") { const p = ST.byKey.get(ST.openId); if (p && !p.partial) drawTrail(p); } }
  }
  function mergePeople(json, opts) {
    opts = opts || {};
    const root = get(json, ADAPTER.PEOPLE) !== undefined ? get(json, ADAPTER.PEOPLE) : (Array.isArray(json) ? json : (json && json.person_key ? { [json.person_key]: json } : json));
    const entries = Array.isArray(root) ? root.map((p, i) => [null, p]) : (root && typeof root === "object" ? Object.entries(root) : []);
    if (!opts.merge) ST.byKey = new Map();
    let n = 0;
    for (const [k, raw] of entries) {
      const p = normPerson(raw, k); if (!p) continue;
      const prev = ST.byKey.get(p.key);
      if (prev && !prev.partial && p.partial) continue;
      ST.byKey.set(p.key, p); addUidLines(p, null); n++;
    }
    const idx = get(json, ADAPTER.BY_UID_LINE) || json.by_uid_line;
    addUidLines(null, idx);
    applyMeta(json);
    rebuildPeople();
    return n;
  }
  function lightPerson(rec) {
    const R = ADAPTER.INDEX_REC, key = str(rec[R.key]); if (!key) return null;
    const name = str(rec[R.name]).trim(), callsign = str(rec[R.callsign]).trim() || "Unnamed stalker";
    const facRaw = str(rec[R.faction]), faction = facEn(facRaw) || "Unknown";
    const st = str(rec[R.status]).toLowerCase();
    const alive = st === "dead" ? false : st === "alive" ? true : null;
    const pos = pt({ x_m: rec[R.x], y_m: rec[R.y] });
    const lastG = num(rec[R.last]);
    return { key, name, hasName: !!name, callsign, title: name || callsign, partial: true,
      faction, factionRaw: facRaw, color: facColour(faction), facL: { src: "", conf: "", note: "" },
      nameL: { src: "", conf: "", note: "" }, csL: { src: "", conf: "", note: "" }, sidL: {}, roleL: {}, rankL: {}, titleL: {}, homeL: {},
      sid: "", role: str(rec[R.role]), rank: null, rankLabel: "", rankTitle: "", home: null, skirm: null,
      first: { gts: null, wall: "" }, firstL: {}, last: { gts: lastG, wall: "" }, lastL: {},
      pos, posL: {}, regionId: null, alive, uidHist: [], lastUid: null, keyL: {},
      part: str(rec[R.part]) || (key.length >= 2 ? key.slice(0, 2) + ".json" : ""),
      trail: [], mates: [], witnessed: [], kills: [], promos: [], death: null, story: [] };
  }
  function ingestIndex(idx) {
    const list = arr(get(idx, ADAPTER.INDEX_PEOPLE) !== undefined ? get(idx, ADAPTER.INDEX_PEOPLE) : idx.people);
    let n = 0;
    for (const rec of list) {
      if (!rec || typeof rec !== "object") continue;
      const p = lightPerson(rec); if (!p) continue;
      const prev = ST.byKey.get(p.key);
      if (prev && !prev.partial) { n++; continue; }
      ST.byKey.set(p.key, p); n++;
    }
    addUidLines(null, get(idx, ADAPTER.BY_UID_LINE) || idx.by_uid_line);
    ingestSlotHolders(get(idx, ADAPTER.SLOT_HOLDERS) || idx.slot_holders);
    applyMeta(idx);
    if (str(idx.layout)) ST.layout = str(idx.layout);
    rebuildPeople();
    return n;
  }
  function ingest(json) {                                      // replace-all (tests / PCARD.load)
    ST.byKey = new Map(); ST.byUidLine = new Map(); ST.slotHolders = new Map(); ST.lines = [];
    mergePeople(json || {}, { merge: true }); afterChange();
  }
  PCARD.load = function (json) { ingest(json || {}); };

  function baseDir() {
    const ix = qs("people_index", ADAPTER.INDEX_URL);
    const i = ix.lastIndexOf("/");
    return i < 0 ? "" : ix.slice(0, i + 1);
  }
  function partUrl(key) {
    const p = ST.byKey.get(String(key));
    let name = p && p.part ? String(p.part) : "";
    if (name && name.indexOf("/") < 0) name = "people/parts/" + name;
    if (!name) name = ADAPTER.PART_URL.replace("${prefix}", encodeURIComponent(String(key).slice(0, 2)));
    return baseDir() + name;
  }
  function personUrl(key) { return baseDir() + ADAPTER.PERSON_URL.replace("${key}", encodeURIComponent(key)); }
  async function ensurePerson(key) {
    key = String(key);
    const cur = ST.byKey.get(key);
    if (cur && !cur.partial) return cur;
    if (ST.fetching.has(key)) return ST.fetching.get(key);
    const work = (async () => {
      const t0 = performance.now();
      let got = null;
      if (ST.layout === "per_person" || ST.layout === "parts" || (cur && cur.partial)) {
        if (ST.layout !== "parts") { const r = await fetchJson(personUrl(key)); if (r.ok) got = r; }
        if (!got) { const r = await fetchJson(partUrl(key)); if (r.ok) got = r; }
      }
      if (!got && ST.sig === "" && ST.layout !== "parts" && ST.layout !== "per_person") {
        const r = await fetchJson(qs("people", ADAPTER.URL));
        if (r.ok) { ST.sig = r.txt; mergePeople(r.json, { merge: true }); afterChange(); }
      } else if (got) { mergePeople(got.json, { merge: true }); afterChange(); }
      const p = ST.byKey.get(key);
      ST.timings.lastEnsureMs = performance.now() - t0;
      return p && !p.partial ? p : p || null;
    })();
    ST.fetching.set(key, work);
    try { return await work; } finally { ST.fetching.delete(key); }
  }
  PCARD.ensure = ensurePerson;

  async function boot() {
    const t0 = performance.now();
    const lazy = qs("lazy", ""); if (lazy === "parts" || lazy === "per_person") ST.layout = lazy;
    const indexUrl = qs("people_index", ADAPTER.INDEX_URL);
    const peopleUrl = qs("people", ADAPTER.URL);
    const ix = await fetchJson(indexUrl);
    if (ix.ok) {
      ST.idxSig = ix.txt; ingestIndex(ix.json); afterChange();
      ST.timings.indexMs = ix.ms; ST.timings.indexBytes = ix.bytes;
      if (str(ix.json.layout)) ST.layout = str(ix.json.layout);
      if (lazy) ST.layout = lazy;
    }
    const wantSidecar = ST.layout !== "parts" && ST.layout !== "per_person";
    if (wantSidecar) {
      const r = await fetchJson(peopleUrl);
      if (r.ok && r.txt !== ST.sig) { ST.sig = r.txt; mergePeople(r.json, { merge: true }); afterChange(); ST.timings.sidecarMs = r.ms; ST.timings.sidecarBytes = r.bytes; }
    }
    ST.timings.bootMs = performance.now() - t0;
    return ST;
  }
  PCARD.boot = boot;
  async function poll() {
    try {
      if (ST.layout === "parts" || ST.layout === "per_person") {
        const ix = await fetchJson(qs("people_index", ADAPTER.INDEX_URL));
        if (ix.ok && ix.txt !== ST.idxSig) { ST.idxSig = ix.txt; ingestIndex(ix.json); afterChange(); }
      } else {
        const r = await fetchJson(qs("people", ADAPTER.URL));
        if (r.ok && r.txt !== ST.sig) { ST.sig = r.txt; mergePeople(r.json, { merge: true }); afterChange(); }
      }
    } catch (e) { /* stay with what we have */ }
    setTimeout(poll, ADAPTER.POLL_MS);
  }

  /* ---------- lookups against the live map (Black Box squads) ---------- */
  let rowCache = { rows: null };
  function feedLine() {                                      // full save-line id of the running BB file, or ""
    const d = typeof BBP !== "undefined" ? BBP.d : null; if (!d) return "";
    const m = ADAPTER.FEED_LINE_RE.exec(ADAPTER.FEED_FILE(d)); if (!m) return "";
    const pre = m[1].toUpperCase();
    return ST.lines.find((l) => l.toUpperCase().startsWith(pre)) || (ST.byUidLine.size ? [...ST.byUidLine.keys()].map((k) => k.split("@")[1]).find((l) => l && l.toUpperCase().startsWith(pre)) || "" : "");
  }
  function rowIndex() {
    if (typeof BBP === "undefined" || !BBP.rows) return null;
    if (rowCache.rows !== BBP.rows) {
      const raw = (BBP.d && BBP.d.squads) || [], byUid = new Map(), idx = new Map();
      BBP.rows.forEach((r, i) => {
        idx.set(r, i);
        const uids = ADAPTER.FEED_UIDS(raw[i]) || (r.n === 1 ? [r.id] : []);
        r.__uids = uids.map(ADAPTER.uidOf).filter((x) => isFinite(x));
        for (const u of r.__uids) byUid.set(u, r);
      });
      rowCache = { rows: BBP.rows, byUid, idx };
    }
    return rowCache;
  }
  function peopleOfRow(row) {                               // people the sidecar knows in this BB squad (via index.by_uid_line)
    const ri = rowIndex(); if (!ri || !row) return [];
    if (!ri.idx.has(row)) { const uids = (row.n === 1 ? [row.id] : []).map(ADAPTER.uidOf).filter(isFinite); row.__uids = uids; }
    const line = feedLine(); if (!line) return [];
    const out = [], seen = new Set();
    for (const u of row.__uids || []) { const k = ST.byUidLine.get(u + "@" + line), p = k && ST.byKey.get(k); if (p && p.alive !== false && !seen.has(p.key)) { seen.add(p.key); out.push(p); } }
    return out;
  }
  PCARD.peopleForRow = peopleOfRow;
  function liveRowOf(p) {                                    // the squad row this person is in right now (current line only)
    const ri = rowIndex(); const line = feedLine(); if (!ri || !line || p.alive === false) return null;
    const hist = (p.uidHist && p.uidHist.length) ? p.uidHist : slotsOfKey(p.key).map((s) => { const a = s.split("@"); return { uid: +a[0], line: a[1] }; });
    for (const h of hist) if (h.line === line) { const r = ri.byUid.get(h.uid); if (r) return r; }
    return null;
  }
  function livePos(p) {
    const row = liveRowOf(p);
    if (row && row.u != null) return { u: row.u, v: row.v, live: true, row };
    if (p.alive === false && p.death && p.death.u != null) return { u: p.death.u, v: p.death.v };
    if (p.pos) return { u: p.pos.u, v: p.pos.v };
    const t = p.trail[p.trail.length - 1]; return t ? { u: t.u, v: t.v } : null;
  }
  function regionAt(u, v) { try { const t = typeof theaterOf === "function" ? theaterOf(u, v) : null; return t ? t.name : ""; } catch (e) { return ""; } }
  PCARD.regionAt = regionAt;

  /* ---------- time formatting (ET wall clock strings from the sidecar; game-time offsets relative to the person's last record) ---------- */
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtWall(w) { const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d):\d\d ET$/.exec(w || ""); return m ? `${MON[+m[2] - 1]} ${+m[3]}, ${m[4]} ET` : (w || ""); }
  function fmtDur(s) { s = Math.abs(s); return s < 90 ? "moments" : s < 5400 ? Math.round(s / 60) + " min" : s < 172800 ? (s / 3600).toFixed(1).replace(/\.0$/, "") + " h" : Math.round(s / 86400) + " d"; }
  const refGts = (p) => (p.last.gts != null ? p.last.gts : (p.trail.length ? p.trail[p.trail.length - 1].gts : null));
  function when(o, p) {                                      // o = {gts, wall}
    const w = o && o.wall ? fmtWall(o.wall) : "", g = o && o.gts, ref = p ? refGts(p) : null;
    let rel = "";
    if (g != null && ref != null) { const d = ref - g; rel = Math.abs(d) < 90 ? "at last record" : d > 0 ? fmtDur(d) + " before last record" : fmtDur(d) + " after last record"; }
    if (!w && g == null) return "time unknown";
    return `${w || `game t=${(g / 3600).toFixed(1)} h`}${rel ? ` <span class="pc-ago">· ${rel}</span>` : ""}`;
  }
  const whenTxt = (o, p) => when(o, p).replace(/<[^>]*>/g, "");

  /* ---------- confidence styling ---------- */
  const confCls = (lf) => (lf && lf.conf ? "c-" + lf.conf : "c-unk");
  const qm = (lf) => (lf && (lf.conf === "low" || lf.conf === "none") ? '<span class="pc-q" aria-hidden="true">?</span>' : "");
  function fld(html, lf) { const t = infoOf(lf || {}); return `<span class="pcf ${confCls(lf)}"${t ? ` title="${E(t)}"` : ""}>${html}</span>${qm(lf)}`; }
  const tag = (lf) => (lf && lf.conf && lf.conf !== "high" ? ` <span class="pc-tag ${confCls(lf)}">${E(lf.conf)}</span>` : "");

  /* ---------- map drawing (trail etc.) ---------- */
  map.createPane("pcardPane"); map.getPane("pcardPane").style.zIndex = 636; map.getPane("pcardPane").style.pointerEvents = "none";
  const rend = L.svg({ pane: "pcardPane", padding: 0.5 });
  const grp = L.layerGroup().addTo(map);
  const crossIcon = (col) => L.divIcon({ className: "pc-ico pc-dead", iconSize: [22, 22], iconAnchor: [11, 11],
    html: `<svg viewBox="0 0 22 22" width="22" height="22"><circle cx="11" cy="11" r="9.5" fill="#0a0b08" fill-opacity=".85" stroke="${col}" stroke-width="1.6"/><path d="M6.5 6.5L15.5 15.5M15.5 6.5L6.5 15.5" stroke="${col}" stroke-width="2.4" stroke-linecap="round"/></svg>` });
  function clearTrail() { grp.clearLayers(); }
  function nearestTrail(p, gts) {                            // events carry no position: use the trail point closest in game time (INFERRED)
    if (gts == null || !p.trail.length) return null;
    let best = null, bd = Infinity; for (const q of p.trail) { const d = Math.abs((q.gts || 0) - gts); if (d < bd) { bd = d; best = q; } }
    return bd <= OPT.KILL_NEAR_GTS ? best : null;
  }
  function trailBounds(p) {
    const pts = []; for (const q of p.trail) pts.push(llOf(q.u, q.v));
    const lp = livePos(p); if (lp) pts.push(llOf(lp.u, lp.v));
    if (p.home && p.home.u != null) pts.push(llOf(p.home.u, p.home.v));
    for (const ev of [].concat(p.kills, p.witnessed, p.story, p.death ? [p.death] : [])) {
      const q = eventPos(p, ev); if (q) pts.push(llOf(q.u, q.v));
    }
    return pts.length ? L.latLngBounds(pts) : null;
  }
  function drawTrail(p) {
    clearTrail();
    if (!p || !ST.trailOn) return;
    const tr = p.trail, o = (cls, extra) => Object.assign({ renderer: rend, pane: "pcardPane", interactive: false, className: cls }, extra);
    if (tr.length >= 2) {
      const pts = tr.map((q) => llOf(q.u, q.v)), nseg = pts.length - 1, chunks = Math.min(OPT.TRAIL_CHUNKS, nseg);
      L.polyline(pts, o("pc-trail-case", { color: "#000", opacity: 0.55, weight: 6.5, lineCap: "round", lineJoin: "round" })).addTo(grp);
      for (let c = 0; c < chunks; c++) {
        const a = Math.floor(c * nseg / chunks), b = Math.floor((c + 1) * nseg / chunks), f = (c + 1) / chunks;
        L.polyline(pts.slice(a, b + 1), o("pc-trail", { color: f > 0.92 ? OPT.TRAIL_HEAD : OPT.TRAIL_COLOR, opacity: 0.30 + 0.70 * f, weight: 3.4, lineCap: "round", lineJoin: "round" })).addTo(grp);
      }
    }
    tr.forEach((q, i) => L.circleMarker(llOf(q.u, q.v), o(i === 0 ? "pc-start" : "pc-pt", { radius: i === 0 ? 5.5 : 2.6, color: i === 0 ? OPT.SEEN_COLOR : "#000", weight: i === 0 ? 2 : 0.8,
      fillColor: i === 0 ? "#0a0b08" : OPT.TRAIL_COLOR, fillOpacity: 1 })).addTo(grp));
    if (p.home && p.home.u != null) L.circleMarker(llOf(p.home.u, p.home.v), o("pc-home", { radius: 9, color: OPT.HOME_COLOR, weight: 2, dashArray: "3 3", fill: false })).addTo(grp);
    const mark = (ev, cls, style) => {
      const q = eventPos(p, ev); if (!q) return null;
      const low = posIsLow(q);
      const mk = L.circleMarker(llOf(q.u, q.v), o(cls + (low ? " pc-ev-low" : ""), Object.assign({ fillOpacity: style.fillOpacity * (low ? 0.45 : 1), opacity: low ? 0.55 : 1 }, style))).addTo(grp);
      mk._pcPos = q; return mk;
    };
    for (const k of p.kills) mark(k, "pc-kill", { radius: 6, color: "#000", weight: 1, fillColor: OPT.KILL_COLOR, fillOpacity: 0.95 });
    for (const k of p.witnessed) mark(k, "pc-seen", { radius: 5, color: OPT.SEEN_COLOR, weight: 1.6, fillColor: "#0a0b08", fillOpacity: 0.9 });
    const seenFight = new Set();
    for (const ev of p.story) {
      if (ev.kind !== "fight" && ev.kind !== "killed" && ev.kind !== "witnessed") continue;
      const q = eventPos(p, ev); if (!q) continue;
      const id = q.how + ":" + Math.round(q.x) + "," + Math.round(q.y);
      if (seenFight.has(id)) continue; seenFight.add(id);
      mark(ev, "pc-fight", { radius: 7, color: OPT.FIGHT_COLOR, weight: 1.8, fillColor: "#0a0b08", fillOpacity: 0.85, dashArray: posIsLow(q) ? "3 3" : null });
    }
    const end = livePos(p);
    if (p.alive === false) { if (end) L.marker(llOf(end.u, end.v), { icon: crossIcon(OPT.DEAD_COLOR), interactive: false, keyboard: false, pane: "pcardPane", zIndexOffset: 500 }).addTo(grp); }
    else if (end) L.circleMarker(llOf(end.u, end.v), o("pc-end", { radius: 8, color: OPT.TRAIL_HEAD, weight: 3, fillColor: p.color, fillOpacity: 0.9 })).addTo(grp);
  }
  function panPad() {
    const phone = window.innerWidth < 700, el = document.getElementById("pcard"), h = el && !el.hidden ? el.getBoundingClientRect().height : 0;
    return phone ? { tl: L.point(24, 70), br: L.point(24, h + 24) } : { tl: L.point(24, 70), br: L.point(430, 40) };
  }
  function fitTo(p) {
    const b = trailBounds(p); if (!b) return false;
    const pd = panPad();
    map.fitBounds(b.pad(0.1), { paddingTopLeft: pd.tl, paddingBottomRight: pd.br, maxZoom: Math.max(map.getMinZoom(), map.getMaxZoom() - 1), animate: true });
    return true;
  }
  function flashAt(u, v) {
    if (u == null || v == null) return;
    const ll0 = llOf(u, v), pd = panPad(), sz = map.getSize(), px = map.latLngToContainerPoint(ll0);
    if (px.x < pd.tl.x || px.y < pd.tl.y || px.x > sz.x - pd.br.x || px.y > sz.y - pd.br.y) map.panTo(ll0, { animate: true });
    const m = L.circleMarker(ll0, { renderer: rend, pane: "pcardPane", radius: 14, color: OPT.TRAIL_HEAD, weight: 3, fill: false, interactive: false, className: "pc-flash" }).addTo(grp);
    setTimeout(() => { try { grp.removeLayer(m); } catch (e) { /* ignore */ } }, 1800);
  }

  /* ---------- DOM: panel ---------- */
  let panel = null, fab = null;
  const ICON_PERSON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4.5 21c.6-4.6 3.6-7 7.5-7s6.9 2.4 7.5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  function injectCss() {
    if (document.getElementById("pcard-css")) return;
    const st = document.createElement("style"); st.id = "pcard-css";
    st.textContent = `
#pcard{position:fixed;z-index:950;right:calc(70px + var(--safe-r,0px));top:72px;width:380px;max-height:calc(100vh - 100px);display:flex;flex-direction:column;box-sizing:border-box;
 background:var(--panel-solid,#13150F);color:var(--text,#E8E3D1);border:1px solid var(--line-strong,#4A4F3A);border-top:2px solid var(--accent,#F0B420);border-radius:6px;
 box-shadow:0 10px 30px rgba(0,0,0,.55);font:13px/1.35 var(--display,system-ui,sans-serif);pointer-events:auto}
#pcard[hidden]{display:none}
#pcard *{box-sizing:border-box}
.pc-hd{display:flex;align-items:center;gap:4px;padding:6px 6px 6px 10px;border-bottom:1px solid var(--line,#2E3226);flex:0 0 auto}
.pc-hd .pc-ttl{flex:1;min-width:0;font:700 11px/1.2 var(--mono,monospace);letter-spacing:.12em;text-transform:uppercase;color:var(--accent,#F0B420);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pc-ib{appearance:none;width:44px;height:44px;min-width:44px;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--text,#E8E3D1);font:600 20px/1 var(--display,sans-serif);cursor:pointer;padding:0}
.pc-ib:hover,.pc-ib:focus-visible{background:rgba(240,180,32,.14);border-color:var(--line-strong,#4A4F3A);outline:none}
.pc-ib[hidden]{display:none}
.pc-body{overflow:auto;-webkit-overflow-scrolling:touch;padding:10px 12px 12px;flex:1 1 auto;min-height:0;overscroll-behavior:contain}
.pc-name{font:700 21px/1.15 var(--display,sans-serif);margin:0 0 2px;overflow-wrap:anywhere}
.pc-sub{color:var(--muted,#8C8873);font:11px/1.3 var(--mono,monospace);margin:0 0 6px}
.pc-badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px}
.pc-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line-strong,#4A4F3A);border-radius:999px;padding:3px 10px;font:600 12px/1.2 var(--mono,monospace);background:#0f110b}
.pc-dot{width:10px;height:10px;border-radius:50%;flex:0 0 10px;box-shadow:0 0 0 1px #000}
.pc-st-alive{border-color:#6f8a22;color:#C8E060}
.pc-st-dead{border-color:#9a2f26;color:#FF7A6A;background:#220d0a}
.pc-st-unk{color:var(--muted,#8C8873)}
.pc-sec{border-top:1px solid var(--line,#2E3226);margin-top:10px;padding-top:8px}
.pc-sec>summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;min-height:36px;font:700 11px/1.2 var(--mono,monospace);letter-spacing:.1em;text-transform:uppercase;color:var(--accent,#F0B420)}
.pc-sec>summary::-webkit-details-marker{display:none}
.pc-sec>summary .pc-n{color:var(--muted,#8C8873);font-weight:600}
.pc-grid{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}
.pc-grid dt{color:var(--muted,#8C8873);font:600 11px/1.5 var(--mono,monospace);text-transform:uppercase;letter-spacing:.06em}
.pc-grid dd{margin:0;overflow-wrap:anywhere}
.pc-ago,.pc-mut{color:var(--muted,#8C8873)}
.pc-none{color:var(--muted,#8C8873);font-style:italic;padding:2px 0 6px}
.c-medium{opacity:.88}
.c-low{opacity:.6;font-style:italic}
.c-none{opacity:.42;font-style:italic}
.pc-q{color:var(--accent,#F0B420);font:700 11px/1 var(--mono,monospace);margin-left:3px;opacity:.9}
.pc-tag{font:600 10px/1 var(--mono,monospace);border:1px solid var(--line-strong,#4A4F3A);border-radius:4px;padding:1px 4px;color:var(--muted,#8C8873);text-transform:uppercase}
.pc-list{display:flex;flex-direction:column;gap:4px;margin:4px 0 0;padding:0;list-style:none}
.pc-row{appearance:none;width:100%;min-height:44px;text-align:left;display:flex;flex-direction:column;gap:2px;justify-content:center;padding:6px 10px;border-radius:6px;border:1px solid var(--line,#2E3226);border-left:3px solid var(--c,#F0B420);background:#0f110b;color:var(--text,#E8E3D1);font:13px/1.3 var(--display,sans-serif);cursor:pointer;margin:0}
.pc-row:hover,.pc-row:focus-visible{background:#1b1e14;outline:none}
.pc-row b{font-weight:700}
.pc-row small{color:var(--muted,#8C8873);font:11px/1.3 var(--mono,monospace)}
div.pc-row{cursor:default}
.pc-more{appearance:none;min-height:44px;width:100%;margin-top:4px;border:1px dashed var(--line-strong,#4A4F3A);border-radius:6px;background:transparent;color:var(--accent,#F0B420);font:600 12px/1 var(--mono,monospace);cursor:pointer}
.pc-btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.pc-btn{appearance:none;min-height:44px;padding:0 14px;border-radius:8px;border:1px solid var(--line-strong,#4A4F3A);background:#0f110b;color:var(--text,#E8E3D1);font:600 12px/1 var(--mono,monospace);cursor:pointer}
.pc-btn.on{background:var(--accent,#F0B420);color:#1a1406;border-color:var(--accent,#F0B420)}
.pc-srcs{margin:8px 0 0;padding:8px 10px;border:1px solid var(--line,#2E3226);border-radius:6px;background:#0a0b08;font:11px/1.45 var(--mono,monospace);color:var(--muted,#8C8873)}
.pc-srcs b{color:var(--text,#E8E3D1);font-weight:600}
.pc-srcs div{margin-bottom:3px;overflow-wrap:anywhere}
.pc-search{width:100%;min-height:44px;padding:0 12px;border-radius:8px;border:1px solid var(--line-strong,#4A4F3A);background:#0a0b08;color:var(--text,#E8E3D1);font:16px/1 var(--display,sans-serif)}
.pc-search:focus{outline:2px solid var(--accent,#F0B420);outline-offset:1px}
.pc-filt{display:flex;gap:6px;margin:8px 0}
.pc-filt .pc-btn{flex:1;padding:0 6px}
.pc-foot{margin-top:12px;color:var(--muted,#8C8873);font:10px/1.4 var(--mono,monospace);overflow-wrap:anywhere}
.pc-foot b{color:var(--accent,#F0B420)}
.pc-live{color:#C8E060}
.pc-pop{margin-top:8px;border-top:1px solid var(--line,#2E3226);padding-top:6px}
.pc-pop-hd{font:700 11px/1.2 var(--mono,monospace);letter-spacing:.1em;text-transform:uppercase;color:var(--accent,#F0B420);margin:0 0 4px}
.pc-pop .pc-row{margin-top:4px}
.pc-ico{background:none!important;border:0!important}
.pc-wait{color:var(--muted,#8C8873);font-style:italic;padding:8px 0}
.pc-flash{animation:pcflash .9s ease-in-out 2}
@keyframes pcflash{50%{stroke-opacity:.15}}
#pcard-find svg{display:block;margin:auto}
@media (max-width:699px){
 #pcard{left:0;right:0;top:auto;bottom:0;width:auto;max-height:min(62vh,calc(100vh - 130px));border-radius:14px 14px 0 0;border-left:0;border-right:0;border-bottom:0;padding-bottom:var(--safe-b,0px)}
 body.pcard-open #fabs{opacity:0;pointer-events:none}
}`;
    document.head.appendChild(st);
  }
  function ensurePanel() {
    if (panel) return panel;
    injectCss();
    panel = document.createElement("aside"); panel.id = "pcard"; panel.hidden = true; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "Person card");
    panel.innerHTML = `<div class="pc-hd"><button type="button" class="pc-ib" id="pc-back" aria-label="Back" title="Back" hidden>←</button><div class="pc-ttl" id="pc-ttl">Person card</div>` +
      `<button type="button" class="pc-ib" id="pc-find" aria-label="Search people" title="Search people">${ICON_PERSON}</button>` +
      `<button type="button" class="pc-ib" id="pc-x" aria-label="Close" title="Close">✕</button></div><div class="pc-body" id="pc-body"></div>`;
    document.body.appendChild(panel);
    L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);
    panel.querySelector("#pc-x").addEventListener("click", closePanel);
    panel.querySelector("#pc-back").addEventListener("click", back);
    panel.querySelector("#pc-find").addEventListener("click", () => openSearch());
    panel.addEventListener("click", onPanelClick);
    panel.addEventListener("input", (e) => { if (e.target.id === "pc-q") { ST.query = e.target.value; renderResults(); } });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ST.mode) closePanel(); });
    return panel;
  }
  function syncFab() {
    const fabs = document.getElementById("fabs");
    if (!ST.loaded) { if (fab) fab.hidden = true; return; }
    if (!fab) {
      fab = document.createElement("button"); fab.type = "button"; fab.id = "pcard-find"; fab.className = "fab";
      fab.setAttribute("aria-label", "Find a person"); fab.title = "Find a person"; fab.innerHTML = ICON_PERSON;
      injectCss();
      fab.addEventListener("click", () => (ST.mode ? closePanel() : openSearch()));
      L.DomEvent.disableClickPropagation(fab);
      if (fabs) fabs.insertBefore(fab, fabs.firstChild); else { fab.style.cssText = "position:fixed;right:10px;bottom:140px;z-index:800"; document.body.appendChild(fab); }
    }
    fab.hidden = false; fab.classList.toggle("on", !!ST.mode);
  }

  /* ---------- rendering ---------- */
  const secOpen = (k, dflt) => (ST.expanded["o_" + k] === undefined ? dflt : ST.expanded["o_" + k]);
  function listOf(key, items, rowFn, emptyTxt) {
    if (!items.length) return `<div class="pc-none">${E(emptyTxt)}</div>`;
    const all = !!ST.expanded[key], shown = all ? items : items.slice(0, OPT.LIST_CAP);
    return `<ul class="pc-list">${shown.map((x, i) => `<li>${rowFn(x, i)}</li>`).join("")}</ul>` +
      (items.length > OPT.LIST_CAP ? `<button type="button" class="pc-more" data-act="more" data-k="${key}">${all ? "show fewer" : `show all ${items.length}`}</button>` : "");
  }
  function section(key, title, count, bodyHtml, dflt) {
    return `<details class="pc-sec" data-sec="${key}"${secOpen(key, dflt) ? " open" : ""}><summary><span>${E(title)}</span>${count != null ? `<span class="pc-n">${count}</span>` : ""}</summary>${bodyHtml}</details>`;
  }
  const statusChip = (p) => (p.alive === true ? `<span class="pc-chip pc-st-alive" data-st="alive">● ALIVE</span>` : p.alive === false ? `<span class="pc-chip pc-st-dead" data-st="dead">✝ DEAD</span>` : `<span class="pc-chip pc-st-unk" data-st="unknown">? STATUS UNKNOWN</span>`);
  function personFor(key, uid) {                                // resolve a reference to a person card, if we have one
    if (key && ST.byKey.has(key)) return ST.byKey.get(key);
    if (uid != null) { const c = ST.people.filter((q) => q.uidHist.some((h) => h.uid === uid)); if (c.length === 1) return c[0]; }
    return null;
  }
  function labelFor(faction, sid, uid) { return callsignOf(faction, sid, uid); }
  function eventRow(mainHtml, subHtml, pos, linkKey) {
    const loc = pos && pos.u != null, attrs = linkKey ? ` data-act="open" data-id="${E(linkKey)}"` : (loc ? ` data-act="locate" data-u="${pos.u}" data-v="${pos.v}"` : "");
    const t = attrs ? "button" : "div";
    return `<${t} class="pc-row"${t === "button" ? ' type="button"' : ""}${attrs}><span>${mainHtml}</span><small>${subHtml}</small></${t}>`;
  }
  function trailLen(p) { if (p.trail.length < 2) return null; let d = 0; for (let i = 1; i < p.trail.length; i++) d += Math.hypot(p.trail[i].x - p.trail[i - 1].x, p.trail[i].y - p.trail[i - 1].y); return d; }
  function regionsVisited(p) {
    const out = []; for (const q of p.trail) { const r = q.region || regionAt(q.u, q.v); if (r && out[out.length - 1] !== r) out.push(r); }
    return out.length > 8 ? out.slice(0, 3).concat(["…"], out.slice(-4)) : out;
  }
  function deathText(d) {
    const k = d.kind;
    if (k === "player") return "killed by the player";
    if (k === "faction") return d.killer ? `killed by ${E(facEn(d.killer))}` : "killed by another faction";
    if (k === "mutant") return d.killer ? `killed by mutants (${E(d.killer)})` : "killed by mutants";
    if (k === "storm") return "caught by a storm";
    return d.killer ? `killed by ${E(d.killer)}` : "cause not recorded";
  }
  function sourcesList(p) {
    const rows = [["Name", p.nameL], ["Callsign", p.csL], ["Faction", p.facL], ["Sid / role", p.sidL], ["Rank", p.rankL], ["Title", p.titleL], ["Home camp", p.homeL], ["First seen", p.firstL], ["Last seen", p.lastL], ["Last position", p.posL], ["Person key", p.keyL]];
    if (p.death) rows.push(["Death", p.death.lf]);
    let html = rows.filter((r) => r[1] && (r[1].src || r[1].conf)).map((r) => `<div><b>${E(r[0])}</b> — ${E(r[1].src || "?")} · ${E(r[1].conf || "no confidence stated")}${r[1].note ? " · " + E(r[1].note) : ""}</div>`).join("") || "<div>No sources recorded.</div>";
    const evs = [];
    for (const [label, list] of [["Kill", p.kills], ["Witnessed death", p.witnessed], ["Story", p.story]]) {
      for (const ev of list) {
        const q = eventPos(p, ev); if (!q || (!q.src && q.how !== "xy")) continue;
        evs.push(`<div><b>${E(label)} position</b> — ${E(q.src || posHowTxt(q))} · ${E(q.conf || (q.how === "snap" ? "inferred (time snap)" : "not stated"))}${q.how && q.how !== "xy" ? " · via " + E(posHowTxt(q)) : ""}</div>`);
      }
    }
    if (evs.length) html += `<div style="margin-top:6px"><b>Event positions</b></div>` + evs.join("");
    return html;
  }
  function renderCard(p) {
    if (p.partial) return `<h2 class="pc-name">${E(p.title)}</h2><div class="pc-badges">${statusChip(p)}</div><div class="pc-wait">Loading the full record…</div>`;
    const lp = livePos(p), reg = lp ? regionAt(lp.u, lp.v) : "", row = liveRowOf(p), act = row && row.act ? row.act : null;
    const dist = trailLen(p), regs = regionsVisited(p);
    const rankTxt = p.rank == null ? "" : (p.rankLabel ? `${E(p.rankLabel)} (${p.rank})` : `Rank ${p.rank}`);
    let h = `<h2 class="pc-name">${E(p.title)}</h2>` + (p.hasName ? `<div class="pc-sub">${E(p.callsign)}</div>` : `<div class="pc-sub">no name recorded yet — callsign shown</div>`) +
      `<div class="pc-badges"><span class="pc-chip" data-fac="${E(p.faction)}"><span class="pc-dot" style="background:${p.color}"></span>${fld(E(p.faction), p.facL)}</span>` +
      (p.role ? `<span class="pc-chip">${fld(E(p.role), p.roleL)}</span>` : "") +
      (rankTxt ? `<span class="pc-chip" data-rank="${p.rank}">${fld(rankTxt, p.rankL)}</span>` : "") + statusChip(p) + `</div>`;
    const homeHtml = p.home ? (p.home.value ? E(p.home.value) : "") + (p.home.u != null ? `${p.home.value ? " · " : ""}${E(regionAt(p.home.u, p.home.v) || "")} <span class="pc-ago">(${Math.round(p.home.x)}, ${Math.round(p.home.y)} m)</span>` : "") : "";
    h += section("id", "Identity", null, `<dl class="pc-grid">` +
      `<dt>Name</dt><dd>${p.hasName ? fld(E(p.name), p.nameL) : `<span class="pc-mut">not recorded yet</span>`}</dd>` +
      `<dt>Callsign</dt><dd>${fld(E(p.callsign), p.csL)}</dd>` +
      `<dt>Faction</dt><dd>${fld(E(p.faction), p.facL)}${p.factionRaw && p.factionRaw !== p.faction ? ` <span class="pc-mut">(${E(p.factionRaw)})</span>` : ""}</dd>` +
      `<dt>Role</dt><dd>${p.role ? fld(E(p.role), p.roleL) : "—"}${p.sid ? ` <span class="pc-mut">${E(p.sid)}</span>` : ""}</dd>` +
      `<dt>Rank</dt><dd>${p.rank == null ? "—" : fld(rankTxt + (p.rankLabel ? "" : ' <span class="pc-mut">raw 0–3, label unconfirmed</span>'), p.rankL)}</dd>` +
      (p.rankTitle ? `<dt>Title</dt><dd>${fld(E(p.rankTitle), p.titleL)}</dd>` : "") +
      `<dt>Home camp</dt><dd>${homeHtml ? fld(homeHtml, p.homeL) : '<span class="pc-mut">not recorded</span>'}</dd>` +
      (p.skirm != null ? `<dt>Skirmishes</dt><dd>${p.skirm} survived</dd>` : "") +
      (act ? `<dt>Doing now</dt><dd>${E(act.a || "")}${act.d ? ` → ${E(act.d)}` : ""}</dd>` : "") +
      `</dl><div class="pc-btns"><button type="button" class="pc-btn${ST.srcOpen ? " on" : ""}" data-act="srcs" aria-expanded="${ST.srcOpen}">Show sources &amp; confidence</button></div>` +
      (ST.srcOpen ? `<div class="pc-srcs" id="pc-srcs">${sourcesList(p)}</div>` : ""), true);
    // status
    if (p.alive === false) {
      const d = p.death || {}, dReg = d.where || (d.u != null ? regionAt(d.u, d.v) : "");
      h += section("st", "Death", null, `<dl class="pc-grid"><dt>When</dt><dd>${fld(when(d, p), d.lf)}</dd><dt>Where</dt><dd>${dReg ? fld(E(dReg) + (d.where && d.u != null && regionAt(d.u, d.v) ? ` <span class="pc-mut">· ${E(regionAt(d.u, d.v))}</span>` : ""), d.lf) : '<span class="pc-mut">unknown</span>'}</dd>` +
        `<dt>Cause</dt><dd>${fld(deathText(d), d.lf)}</dd>${d.online === true ? "<dt>Seen</dt><dd>online (witnessed live)</dd>" : d.online === false ? "<dt>Seen</dt><dd>offline death (killer usually unknown)</dd>" : ""}</dl>` +
        (d.u != null ? `<div class="pc-btns"><button type="button" class="pc-btn" data-act="locate" data-u="${d.u}" data-v="${d.v}">Show where on map</button></div>` : ""), true);
    } else {
      h += section("st", "Status", null, `<dl class="pc-grid"><dt>Alive</dt><dd>${p.alive === true ? "yes, as of the last record" : "unknown"}</dd>` +
        `<dt>${lp && lp.live ? "Now" : "Last seen"}</dt><dd>${reg ? E(reg) : "—"}${lp && lp.live ? ' <span class="pc-live">· live on the map</span>' : ""}</dd>` +
        `<dt>First seen</dt><dd>${fld(when(p.first, p), p.firstL)}</dd><dt>Last record</dt><dd>${fld(when(p.last, p), p.lastL)}</dd></dl>`, false);
    }
    // story
    const posSub = (ev) => {
      const q = eventPos(p, ev); if (!q) return { q: null, txt: "" };
      const bits = [posHowTxt(q)];
      if (q.src) bits.push(q.src);
      if (q.conf) bits.push(q.conf);
      return { q, txt: " · " + bits.join(" · ") };
    };
    h += section("story", "Story", p.story.length, listOf("story", p.story, (s) => {
      const ps = posSub(s), low = posIsLow(ps.q);
      const title = [infoOf(s.lf), ps.q && ps.q.src ? `place source: ${ps.q.src} · confidence: ${ps.q.conf || "not stated"}` : ""].filter(Boolean).join(" — ");
      return eventRow(`${E(s.text)}${qm(s.lf)}${low ? qm({ conf: "low" }) : ""}`, `${when(s, p)}${tag(s.lf)}${ps.txt}`, ps.q, null).replace('class="pc-row"', `class="pc-row ${confCls(s.lf)}${low ? " c-low" : ""}"${title ? ` title="${E(title)}"` : ""}`);
    }, "No story events yet."), true);
    // trail
    const tr = p.trail, lowN = tr.filter((q) => q.lf.conf === "low" || q.lf.conf === "none").length;
    h += section("trail", "Path trail", tr.length, tr.length
      ? `<dl class="pc-grid"><dt>Points</dt><dd>${tr.length}${lowN ? ` <span class="pc-mut">(${lowN} low confidence)</span>` : ""}</dd><dt>From</dt><dd>${when(tr[0], p)}</dd><dt>To</dt><dd>${when(tr[tr.length - 1], p)}</dd>` +
        (dist != null ? `<dt>Distance</dt><dd>≈ ${dist >= 1000 ? (dist / 1000).toFixed(1) + " km" : Math.round(dist) + " m"}</dd>` : "") +
        (regs.length ? `<dt>Regions</dt><dd>${regs.map(E).join(" → ")}</dd>` : "") + `</dl>` +
        `<div class="pc-btns"><button type="button" class="pc-btn${ST.trailOn ? " on" : ""}" data-act="trailtoggle" aria-pressed="${ST.trailOn}">${ST.trailOn ? "Trail shown" : "Trail hidden"}</button><button type="button" class="pc-btn" data-act="fit">Fit trail on map</button></div>`
      : `<div class="pc-none">No path recorded yet.</div>`, true);
    h += section("kills", "Kills", p.kills.length, listOf("kills", p.kills, (k) => {
      const ps = posSub(k);
      return eventRow(`<b>${E(labelFor(k.faction, k.sid, k.uid))}</b>${qm(k.lf)}${posIsLow(ps.q) ? qm({ conf: "low" }) : ""}`, `${when(k, p)}${tag(k.lf)}${ps.txt}`, ps.q, null);
    }, "No kills recorded (offline kills are not known)."), true);
    h += section("seen", "Deaths witnessed", p.witnessed.length, listOf("seen", p.witnessed, (k) => {
      const ps = posSub(k), who = k.uid != null || k.sid ? labelFor(k.faction, k.sid, k.uid) : "";
      const txt = k.text || `${who || "someone"} died${k.dist != null ? ` ${Math.round(k.dist)} m away` : ""}${k.where ? " · " + k.where : ""}`;
      return eventRow(`<b>${E(k.rel ? k.rel[0].toUpperCase() + k.rel.slice(1) : "Death")}</b> · ${E(txt)}${qm(k.lf)}${posIsLow(ps.q) ? qm({ conf: "low" }) : ""}`, `${when(k, p)}${tag(k.lf)}${ps.txt}${k.online === false ? " · offline, no killer" : ""}`, ps.q, null);
    }, "No deaths witnessed."), false);
    h += section("mates", "Squadmates", p.mates.length, listOf("mates", p.mates, (m) => {
      const q = personFor(m.key, m.uid), nm = q ? q.title : labelFor(m.faction, m.sid, m.uid), fate = m.fate || (q ? (q.alive === false ? "dead" : q.alive ? "alive" : "") : "");
      return q ? `<button type="button" class="pc-row ${confCls(m.lf)}" data-act="open" data-id="${E(q.key)}" style="--c:${q.color}"><span><b>${E(nm)}</b>${qm(m.lf)}</span><small>${E(q.faction)}${q.rank != null ? " · rank " + q.rank : ""}${fate ? " · " + E(fate) : ""}${tag(m.lf)}</small></button>`
        : `<div class="pc-row ${confCls(m.lf)}"${infoOf(m.lf) ? ` title="${E(infoOf(m.lf))}"` : ""}><span><b>${E(nm)}</b>${qm(m.lf)}</span><small>${E(m.faction || "")}${fate ? " · " + E(fate) : ""} · no card${tag(m.lf)}</small></div>`;
    }, "No squadmates recorded."), true);
    const prevs = slotHoldersOf(p);
    if (prevs.length) {
      const rows = [];
      for (const g of prevs) {
        const uid = String(g.slot).split("@")[0], line = String(g.slot).split("@")[1] || "";
        rows.push(`<div class="pc-mut">uid ${E(uid)} on ${E(line.slice(0, 8))}${line.length > 8 ? "…" : ""} was reused; lives did not overlap</div>`);
        for (const o of g.others) {
          const q = ST.byKey.get(o.key), nm = (q && q.title) || o.title || o.key, fate = q ? (q.alive === false ? "dead" : q.alive ? "alive" : "") : (o.alive === false ? "dead" : o.alive ? "alive" : "");
          rows.push(q
            ? `<button type="button" class="pc-row" data-act="open" data-id="${E(q.key)}" data-fit="1" style="--c:${q.color}"><span><b>${E(nm)}</b></span><small>${E(q.faction || "")}${fate ? " · " + E(fate) : ""}</small></button>`
            : `<div class="pc-row"><span><b>${E(nm)}</b></span><small>${E(o.faction || "")}${fate ? " · " + E(fate) : ""}</small></div>`);
        }
      }
      h += section("prev", "Previous holders of this slot", prevs.reduce((n, g) => n + g.others.length, 0), rows.join(""), true);
    }
    h += section("promo", "Promotions", p.promos.length, listOf("promo", p.promos, (r) =>
      `<div class="pc-row ${confCls(r.lf)}"><span><b>${r.from != null ? "rank " + r.from : "?"}</b> → <b>${r.to != null ? "rank " + r.to : "?"}</b>${r.label ? " · " + E(r.label) : ""}${qm(r.lf)}</span><small>${when(r, p)}${r.kind ? " · " + E(r.kind.replace(/_/g, " ")) : ""}${tag(r.lf)}</small></div>`, "No promotions recorded."), false);
    h += `<div class="pc-foot">${ST.meta.example ? "<b>EXAMPLE DATA</b> · " : ""}${E(ST.meta.schema || ADAPTER.SCHEMA_ID)} · person ${E(p.key)}${p.uidHist.length ? " · slots " + p.uidHist.map((x) => x.uid + "@" + x.line.slice(0, 8)).join(", ") : ""}</div>`;
    return h;
  }
  function matches(p) {
    if (ST.filter === "alive" && p.alive === false) return false;
    if (ST.filter === "dead" && p.alive !== false) return false;
    const q = ST.query.trim().toLowerCase(); if (!q) return true;
    return [p.name, p.callsign, p.faction, p.factionRaw, p.role, p.sid, p.key, p.rank != null ? "rank " + p.rank : ""].join(" ").toLowerCase().indexOf(q) >= 0;
  }
  function renderResults() {
    const box = panel && panel.querySelector("#pc-res"); if (!box) return;
    const list = ST.people.filter(matches).sort((a, b) => (a.alive === false) - (b.alive === false) || a.title.localeCompare(b.title));
    const shown = list.slice(0, OPT.SEARCH_CAP);
    box.innerHTML = shown.length ? `<ul class="pc-list">${shown.map((p) => `<li><button type="button" class="pc-row" data-act="open" data-id="${E(p.key)}" data-fit="1" style="--c:${p.color}"><span><b>${E(p.title)}</b> ${p.alive === false ? '<span style="color:#FF7A6A">✝</span>' : ""}</span><small>${E(p.faction)}${p.role ? " · " + E(p.role) : ""}${p.rank != null ? " · rank " + p.rank : ""}</small></button></li>`).join("")}</ul>` +
      (list.length > shown.length ? `<div class="pc-none">${list.length - shown.length} more — keep typing</div>` : "") : `<div class="pc-none">No one matches “${E(ST.query)}”.</div>`;
    panel.querySelector("#pc-count").textContent = list.length + " of " + ST.people.length;
  }
  function renderSearch() {
    panel.querySelector("#pc-body").innerHTML = `<input id="pc-q" class="pc-search" type="search" placeholder="Search callsign, faction, role, rank…" autocomplete="off" aria-label="Search people" value="${E(ST.query)}">` +
      `<div class="pc-filt" role="group" aria-label="Filter">${["all", "alive", "dead"].map((f) => `<button type="button" class="pc-btn${ST.filter === f ? " on" : ""}" data-act="filter" data-f="${f}">${f[0].toUpperCase() + f.slice(1)}</button>`).join("")}</div>` +
      `<div class="pc-mut" id="pc-count" style="font:11px var(--mono,monospace);margin-bottom:4px"></div><div id="pc-res"></div>` +
      `<div class="pc-foot">${ST.meta.example ? "<b>EXAMPLE DATA</b> · " : ""}${E(ST.meta.schema || ADAPTER.SCHEMA_ID)}</div>`;
    renderResults();
  }
  function render() {
    if (!panel) return;
    const body = panel.querySelector("#pc-body"), sc = body.scrollTop;
    panel.querySelector("#pc-back").hidden = !(ST.mode === "card" && ST.stack.length);
    panel.querySelector("#pc-find").hidden = ST.mode === "search";
    if (ST.mode === "search") { panel.querySelector("#pc-ttl").textContent = "Find a person"; renderSearch(); return; }
    const p = ST.byKey.get(ST.openId); if (!p) { closePanel(); return; }
    panel.querySelector("#pc-ttl").textContent = "Person card";
    body.innerHTML = renderCard(p); body.scrollTop = sc;
    body.querySelectorAll("details.pc-sec").forEach((d) => d.addEventListener("toggle", () => { ST.expanded["o_" + d.dataset.sec] = d.open; }));
  }
  function showPanel() { ensurePanel(); panel.hidden = false; document.body.classList.add("pcard-open"); syncFab(); }
  function closePanel() {
    ST.mode = null; ST.openId = null; ST.stack = []; clearTrail();
    if (panel) panel.hidden = true;
    document.body.classList.remove("pcard-open"); syncFab();
  }
  function openSearch() {
    ST.mode = "search"; ST.openId = null; clearTrail(); showPanel(); render();
    if (window.innerWidth >= 700) { const q = panel.querySelector("#pc-q"); if (q) q.focus(); }   // no auto-focus on phones: it would pop the keyboard
  }
  function paintOpen(p, o) {
    try { map.closePopup(); } catch (e) { /* ignore */ }
    showPanel(); render();
    const t0 = ST.timings._openT0 || performance.now();
    ST.timings.lastPaintAt = performance.now();
    ST.timings.lastPaintMs = ST.timings.lastPaintAt - t0;
    if (p && !p.partial) {
      const d0 = performance.now();
      drawTrail(p);
      ST.timings.lastDrawMs = performance.now() - d0;
      if (o.fit) { if (!fitTo(p)) { const lp = livePos(p); if (lp) map.setView(llOf(lp.u, lp.v), Math.max(map.getZoom(), map.getMaxZoom() - 2)); } }
      ST.timings.lastReadyAt = performance.now();
      ST.timings.lastReadyMs = ST.timings.lastReadyAt - t0;
    }
    const body = panel.querySelector("#pc-body"); if (body) body.scrollTop = 0;
  }
  function openPerson(key, o) {
    o = o || {};
    const p0 = ST.byKey.get(String(key)); if (!p0) return false;
    if (ST.mode === "card" && ST.openId && ST.openId !== p0.key && !o.noStack) ST.stack.push(ST.openId); else if (ST.mode !== "card") ST.stack = [];
    ST.mode = "card"; ST.openId = p0.key; ST.trailOn = true; ST.srcOpen = false;
    ST.timings._openT0 = performance.now();
    ST.timings.lastOpenAt = ST.timings._openT0;
    ST.timings.lastPaintAt = ST.timings.lastReadyAt = ST.timings.lastReadyMs = ST.timings.lastDrawMs = null;
    paintOpen(p0, o);                                          // index record first (partial card); trail is drawn after the part lands
    if (p0.partial) {
      const want = p0.key;
      ensurePerson(want).then((p) => { if (ST.mode === "card" && ST.openId === want && p) paintOpen(p, o); });
    }
    return true;
  }
  function back() { const k = ST.stack.pop(); if (k && ST.byKey.get(k)) openPerson(k, { noStack: true, fit: true }); else openSearch(); }
  function onPanelClick(e) {
    const el = e.target.closest("[data-act]"); if (!el || !panel.contains(el)) return;
    const a = el.dataset.act, p = ST.byKey.get(ST.openId);
    if (a === "open") openPerson(el.dataset.id, { fit: true });
    else if (a === "locate") flashAt(+el.dataset.u, +el.dataset.v);
    else if (a === "more") { ST.expanded[el.dataset.k] = !ST.expanded[el.dataset.k]; render(); }
    else if (a === "filter") { ST.filter = el.dataset.f; renderSearch(); }
    else if (a === "srcs") { ST.srcOpen = !ST.srcOpen; render(); }
    else if (a === "trailtoggle") { ST.trailOn = !ST.trailOn; drawTrail(p); render(); }
    else if (a === "fit" && p) { ST.trailOn = true; drawTrail(p); fitTo(p); render(); }
  }

  /* ---------- squad popup hook: PCARD.onSquad(item, popup) is called by the one-line hook in bb_layer.js openSquad() ---------- */
  PCARD.onSquad = function (it, pop) {
    PCARD.hookSeen = true;
    try {
      if (!ST.loaded || !it || !it.row) return;
      const ppl = peopleOfRow(it.row);
      if (!ppl.length) return;
      if (OPT.AUTO_OPEN_SINGLE && ppl.length === 1) { openPerson(ppl[0].key, { fit: false }); return; }
      const html = `<div class="pc-pop" data-pc="1"><div class="pc-pop-hd">People in this squad (${ppl.length})</div>` + ppl.map((p) =>
        `<button type="button" class="pc-row" data-pid="${E(p.key)}" style="--c:${p.color}"><span><b>${E(p.title)}</b></span><small>${E(p.faction)}${p.rank != null ? " · rank " + p.rank : ""}</small></button>`).join("") + `</div>`;
      pop.setContent(String(pop.getContent() || "") + html);
      const el = pop.getElement && pop.getElement();
      if (el) el.querySelectorAll("[data-pid]").forEach((b) => b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); openPerson(b.getAttribute("data-pid"), { fit: false }); }));
    } catch (e) { if (window.console) console.warn("PCARD.onSquad", e); }
  };
  PCARD.open = (id, o) => openPerson(id, o);
  PCARD.openSearch = openSearch;
  PCARD.close = closePanel;
  PCARD.search = (q) => { ST.query = q || ""; if (ST.mode !== "search") openSearch(); else renderSearch(); };
  PCARD.feedLine = feedLine;
  PCARD.liveRowOf = (key) => { const p = ST.byKey.get(key); return p ? liveRowOf(p) : null; };
  PCARD.eventPos = (key, ev) => { const p = ST.byKey.get(key); return p ? eventPos(p, ev) : null; };
  PCARD.drawn = () => grp.getLayers().map((l) => ({ cls: (l.options && l.options.className) || "", pos: l._pcPos || null, lat: l.getLatLng ? l.getLatLng().lat : null, lng: l.getLatLng ? l.getLatLng().lng : null }));

  PCARD.ready = boot().then(() => { setTimeout(poll, ADAPTER.POLL_MS); return ST; });
})();
