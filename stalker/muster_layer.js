/* Muster camps layer for Zone Heat.
   Loads muster_camps.json and places each camp with the map's world-to-data
   transform (roadCmToData / DRAW_A invert). Each camp is a compact POI pin
   (faction colour, faction symbol, short "Bandit Muster" label) — no large
   rings. The 300 m fly-trap is described in the tap popup only.
   The 300 m total counts every person nearby (all factions), with a
   per-faction breakdown; the owner count stays visible. Mutants and
   zombified are listed separately and are not in the people total.
   Toggle: Layers → "Muster camps".
   The pane has pointer-events:none so pins don't block squad taps underneath.
   Designed for desktop and iPhone (44 px tap target; popup on tap, not hover-only). */
(function () {
  "use strict";
  const DATA_URL = "muster_camps.json";
  const LAYER_KEY = "musters";
  const MIN_SEP_PX = 36;
  const TAP = 44;

  const EN = {
    Neutrals: "Loners", Neutral: "Loners", Loner: "Loners",
    Varta: "Ward",
    Militaries: "Military", Army: "Military",
    Iskra: "Spark",
    Corpus: "Corps", Korpus: "Corps",
    Noon: "Noontide",
    Merc: "Mercenaries", Mercs: "Mercenaries", Mercenary: "Mercenaries",
    Bandit: "Bandits", SultanBandits: "Bandits",
    Ecologists: "Scientists", Ecologist: "Scientists", Scientist: "Scientists"
  };
  const SINGULAR = {
    Loners: "Loner", Bandits: "Bandit", Mercenaries: "Mercenary",
    Scientists: "Scientist", Mutants: "Mutant"
  };

  const DRAW_A_FB = [[2.6852416669615606, 2.7215561066982584e-05, 70.50689885041429],
                     [-1.431933762208025e-05, 2.6832150694737193, 457.8912822915556]];
  const CM_PX = 812900 / 4096;

  const ML = window.MusterLayer = {
    camps: [], layer: null, pane: null, ready: false, data: null
  };

  function facKey(name) {
    if (typeof factionKey === "function") {
      const k = factionKey(name);
      if (k && k !== "Mutants" && k !== "Unknown") return k;
    }
    if (!name) return "Unknown";
    if (EN[name]) return EN[name] === "Noontide" ? "Noon" : EN[name];
    return name;
  }
  function facLabel(name) {
    const k = facKey(name);
    if (k === "Noon") return "Noontide";
    return EN[name] || k || name;
  }
  function shortLabel(name) {
    const full = facLabel(name);
    return (SINGULAR[full] || full) + " Muster";
  }
  function colorOf(name) {
    const k = facKey(name);
    if (typeof FACTION_COLORS !== "undefined" && FACTION_COLORS[k]) return FACTION_COLORS[k];
    if (window.FACTION_COLORS && window.FACTION_COLORS[k]) return window.FACTION_COLORS[k];
    const ic = (typeof factionIcon === "function") ? factionIcon(k) : ((window.FACTION_ICONS || {})[k]);
    return (ic && ic.color) || "#C8A060";
  }
  function facSvg(name) {
    const k = facKey(name);
    const ic = (typeof factionIcon === "function") ? factionIcon(k) : ((window.FACTION_ICONS || {})[k] || (window.FACTION_ICONS || {}).Unknown);
    return (ic && ic.svg) || "";
  }
  function outlined(name) {
    const k = facKey(name);
    if (typeof OUTLINED_FACTIONS !== "undefined" && OUTLINED_FACTIONS.has && OUTLINED_FACTIONS.has(k)) return true;
    return k === "Bandits";
  }

  function worldMToData(x, y) {
    if (typeof roadCmToData === "function") return roadCmToData(x * 100, y * 100);
    const u4 = x * 100 / CM_PX - 0.5, v4 = y * 100 / CM_PX - 0.5;
    const a = (typeof DRAW_A !== "undefined") ? DRAW_A : DRAW_A_FB;
    const det = a[0][0] * a[1][1] - a[0][1] * a[1][0];
    const du = u4 - a[0][2], dv = v4 - a[1][2];
    return { u: (a[1][1] * du - a[0][1] * dv) / det, v: (-a[1][0] * du + a[0][0] * dv) / det };
  }
  function worldToLL(x, y) {
    const p = worldMToData(x, y);
    if (!p || !isFinite(p.u) || !isFinite(p.v) || typeof ll !== "function") return null;
    return ll(p.u, p.v);
  }

  function dataToWorldM(u, v) {
    if (typeof roadDataToCm === "function") {
      const p = roadDataToCm(u, v);
      if (p && isFinite(p.x) && isFinite(p.y)) return { x: p.x / 100, y: p.y / 100 };
    }
    const a = (typeof DRAW_A !== "undefined") ? DRAW_A : DRAW_A_FB;
    const u4 = a[0][0] * u + a[0][1] * v + a[0][2];
    const v4 = a[1][0] * u + a[1][1] * v + a[1][2];
    return { x: (u4 + 0.5) * CM_PX / 100, y: (v4 + 0.5) * CM_PX / 100 };
  }

  function injectCss() {
    if (document.getElementById("muster-layer-css")) return;
    const st = document.createElement("style");
    st.id = "muster-layer-css";
    st.textContent = [
      ".leaflet-muster-pane{pointer-events:none;}",
      ".leaflet-marker-icon.muster-icon{background:none!important;border:0!important;overflow:visible!important;pointer-events:none;}",
      ".muster-poi{position:relative;width:160px;height:" + TAP + "px;pointer-events:none;filter:drop-shadow(0 0 5px var(--glow,rgba(240,180,32,.85))) drop-shadow(0 1px 2px #000);}",
      ".muster-hit{position:absolute;left:0;top:0;width:" + TAP + "px;height:" + TAP + "px;pointer-events:auto;cursor:pointer;}",
      ".muster-pin{position:absolute;left:8px;top:2px;width:28px;height:36px;pointer-events:none;}",
      ".muster-head{position:absolute;left:0;top:0;width:28px;height:28px;border-radius:50%;",
      "  background:var(--c,#c8a060);color:#0a0b08;display:flex;align-items:center;justify-content:center;",
      "  box-shadow:0 0 0 2px #0a0b08,0 0 0 3.5px #F0E6C0,0 0 10px var(--glow,rgba(240,180,32,.8));}",
      ".muster-head.outlined{box-shadow:0 0 0 2px #0a0b08,0 0 0 3.5px #F0D8B0,0 0 10px rgba(240,216,176,.9);}",
      ".muster-head svg{width:18px;height:18px;display:block;}",
      ".muster-point{position:absolute;left:8px;top:24px;width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:12px solid var(--c,#c8a060);filter:drop-shadow(0 0 0 1.5px #0a0b08);}",
      ".muster-point::after{content:\"\";position:absolute;left:-7px;top:-13px;width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-top:13px solid #0a0b08;z-index:-1;}",
      ".muster-lab{position:absolute;left:40px;top:6px;pointer-events:auto;cursor:pointer;max-width:118px;",
      "  font:700 11px/1.15 var(--display,sans-serif);letter-spacing:.05em;text-transform:uppercase;",
      "  color:#F6F1E3;background:rgba(8,9,7,.92);border:1px solid var(--c,#c8a060);border-radius:4px;",
      "  padding:3px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
      "  box-shadow:0 0 0 1px #0a0b08,0 1px 4px rgba(0,0,0,.55);text-shadow:0 1px 1px #000;}",
      ".muster-pop .hd{font:700 13px/1.25 var(--display,sans-serif);letter-spacing:.04em;text-transform:uppercase;color:var(--c,var(--accent,#F0B420));margin:0 0 4px;}",
      ".muster-pop .sub{font:12px/1.45 var(--mono,monospace);color:var(--text,#E8E3D1);margin:0 0 2px;}",
      ".muster-badge{position:absolute;left:28px;top:2px;min-width:16px;height:15px;padding:0 4px;",
      "  font:700 10px/15px var(--mono,monospace);color:#F6F1E3;background:rgba(8,9,7,.92);",
      "  border:1px solid var(--c,var(--accent,#F0B420));border-radius:8px;text-align:center;pointer-events:none;",
      "  box-shadow:0 0 0 1px #0a0b08;}",
      ".muster-pop .facs{font:11px/1.45 var(--mono,monospace);color:var(--text,#E8E3D1);margin:2px 0 4px;}",
      ".muster-pop .meta{font:11px/1.4 var(--mono,monospace);color:var(--muted,#8C8873);margin:0;}"
    ].join("");
    document.head.appendChild(st);
  }

  function isZombie(r) {
    const k = ((r && r.kind) || "").toLowerCase();
    return !!(r && r.mut && /zomb/.test(k));
  }

  function recountLive() {
    const rows = (window.BBP && Array.isArray(BBP.rows) && BBP.rows.length) ? BBP.rows : null;
    ML.live = !!(rows && (typeof BBP.isLive !== "function" || BBP.isLive() || BBP.active));
    if (!rows) {
      for (const c of ML.camps) c._live = null;
      return;
    }
    const units = [];
    for (const r of rows) {
      if (!r) continue;
      const w = dataToWorldM(r.u, r.v);
      if (!w || !isFinite(w.x) || !isFinite(w.y)) continue;
      const n = (typeof r.n === "number" && r.n > 0) ? r.n : 1;
      units.push({ f: facLabel(r.f), x: w.x, y: w.y, n: n, mut: !!r.mut, zomb: isZombie(r) });
    }
    function pack(cx, cy, R, fac) {
      const pn = {}, sq = {};
      let people = 0, zomb = 0, muts = 0, zSq = 0, mSq = 0;
      for (const p of units) {
        if ((p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy) > R * R) continue;
        if (p.zomb) { zomb += p.n; zSq += 1; }
        else if (p.mut) { muts += p.n; mSq += 1; }
        else {
          pn[p.f] = (pn[p.f] || 0) + p.n;
          sq[p.f] = (sq[p.f] || 0) + 1;
          people += p.n;
        }
      }
      const others = {};
      for (const k of Object.keys(pn)) if (k !== fac) others[k] = pn[k];
      return {
        owner_people: pn[fac] || 0, owner_squads: sq[fac] || 0,
        all_people: people, others: others, by_faction: pn, squads: sq,
        zombified: zomb, zombified_squads: zSq, mutants: muts, mutant_squads: mSq
      };
    }
    for (const c of ML.camps) {
      const fac = facLabel(c.faction);
      const rad = c.flytrap_m || (ML.data && ML.data.flytrap_m) || 300;
      c._live = { r50: pack(c.x, c.y, 50, fac), r300: pack(c.x, c.y, rad, fac) };
    }
  }

  function countsOf(c) {
    const src = c && c._live;
    if (!src) {
      return { p50: 0, s50: 0, p300: 0, s300: 0, all300: 0, others: {}, by: {},
        zomb: 0, muts: 0, live: false, have: false };
    }
    const a = src.r50 || {}, b = src.r300 || {};
    return {
      p50: a.owner_people || 0, s50: a.owner_squads || 0,
      p300: b.owner_people || 0, s300: b.owner_squads || 0,
      all300: b.all_people || 0, others: b.others || {}, by: b.by_faction || {},
      zomb: b.zombified || 0, muts: b.mutants || 0,
      live: !!ML.live, have: true
    };
  }

  function facsLine(by, owner) {
    const ent = Object.entries(by || {}).sort((a, b) => {
      if (a[0] === owner) return -1;
      if (b[0] === owner) return 1;
      return b[1] - a[1];
    });
    if (!ent.length) return "none";
    return ent.map(([k, n]) => facLabel(k) + " " + n + (k === owner ? " (owner)" : "")).join(" · ");
  }

  function stampText() {
    if (ML.live) return "Live Black Box counts";
    if (window.BBP && BBP.d && BBP.d.wall_time) return "Last Black Box · " + BBP.d.wall_time;
    return "Counts unavailable until the live feed is on";
  }

  function popHtml(c) {
    const col = colorOf(c.faction);
    const fac = facLabel(c.faction);
    const rad = c.flytrap_m || (ML.data && ML.data.flytrap_m) || 300;
    const detail = c.detail ? ` <span style="opacity:.75">(${esc(c.detail)})</span>` : "";
    const n = countsOf(c);
    let body;
    if (!n.have) {
      body = `<p class="meta">${esc(stampText())}</p>`;
    } else {
      body =
        `<p class="sub">People within ${rad} m: ${n.all300}</p>` +
        `<p class="facs">${esc(facsLine(n.by, fac))}</p>` +
        `<p class="meta">Owner (${esc(fac)}): ${n.p300} within ${rad} m (${n.s300} sq) · ${n.p50} within 50 m (${n.s50} sq)</p>` +
        (n.zomb ? `<p class="meta">Zombified within ${rad} m: ${n.zomb} (not in the people total)</p>` : "") +
        (n.muts ? `<p class="meta">Mutants within ${rad} m: ${n.muts} (not in the people total)</p>` : "") +
        `<p class="meta">${esc(stampText())}</p>`;
    }
    return `<div class="muster-pop" style="--c:${col}">` +
      `<div class="hd">${esc(c.name || "Muster camp")}</div>` +
      `<p class="sub">${esc(fac)} · ${esc(c.region || "")}${detail}</p>` +
      body +
      `<p class="meta">${rad} m fly-trap · squads may enter, not leave, until an attack frees them</p>` +
      `</div>`;
  }
  function tipText(c) {
    const n = countsOf(c);
    const base = shortLabel(c.faction) + " · " + (c.name || "Muster camp");
    if (!n.have) return base;
    return base + " · " + n.all300 + " people within 300 m (" + facLabel(c.faction) + " " + n.p300 + ")";
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  function markerIcon(c) {
    const col = colorOf(c.faction);
    const svg = facSvg(c.faction);
    const out = outlined(c.faction) ? " outlined" : "";
    const lab = shortLabel(c.faction);
    const n = countsOf(c);
    const badge = (n.have && n.all300 > 0) ? `<span class="muster-badge">${n.all300}</span>` : "";
    const html = `<div class="muster-poi" style="--c:${col};--glow:${col}cc">` +
      `<div class="muster-hit" aria-hidden="true"></div>` +
      `<i class="muster-point"></i>` +
      `<div class="muster-head${out}">${svg}</div>` +
      badge +
      `<span class="muster-lab">${esc(lab)}</span>` +
      `</div>`;
    return L.divIcon({
      className: "muster-icon",
      html,
      iconSize: [160, TAP],
      iconAnchor: [22, 40],
      popupAnchor: [0, -36]
    });
  }

  function popupOpts() {
    const w = Math.min(280, (typeof window !== "undefined" ? window.innerWidth : 320) - 40);
    const phone = (typeof window !== "undefined" && window.innerWidth < 700);
    const padTL = phone ? [12, 100] : [16, 80];
    const padBR = phone ? [80, 180] : [300, 100];
    if (typeof pplPopupOpts === "function") {
      const o = pplPopupOpts();
      o.maxWidth = w;
      o.className = ((o.className || "") + " muster-pop-wrap").trim();
      o.autoPan = true;
      o.autoPanPaddingTopLeft = padTL;
      o.autoPanPaddingBottomRight = padBR;
      return o;
    }
    return { maxWidth: w, autoPan: true, autoPanPaddingTopLeft: padTL, autoPanPaddingBottomRight: padBR,
      closeOnClick: true, className: "ppl-popup muster-pop-wrap" };
  }

  function hiddenFac(name) {
    if (typeof facHidden === "function") return facHidden(name);
    try { return !!(S && S.hidden && S.hidden.has && S.hidden.has(facKey(name))); } catch (e) { return false; }
  }
  function layerOn() {
    return !!(typeof S !== "undefined" && S.layers && S.layers[LAYER_KEY]);
  }

  function ensurePane() {
    if (!map.getPane("musterPane")) map.createPane("musterPane");
    const pane = map.getPane("musterPane");
    pane.style.zIndex = 655;
    pane.style.pointerEvents = "none";
    ML.pane = "musterPane";
  }

  function bindCamp(mk, c, home) {
    mk.bindTooltip(tipText(c), { sticky: true, direction: "top", offset: [0, -36], opacity: 0.95 });
    mk.bindPopup(() => popHtml(c), popupOpts());
    mk.on("popupopen", () => showRing(c, home));
    mk.on("popupclose", () => hideRing(c));
    mk.on("click", ev => { if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent); });
    mk._muster = c;
    mk._musterHome = home;
  }

  function showRing(c, home) {
    hideRing(c);
    if (typeof L === "undefined" || !home) return;
    try {
      const rad = c.flytrap_m || (ML.data && ML.data.flytrap_m) || 300;
      const p = worldToLL(c.x + rad, c.y);
      const q = worldToLL(c.x, c.y);
      if (!p || !q) return;
      const r = Math.hypot(p.lat - q.lat, p.lng - q.lng);
      const col = colorOf(c.faction);
      c._ring = L.circle(home, {
        radius: r, pane: "musterPane",
        color: col, weight: 1.25, opacity: 0.9,
        fillColor: col, fillOpacity: 0.08,
        interactive: false
      });
      if (ML.layer) ML.layer.addLayer(c._ring);
    } catch (e) {}
  }
  function hideRing(c) {
    if (c && c._ring && ML.layer) {
      try { ML.layer.removeLayer(c._ring); } catch (e) {}
      c._ring = null;
    }
  }

  function refreshMarks() {
    if (!ML._marks) return;
    for (const m of ML._marks) {
      if (!m.mk) continue;
      m.mk.setIcon(markerIcon(m.c));
      m.mk.setTooltipContent(tipText(m.c));
      m.mk.options.title = tipText(m.c);
      if (m.mk.isPopupOpen && m.mk.isPopupOpen()) m.mk.setPopupContent(popHtml(m.c));
    }
  }

  function build() {
    if (!ML.layer) ML.layer = L.layerGroup();
    ML.layer.clearLayers();
    ML._marks = [];
    for (const c of ML.camps) {
      const home = worldToLL(c.x, c.y);
      if (!home) continue;
      const mk = L.marker(home, {
        icon: markerIcon(c), pane: "musterPane", keyboard: true,
        title: tipText(c), riseOnHover: true, zIndexOffset: 200,
        bubblingMouseEvents: false
      });
      bindCamp(mk, c, home);
      mk._muster = c;
      mk._musterHome = home;
      ML._marks.push({ c, mk, home });
      ML.layer.addLayer(mk);
    }
    separate();
  }

  function separate() {
    const marks = ML._marks || [];
    if (!marks.length || !map._loaded) return;
    const z = map.getZoom();
    for (const m of marks) m.px = map.project(m.home, z);
    const adj = marks.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < marks.length; i++) {
      for (let j = i + 1; j < marks.length; j++) {
        const dx = marks[j].px.x - marks[i].px.x, dy = marks[j].px.y - marks[i].px.y;
        const d = Math.hypot(dx, dy) || 0.01;
        if (d >= MIN_SEP_PX) continue;
        const push = (MIN_SEP_PX - d) / 2;
        const ux = dx / d, uy = dy / d;
        adj[i].x -= ux * push; adj[i].y -= uy * push;
        adj[j].x += ux * push; adj[j].y += uy * push;
      }
    }
    for (let i = 0; i < marks.length; i++) {
      const a = adj[i];
      const pt = marks[i].px.add([a.x, a.y]);
      marks[i].mk.setLatLng(map.unproject(pt, z));
    }
  }

  function sync() {
    if (!ML.ready || !ML.layer || typeof map === "undefined" || !map) return;
    const want = layerOn();
    const shown = map.hasLayer(ML.layer);
    if (ML._marks) {
      for (const m of ML._marks) {
        const hide = hiddenFac(m.c.faction);
        const has = ML.layer.hasLayer(m.mk);
        if (hide && has) ML.layer.removeLayer(m.mk);
        else if (!hide && !has) ML.layer.addLayer(m.mk);
      }
      if (want) separate();
    }
    if (want && !shown) ML.layer.addTo(map);
    else if (!want && shown) map.removeLayer(ML.layer);
    const cb = document.querySelector('[data-layer="' + LAYER_KEY + '"]');
    if (cb && cb.checked !== want) cb.checked = want;
  }

  function defaultOn() {
    if (typeof S === "undefined" || !S.layers) return;
    if (S.layers[LAYER_KEY] === undefined) {
      S.layers[LAYER_KEY] = true;
      try { if (typeof store !== "undefined") store.set("layers", S.layers); } catch (e) {}
    }
    const cb = document.querySelector('[data-layer="' + LAYER_KEY + '"]');
    if (cb) cb.checked = !!S.layers[LAYER_KEY];
  }

  function hook() {
    const cb = document.querySelector('[data-layer="' + LAYER_KEY + '"]');
    if (cb && !cb._musterHooked) {
      cb._musterHooked = true;
      const prev = cb.onchange;
      cb.onchange = function (e) {
        if (prev) prev.call(this, e);
        if (typeof S !== "undefined" && S.layers) S.layers[LAYER_KEY] = cb.checked;
        sync();
      };
    }
    if (typeof render === "function" && !render._musterHooked) {
      const prev = render;
      const wrapped = function () {
        const r = prev.apply(this, arguments);
        try { recountLive(); refreshMarks(); sync(); } catch (e) {}
        return r;
      };
      wrapped._musterHooked = true;
      try { render = wrapped; } catch (e) {}
    }
    map.on("zoomend", () => { if (layerOn()) separate(); });
    if (window.BBP && !ML._bbHooked) {
      ML._bbHooked = true;
      const prev = BBP.draw;
      if (typeof prev === "function") {
        BBP.draw = function () {
          const r = prev.apply(this, arguments);
          try { if (layerOn()) { recountLive(); refreshMarks(); } } catch (e) {}
          return r;
        };
      }
    }
  }

  async function start() {
    if (typeof map === "undefined" || typeof L === "undefined") return;
    injectCss();
    ensurePane();
    defaultOn();
    hook();
    try {
      const r = await fetch(DATA_URL + "?_=" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      ML.data = await r.json();
      ML.camps = (ML.data.camps || []).filter(c => c && isFinite(c.x) && isFinite(c.y));
    } catch (e) {
      console.warn("Muster camps: could not load " + DATA_URL, e);
      ML.camps = [];
    }
    ML.ready = true;
    recountLive();
    build();
    sync();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
