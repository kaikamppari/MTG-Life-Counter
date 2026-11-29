/* Campfires layer for Zone Heat.
   Loads campfires.json: every campfire and burn barrel that has a sit-or-
   warm contextual action in the game's SpawnActor dump (clustered at 4 m).
   Campfires and barrels use distinct icons. Toggle: Layers → "Campfires".
   The pane has pointer-events:none so pins don't block squad taps.
   Compact at world zoom; names appear when you zoom in. */
(function () {
  "use strict";
  const DATA_URL = "campfires.json";
  const LAYER_KEY = "campfires";
  const TAP = 44;
  const MIN_SEP_PX = 18;
  const CLUSTER_PX = { lo: 32, mid: 22 };
  const FIRE_C = "#E07020";
  const BARREL_C = "#8A5A32";

  const DRAW_A_FB = [[2.6852416669615606, 2.7215561066982584e-05, 70.50689885041429],
                     [-1.431933762208025e-05, 2.6832150694737193, 457.8912822915556]];
  const CM_PX = 812900 / 4096;

  const CF = window.CampfiresLayer = {
    fires: [], layer: null, pane: null, ready: false, data: null
  };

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
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }
  function isBarrel(f) { return f && f.kind === "burn_barrel"; }
  function colorOf(f) { return isBarrel(f) ? BARREL_C : FIRE_C; }

  function injectCss() {
    if (document.getElementById("campfires-layer-css")) return;
    const st = document.createElement("style");
    st.id = "campfires-layer-css";
    st.textContent = [
      ".leaflet-campfire-pane{pointer-events:none;}",
      ".leaflet-marker-icon.cf-icon{background:none!important;border:0!important;overflow:visible!important;pointer-events:none;}",
      ".cf-poi{position:relative;width:140px;height:" + TAP + "px;pointer-events:none;filter:drop-shadow(0 1px 2px #000);}",
      ".cf-hit{position:absolute;left:0;top:0;width:" + TAP + "px;height:" + TAP + "px;pointer-events:auto;cursor:pointer;}",
      ".cf-flame{position:absolute;left:14px;top:10px;width:0;height:0;",
      "  border-left:7px solid transparent;border-right:7px solid transparent;border-bottom:16px solid " + FIRE_C + ";",
      "  filter:drop-shadow(0 0 4px rgba(224,112,32,.9));}",
      ".cf-flame::after{content:\"\";position:absolute;left:-4px;top:5px;width:0;height:0;",
      "  border-left:4px solid transparent;border-right:4px solid transparent;border-bottom:9px solid #F0C040;}",
      ".cf-barrel{position:absolute;left:15px;top:12px;width:12px;height:16px;border-radius:2px;",
      "  background:linear-gradient(90deg,#6A4020,#A07040 40%,#6A4020);border:1px solid #2A1810;",
      "  box-shadow:inset 0 3px 0 #4A2A14,inset 0 -3px 0 #4A2A14,0 0 5px rgba(160,80,32,.5);}",
      ".cf-barrel::before{content:\"\";position:absolute;left:-1px;top:5px;right:-1px;height:2px;background:#3A2010;}",
      ".cf-lab{position:absolute;left:34px;top:12px;pointer-events:auto;cursor:pointer;max-width:100px;",
      "  font:700 10px/1.15 var(--display,sans-serif);letter-spacing:.04em;text-transform:uppercase;",
      "  color:#F6F1E3;background:rgba(8,9,7,.92);border:1px solid var(--c," + FIRE_C + ");border-radius:4px;",
      "  padding:2px 5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
      "  box-shadow:0 0 0 1px #0a0b08,0 1px 4px rgba(0,0,0,.55);}",
      ".cf-dot .cf-lab{display:none;}",
      ".cf-dot .cf-flame{left:16px;top:14px;border-left-width:5px;border-right-width:5px;border-bottom-width:12px;}",
      ".cf-dot .cf-barrel{left:17px;top:15px;width:10px;height:13px;}",
      ".cf-clu{position:relative;width:" + TAP + "px;height:" + TAP + "px;pointer-events:none;}",
      ".cf-clu-hit{position:absolute;inset:0;pointer-events:auto;cursor:pointer;}",
      ".cf-clu-body{position:absolute;left:6px;top:6px;width:32px;height:32px;border-radius:50%;",
      "  background:rgba(8,9,7,.92);border:2px solid " + FIRE_C + ";color:#F6F1E3;",
      "  font:700 11px/28px var(--mono,monospace);text-align:center;",
      "  box-shadow:0 0 0 1px #0a0b08,0 0 8px rgba(224,112,32,.55);}",
      ".cf-pop .hd{font:700 13px/1.25 var(--display,sans-serif);letter-spacing:.04em;text-transform:uppercase;color:var(--c," + FIRE_C + ");margin:0 0 4px;}",
      ".cf-pop .sub{font:12px/1.45 var(--mono,monospace);color:var(--text,#E8E3D1);margin:0 0 2px;}",
      ".cf-pop .meta{font:11px/1.4 var(--mono,monospace);color:var(--muted,#8C8873);margin:0;}"
    ].join("");
    document.head.appendChild(st);
  }

  function popHtml(f) {
    const col = colorOf(f);
    const title = isBarrel(f) ? "Burn barrel" : "Campfire";
    let where;
    if (f.inside_camp && f.nearest_camp) {
      where = "Inside " + (f.nearest_camp_faction ? f.nearest_camp_faction + " · " : "") +
        f.nearest_camp + (f.nearest_camp_m != null ? " (" + f.nearest_camp_m + " m)" : "");
    } else if (f.nearest_camp) {
      where = "Loose · nearest camp " + (f.nearest_camp_faction ? f.nearest_camp_faction + " · " : "") +
        f.nearest_camp + " at " + f.nearest_camp_m + " m";
    } else {
      where = "Loose";
    }
    const note = f.overlay_only
      ? "On a quest or hub overlay; it may not always be present in the world."
      : "From the game's sit/warm interaction points (clustered at 4 m).";
    return `<div class="cf-pop" style="--c:${col}">` +
      `<div class="hd">${esc(title)}</div>` +
      `<p class="sub">${esc(where)}</p>` +
      (f.nearest_camp_region ? `<p class="meta">${esc(f.nearest_camp_region)}</p>` : "") +
      `<p class="meta">${esc(note)}</p>` +
      `</div>`;
  }
  function tipText(f) {
    const t = isBarrel(f) ? "Burn barrel" : "Campfire";
    if (f.inside_camp && f.nearest_camp) return t + " · " + f.nearest_camp;
    return t + " · loose";
  }
  function zoomMode(z) { return z < 1.25 ? "dot" : "label"; }
  function clusterPx(z) {
    if (z < 0) return CLUSTER_PX.lo;
    if (z < 1) return CLUSTER_PX.mid;
    return 0;
  }

  function markerIcon(f, mode) {
    const col = colorOf(f);
    const body = isBarrel(f) ? `<i class="cf-barrel"></i>` : `<i class="cf-flame"></i>`;
    const lab = (mode === "label")
      ? `<span class="cf-lab">${esc(isBarrel(f) ? "Barrel" : "Campfire")}</span>` : "";
    const html = `<div class="cf-poi${mode === "dot" ? " cf-dot" : ""}" style="--c:${col}">` +
      `<div class="cf-hit" aria-hidden="true"></div>` + body + lab + `</div>`;
    return L.divIcon({
      className: "cf-icon", html, iconSize: [140, TAP],
      iconAnchor: [22, 22], popupAnchor: [0, -16]
    });
  }
  function clusterIcon(n) {
    const html = `<div class="cf-clu"><div class="cf-clu-hit"></div>` +
      `<div class="cf-clu-body">${n}</div></div>`;
    return L.divIcon({ className: "cf-icon", html, iconSize: [TAP, TAP], iconAnchor: [22, 22] });
  }
  function popupOpts() {
    const w = Math.min(280, (typeof window !== "undefined" ? window.innerWidth : 320) - 40);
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
    return { maxWidth: w, autoPan: true, autoPanPaddingTopLeft: padTL,
      autoPanPaddingBottomRight: padBR, closeOnClick: true, className: "ppl-popup muster-pop-wrap" };
  }

  function layerOn() {
    return !!(typeof S !== "undefined" && S.layers && S.layers[LAYER_KEY]);
  }
  function injectRow() {
    if (document.getElementById("row-campfires") || document.querySelector('[data-layer="' + LAYER_KEY + '"]')) return;
    const after = document.getElementById("row-enemycamps") ||
      document.querySelector('[data-layer="enemycamps"]') ||
      document.getElementById("row-musters") ||
      document.querySelector('[data-layer="musters"]');
    const row = document.createElement("label");
    row.className = "row";
    row.id = "row-campfires";
    row.innerHTML = '<span>Campfires</span><input type="checkbox" data-layer="' + LAYER_KEY + '" id="layer-campfires" checked>';
    if (after && after.parentNode) after.parentNode.insertBefore(row, after.nextSibling);
    else {
      const tab = document.getElementById("tab-layers");
      if (tab) tab.appendChild(row);
    }
  }
  function ensurePane() {
    if (!map.getPane("campfiresPane")) map.createPane("campfiresPane");
    const pane = map.getPane("campfiresPane");
    pane.style.zIndex = 648; /* under enemy camps (650) and musters (655) */
    pane.style.pointerEvents = "none";
    CF.pane = "campfiresPane";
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

  function build() {
    if (!CF.layer) CF.layer = L.layerGroup();
    CF.layer.clearLayers();
    CF._marks = [];
    for (const f of CF.fires) {
      const home = worldToLL(f.x, f.y);
      if (!home) continue;
      CF._marks.push({ f, home, px: null, mk: null });
    }
    relayout();
  }

  function relayout() {
    if (!CF._marks || !map || !map._loaded || !CF.layer) return;
    CF.layer.clearLayers();
    const z = map.getZoom();
    const mode = zoomMode(z);
    for (const m of CF._marks) m.px = map.project(m.home, z);
    const groups = clusterGroups(CF._marks, z);
    for (const g of groups) {
      if (g.kind === "clu") {
        const mk = L.marker(g.home, {
          icon: clusterIcon(g.members.length), pane: "campfiresPane",
          keyboard: true, title: g.members.length + " campfires",
          riseOnHover: true, zIndexOffset: 160, bubblingMouseEvents: false
        });
        const names = g.members.slice(0, 8).map(m => tipText(m.f)).join("\n") +
          (g.members.length > 8 ? "\n…" : "");
        mk.bindTooltip(names, { sticky: true, direction: "top", opacity: 0.95 });
        mk.on("click", ev => {
          if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
          const b = L.latLngBounds(g.members.map(m => m.home));
          map.fitBounds(b.pad(0.55), { maxZoom: Math.min(map.getZoom() + 2, map.getMaxZoom()), animate: true });
        });
        CF.layer.addLayer(mk);
      } else {
        const m = g.members[0];
        const mk = L.marker(m.home, {
          icon: markerIcon(m.f, mode), pane: "campfiresPane", keyboard: true,
          title: tipText(m.f), riseOnHover: true, zIndexOffset: 170,
          bubblingMouseEvents: false
        });
        mk.bindTooltip(tipText(m.f), { sticky: true, direction: "top", offset: [0, -16], opacity: 0.95 });
        mk.bindPopup(() => popHtml(m.f), popupOpts());
        mk.on("click", ev => { if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent); });
        m.mk = mk;
        CF.layer.addLayer(mk);
      }
    }
    separate(CF._marks.filter(m => m.mk), z);
  }

  function separate(marks, z) {
    if (marks.length < 2) return;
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
      if (!a.x && !a.y) continue;
      marks[i].mk.setLatLng(map.unproject(marks[i].px.add([a.x, a.y]), z));
    }
  }

  function sync() {
    if (!CF.ready || !CF.layer || typeof map === "undefined" || !map) return;
    const want = layerOn();
    const shown = map.hasLayer(CF.layer);
    const cb = document.querySelector('[data-layer="' + LAYER_KEY + '"]');
    if (cb && cb.checked !== want) cb.checked = want;
    if (want && !shown) CF.layer.addTo(map);
    else if (!want && shown) map.removeLayer(CF.layer);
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
    if (cb && !cb._cfHooked) {
      cb._cfHooked = true;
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
    if (typeof render === "function" && !render._cfHooked) {
      const prev = render;
      const wrapped = function () {
        const r = prev.apply(this, arguments);
        try { sync(); } catch (e) {}
        return r;
      };
      wrapped._cfHooked = true;
      try { render = wrapped; } catch (e) {}
    }
    map.on("zoomend", () => { if (layerOn()) relayout(); });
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
      CF.data = await r.json();
      CF.fires = (CF.data.fires || []).filter(f => f && isFinite(f.x) && isFinite(f.y));
    } catch (e) {
      console.warn("Campfires: could not load " + DATA_URL, e);
      CF.fires = [];
    }
    CF.ready = true;
    build();
    sync();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
