/* Enemy camps layer for Zone Heat.
   Loads enemy_camps.json: every human FC camp whose owner is hostile to
   Bandits (and Freedom, hostile to the player as of R6.5.1). Faction colour,
   English names (Ward, Loners), owner, and defender counts. Counts refresh
   from the live Black Box feed (BBP.rows) when that feed is running, else
   the snapshot baked into the JSON is shown.
   Toggle: Layers → "Enemy camps". The pane has pointer-events:none so pins
   don't block squad taps underneath. Compact at world zoom; names appear
   when you zoom in. Designed for desktop and iPhone (44 px tap target). */
(function () {
  "use strict";
  const DATA_URL = "enemy_camps.json";
  const LAYER_KEY = "enemycamps";
  const TAP = 44;
  const MIN_SEP_PX = 22;
  const CLUSTER_PX = { lo: 36, mid: 26 };

  const EN = {
    Neutrals: "Loners", Neutral: "Loners", Loner: "Loners",
    Varta: "Ward",
    Militaries: "Military", Army: "Military",
    Iskra: "Spark",
    Corpus: "Corps", Korpus: "Corps",
    Noon: "Noontide",
    Merc: "Mercenaries", Mercs: "Mercenaries", Mercenary: "Mercenaries",
    Bandit: "Bandits", SultanBandits: "Bandits", RooseveltBandits: "Bandits",
    Ecologists: "Scientists", Ecologist: "Scientists", Scientist: "Scientists",
    ShevchenkoStalkers: "Loners", IkarVarta: "Ward"
  };

  const DRAW_A_FB = [[2.6852416669615606, 2.7215561066982584e-05, 70.50689885041429],
                     [-1.431933762208025e-05, 2.6832150694737193, 457.8912822915556]];
  const CM_PX = 812900 / 4096;

  const EC = window.EnemyCampsLayer = {
    camps: [], layer: null, pane: null, ready: false, data: null, live: false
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
    if (document.getElementById("enemy-camps-css")) return;
    const st = document.createElement("style");
    st.id = "enemy-camps-css";
    st.textContent = [
      ".leaflet-enemy-pane{pointer-events:none;}",
      ".leaflet-marker-icon.ec-icon{background:none!important;border:0!important;overflow:visible!important;pointer-events:none;}",
      ".ec-poi{position:relative;width:160px;height:" + TAP + "px;pointer-events:none;filter:drop-shadow(0 1px 2px #000);}",
      ".ec-hit{position:absolute;left:0;top:0;width:" + TAP + "px;height:" + TAP + "px;pointer-events:auto;cursor:pointer;}",
      ".ec-dia{position:absolute;left:10px;top:8px;width:18px;height:18px;transform:rotate(45deg);",
      "  background:var(--c,#c8a060);border:2px solid #0a0b08;box-shadow:0 0 0 1.5px var(--c,#c8a060),0 0 8px var(--glow,rgba(224,36,24,.7));}",
      ".ec-dia.hub{width:20px;height:20px;left:9px;top:7px;box-shadow:0 0 0 1.5px #F0E6C0,0 0 10px var(--glow,rgba(240,180,32,.8));}",
      ".ec-head{position:absolute;left:11px;top:9px;width:16px;height:16px;color:#0a0b08;display:flex;align-items:center;justify-content:center;pointer-events:none;}",
      ".ec-head svg{width:12px;height:12px;display:block;}",
      ".ec-badge{position:absolute;left:26px;top:2px;min-width:16px;height:15px;padding:0 4px;",
      "  font:700 10px/15px var(--mono,monospace);color:#F6F1E3;background:rgba(8,9,7,.92);",
      "  border:1px solid var(--c,#c8a060);border-radius:8px;text-align:center;pointer-events:none;",
      "  box-shadow:0 0 0 1px #0a0b08;}",
      ".ec-lab{position:absolute;left:40px;top:8px;pointer-events:auto;cursor:pointer;max-width:118px;",
      "  font:700 10px/1.15 var(--display,sans-serif);letter-spacing:.04em;text-transform:uppercase;",
      "  color:#F6F1E3;background:rgba(8,9,7,.92);border:1px solid var(--c,#c8a060);border-radius:4px;",
      "  padding:2px 5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
      "  box-shadow:0 0 0 1px #0a0b08,0 1px 4px rgba(0,0,0,.55);text-shadow:0 1px 1px #000;}",
      ".ec-dot .ec-dia{left:14px;top:14px;width:12px;height:12px;}",
      ".ec-dot .ec-head,.ec-dot .ec-lab{display:none;}",
      ".ec-dot .ec-badge{left:26px;top:6px;}",
      ".ec-clu{position:relative;width:" + TAP + "px;height:" + TAP + "px;pointer-events:none;}",
      ".ec-clu-hit{position:absolute;inset:0;pointer-events:auto;cursor:pointer;}",
      ".ec-clu-body{position:absolute;left:6px;top:6px;width:32px;height:32px;border-radius:50%;",
      "  background:rgba(8,9,7,.92);border:2px solid #F0E6C0;color:#F6F1E3;",
      "  font:700 11px/28px var(--mono,monospace);text-align:center;",
      "  box-shadow:0 0 0 1px #0a0b08,0 0 10px rgba(224,36,24,.55);}",
      ".ec-pop .hd{font:700 13px/1.25 var(--display,sans-serif);letter-spacing:.04em;text-transform:uppercase;color:var(--c,var(--accent,#F0B420));margin:0 0 4px;}",
      ".ec-pop .sub{font:12px/1.45 var(--mono,monospace);color:var(--text,#E8E3D1);margin:0 0 2px;}",
      ".ec-pop .meta{font:11px/1.4 var(--mono,monospace);color:var(--muted,#8C8873);margin:0;}",
      ".ec-pop .warn{font:11px/1.4 var(--mono,monospace);color:#E07050;margin:6px 0 0;}"
    ].join("");
    document.head.appendChild(st);
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  function countsOf(c) {
    const live = c._live;
    const snap = (c.defenders && (c.defenders.r300 || c.defenders.r50)) ? c.defenders : null;
    const src = live || snap;
    if (!src) return { p50: 0, s50: 0, p300: 0, s300: 0, all50: 0, all300: 0, others: {}, live: false };
    const a = src.r50 || {}, b = src.r300 || {};
    return {
      p50: a.owner_people || 0, s50: a.owner_squads || 0, all50: a.all_people || 0, others50: a.others || {},
      p300: b.owner_people || 0, s300: b.owner_squads || 0, all300: b.all_people || 0, others: b.others || {},
      live: !!live
    };
  }

  function othersLine(others) {
    const ent = Object.entries(others || {}).sort((a, b) => b[1] - a[1]);
    if (!ent.length) return "none";
    return ent.slice(0, 6).map(([k, n]) => facLabel(k) + " " + n).join(", ") + (ent.length > 6 ? "…" : "");
  }

  function stampText() {
    if (EC.live) return "Live Black Box counts";
    const src = EC.data && EC.data.source;
    return "Snapshot" + (src && src.blackbox_last_tick_et ? " · " + src.blackbox_last_tick_et : "");
  }

  function popHtml(c) {
    const col = colorOf(c.faction);
    const fac = facLabel(c.faction);
    const n = countsOf(c);
    const kind = c.hub ? "Hub" : (c.detail || "Camp");
    const rel = (c.relation != null) ? ("relation " + c.relation) : "hostile";
    const note = (c.relation_note) || ((EC.data && EC.data.hostile_factions && EC.data.hostile_factions[fac] || {}).relation_note);
    return `<div class="ec-pop" style="--c:${col}">` +
      `<div class="hd">${esc(c.name || "Enemy camp")}</div>` +
      `<p class="sub">${esc(fac)} · ${esc(c.region || "")} · ${esc(kind)}</p>` +
      `<p class="meta">Defenders (owner): ${n.p50} within 50 m (${n.s50} sq) · ${n.p300} within 300 m (${n.s300} sq)</p>` +
      `<p class="meta">Everyone within 300 m: ${n.all300}` + (n.all300 > n.p300 ? ` · others: ${esc(othersLine(n.others))}` : "") + `</p>` +
      `<p class="meta">${esc(rel)} to Bandits · ${esc(stampText())}</p>` +
      (c.player_hostile ? `<p class="meta">Also hostile to you.</p>` : "") +
      (c.raid_block ? `<p class="warn">${esc(c.raid_block)}</p>` : "") +
      (note ? `<p class="meta">${esc(note)}</p>` : "") +
      `</div>`;
  }
  function tipText(c) {
    const n = countsOf(c);
    return facLabel(c.faction) + " · " + (c.name || "Enemy camp") + " · " + n.p300 + " at 300 m";
  }

  function zoomMode(z) {
    if (z < 0) return "dot";
    if (z < 1.25) return "badge";
    return "label";
  }
  function clusterPx(z) {
    if (z < 0) return CLUSTER_PX.lo;
    if (z < 1) return CLUSTER_PX.mid;
    return 0;
  }

  function markerIcon(c, mode) {
    const col = colorOf(c.faction);
    const svg = facSvg(c.faction);
    const n = countsOf(c);
    const badge = (n.p300 > 0 && mode !== "dot") ? `<span class="ec-badge">${n.p300}</span>` : (n.p300 > 0 && mode === "dot" ? `<span class="ec-badge">${n.p300}</span>` : "");
    const lab = (mode === "label") ? `<span class="ec-lab">${esc(c.name || facLabel(c.faction))}</span>` : "";
    const cls = "ec-poi" + (mode === "dot" ? " ec-dot" : "");
    const html = `<div class="${cls}" style="--c:${col};--glow:${col}cc">` +
      `<div class="ec-hit" aria-hidden="true"></div>` +
      `<i class="ec-dia${c.hub ? " hub" : ""}"></i>` +
      `<div class="ec-head">${svg}</div>` +
      badge + lab +
      `</div>`;
    return L.divIcon({
      className: "ec-icon",
      html,
      iconSize: [160, TAP],
      iconAnchor: [22, 22],
      popupAnchor: [0, -18]
    });
  }
  function clusterIcon(n, colors) {
    const ring = (colors && colors[0]) || "#F0E6C0";
    const html = `<div class="ec-clu"><div class="ec-clu-hit"></div>` +
      `<div class="ec-clu-body" style="border-color:${ring}">${n}</div></div>`;
    return L.divIcon({ className: "ec-icon", html, iconSize: [TAP, TAP], iconAnchor: [22, 22], popupAnchor: [0, -16] });
  }

  function popupOpts() {
    const w = Math.min(300, (typeof window !== "undefined" ? window.innerWidth : 320) - 40);
    const phone = (typeof window !== "undefined" && window.innerWidth < 700);
    const padTL = phone ? [12, 100] : [16, 80];
    const padBR = phone ? [72, 160] : [24, 80];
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

  function injectRow() {
    if (document.getElementById("row-enemycamps") || document.querySelector('[data-layer="' + LAYER_KEY + '"]')) return;
    const after = document.getElementById("row-musters") || document.querySelector('[data-layer="musters"]');
    const row = document.createElement("label");
    row.className = "row";
    row.id = "row-enemycamps";
    row.innerHTML = '<span>Enemy camps</span><input type="checkbox" data-layer="' + LAYER_KEY + '" id="layer-enemycamps" checked>';
    if (after && after.parentNode) after.parentNode.insertBefore(row, after.nextSibling);
    else {
      const tab = document.getElementById("tab-layers");
      if (tab) tab.appendChild(row);
    }
  }

  function ensurePane() {
    if (!map.getPane("enemyCampsPane")) map.createPane("enemyCampsPane");
    const pane = map.getPane("enemyCampsPane");
    pane.style.zIndex = 650; /* under muster pins (655), above BB squads (640) */
    pane.style.pointerEvents = "none";
    EC.pane = "enemyCampsPane";
  }

  function recountLive() {
    const rows = (window.BBP && BBP.active && Array.isArray(BBP.rows)) ? BBP.rows : null;
    EC.live = !!(rows && rows.length);
    if (!EC.live) {
      for (const c of EC.camps) c._live = null;
      return;
    }
    const people = [];
    for (const r of rows) {
      if (!r || r.mut) continue;
      const w = dataToWorldM(r.u, r.v);
      if (!w || !isFinite(w.x) || !isFinite(w.y)) continue;
      const n = (typeof r.n === "number" && r.n > 0) ? r.n : 1;
      people.push({ f: facLabel(r.f), x: w.x, y: w.y, id: r.id, n: n });
    }
    function pack(cx, cy, R, fac) {
      const sq = {}, pn = {};
      let all = 0;
      for (const p of people) {
        if ((p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy) <= R * R) {
          sq[p.f] = (sq[p.f] || 0) + 1;
          pn[p.f] = (pn[p.f] || 0) + p.n;
          all += p.n;
        }
      }
      const others = {};
      for (const k of Object.keys(pn)) if (k !== fac) others[k] = pn[k];
      return { owner_people: pn[fac] || 0, owner_squads: sq[fac] || 0, all_people: all, others: others };
    }
    for (const c of EC.camps) {
      const fac = facLabel(c.faction);
      c._live = { r50: pack(c.x, c.y, 50, fac), r300: pack(c.x, c.y, 300, fac) };
    }
  }

  function clusterGroups(marks, z) {
    const px = clusterPx(z);
    if (!px || marks.length < 2) return marks.map(m => ({ kind: "one", members: [m], home: m.home }));
    const used = new Array(marks.length).fill(false);
    const groups = [];
    for (let i = 0; i < marks.length; i++) {
      if (used[i]) continue;
      const g = [marks[i]];
      used[i] = true;
      for (let j = i + 1; j < marks.length; j++) {
        if (used[j]) continue;
        const dx = marks[j].px.x - marks[i].px.x, dy = marks[j].px.y - marks[i].px.y;
        if (Math.hypot(dx, dy) < px) { g.push(marks[j]); used[j] = true; }
      }
      if (g.length === 1) groups.push({ kind: "one", members: g, home: g[0].home });
      else {
        const lat = g.reduce((s, m) => s + m.home.lat, 0) / g.length;
        const lng = g.reduce((s, m) => s + m.home.lng, 0) / g.length;
        groups.push({ kind: "clu", members: g, home: L.latLng(lat, lng) });
      }
    }
    return groups;
  }

  function bindCamp(mk, c, home) {
    mk.bindTooltip(tipText(c), { sticky: true, direction: "top", offset: [0, -18], opacity: 0.95 });
    mk.bindPopup(() => popHtml(c), popupOpts());
    mk.on("popupopen", () => showRing(c, home));
    mk.on("popupclose", () => hideRing(c));
    mk.on("click", ev => { if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent); });
    mk._ec = c;
    mk._ecHome = home;
  }

  function showRing(c, home) {
    hideRing(c);
    if (typeof L === "undefined" || !home) return;
    try {
      /* 300 m ring in data space: convert a point 300 m east of the camp. */
      const p = worldToLL(c.x + 300, c.y);
      const q = worldToLL(c.x, c.y);
      if (!p || !q) return;
      const r = Math.hypot(p.lat - q.lat, p.lng - q.lng);
      const col = colorOf(c.faction);
      c._ring = L.circle(home, {
        radius: r, pane: "enemyCampsPane",
        color: col, weight: 1.25, opacity: 0.9,
        fillColor: col, fillOpacity: 0.08,
        interactive: false
      });
      if (EC.layer) EC.layer.addLayer(c._ring);
    } catch (e) {}
  }
  function hideRing(c) {
    if (c && c._ring && EC.layer) {
      try { EC.layer.removeLayer(c._ring); } catch (e) {}
    }
    if (c) c._ring = null;
  }

  function build() {
    if (!EC.layer) EC.layer = L.layerGroup();
    EC.layer.clearLayers();
    EC._marks = [];
    for (const c of EC.camps) {
      if (hiddenFac(c.faction)) continue;
      const home = worldToLL(c.x, c.y);
      if (!home) continue;
      EC._marks.push({ c, home, px: null, mk: null });
    }
    relayout();
  }

  function relayout() {
    if (!EC._marks || !map || !map._loaded || !EC.layer) return;
    /* Keep rings for an open popup; rebuild markers. */
    const keep = [];
    EC.layer.eachLayer(ly => { if (ly instanceof L.Circle) keep.push(ly); });
    EC.layer.clearLayers();
    keep.forEach(ly => EC.layer.addLayer(ly));

    const z = map.getZoom();
    const mode = zoomMode(z);
    for (const m of EC._marks) m.px = map.project(m.home, z);
    const visible = EC._marks.filter(m => !hiddenFac(m.c.faction));
    const groups = clusterGroups(visible, z);

    for (const g of groups) {
      if (g.kind === "clu") {
        const cols = g.members.map(m => colorOf(m.c.faction));
        const mk = L.marker(g.home, {
          icon: clusterIcon(g.members.length, cols), pane: "enemyCampsPane",
          keyboard: true, title: g.members.length + " enemy camps",
          riseOnHover: true, zIndexOffset: 180, bubblingMouseEvents: false
        });
        const names = g.members.slice(0, 8).map(m => facLabel(m.c.faction) + " · " + (m.c.name || "")).join("\n") +
          (g.members.length > 8 ? "\n…" : "");
        mk.bindTooltip(names, { sticky: true, direction: "top", opacity: 0.95 });
        mk.on("click", ev => {
          if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
          const b = L.latLngBounds(g.members.map(m => m.home));
          map.fitBounds(b.pad(0.55), { maxZoom: Math.min(map.getZoom() + 2, map.getMaxZoom()), animate: true });
        });
        EC.layer.addLayer(mk);
      } else {
        const m = g.members[0];
        const mk = L.marker(m.home, {
          icon: markerIcon(m.c, mode), pane: "enemyCampsPane", keyboard: true,
          title: tipText(m.c), riseOnHover: true, zIndexOffset: 200,
          bubblingMouseEvents: false
        });
        bindCamp(mk, m.c, m.home);
        m.mk = mk;
        EC.layer.addLayer(mk);
      }
    }
    separate(visible, z);
  }

  function separate(marks, z) {
    const singles = marks.filter(m => m.mk);
    if (singles.length < 2) return;
    for (const m of singles) m.px = map.project(m.home, z);
    const adj = singles.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < singles.length; i++) {
      for (let j = i + 1; j < singles.length; j++) {
        const dx = singles[j].px.x - singles[i].px.x, dy = singles[j].px.y - singles[i].px.y;
        const d = Math.hypot(dx, dy) || 0.01;
        if (d >= MIN_SEP_PX) continue;
        const push = (MIN_SEP_PX - d) / 2;
        const ux = dx / d, uy = dy / d;
        adj[i].x -= ux * push; adj[i].y -= uy * push;
        adj[j].x += ux * push; adj[j].y += uy * push;
      }
    }
    for (let i = 0; i < singles.length; i++) {
      const a = adj[i];
      if (!a.x && !a.y) continue;
      const pt = singles[i].px.add([a.x, a.y]);
      singles[i].mk.setLatLng(map.unproject(pt, z));
    }
  }

  function sync() {
    if (!EC.ready || !EC.layer || typeof map === "undefined" || !map) return;
    const want = layerOn();
    const shown = map.hasLayer(EC.layer);
    const cb = document.querySelector('[data-layer="' + LAYER_KEY + '"]');
    if (cb && cb.checked !== want) cb.checked = want;
    if (want && !shown) EC.layer.addTo(map);
    else if (!want && shown) map.removeLayer(EC.layer);
    if (want) relayout();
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
    if (cb && !cb._ecHooked) {
      cb._ecHooked = true;
      const prev = cb.onchange;
      cb.onchange = function (e) {
        if (prev) prev.call(this, e);
        if (typeof S !== "undefined" && S.layers) {
          S.layers[LAYER_KEY] = cb.checked;
          try { if (typeof store !== "undefined") store.set("layers", S.layers); } catch (err) {}
        }
        sync();
      };
    }
    if (typeof render === "function" && !render._ecHooked) {
      const prev = render;
      const wrapped = function () {
        const r = prev.apply(this, arguments);
        try { recountLive(); sync(); } catch (e) {}
        return r;
      };
      wrapped._ecHooked = true;
      try { render = wrapped; } catch (e) {}
    }
    map.on("zoomend", () => { if (layerOn()) relayout(); });
    if (window.BBP && !EC._bbHooked) {
      EC._bbHooked = true;
      const prev = BBP.draw;
      if (typeof prev === "function") {
        BBP.draw = function () {
          const r = prev.apply(this, arguments);
          try { if (layerOn()) { recountLive(); relayout(); } } catch (e) {}
          return r;
        };
      }
    }
  }

  async function start() {
    if (typeof map === "undefined" || typeof L === "undefined") return;
    injectCss();
    injectRow();
    ensurePane();
    defaultOn();
    hook();
    try {
      const r = await fetch(DATA_URL + "?_=" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      EC.data = await r.json();
      EC.camps = (EC.data.camps || []).filter(c => c && isFinite(c.x) && isFinite(c.y));
    } catch (e) {
      console.warn("Enemy camps: could not load " + DATA_URL, e);
      EC.camps = [];
    }
    EC.ready = true;
    recountLive();
    build();
    sync();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
