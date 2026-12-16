import { indexData, parseDeckText, recommend } from "./score.mjs";
import { prepareThemes } from "./themes.mjs";
import { edhrecCandidates } from "./edhrec.mjs";

const $ = (id) => document.getElementById(id);
let db = null;
let dbError = "";
let lastDeck = null;
let result = null;
let bracketPick = null;
let bracketLocked = false;
let edhIndex = null;
let role = "all";
let shuffled = false;
let order = [];
let index = 0;
let featuredDecks = [];
let featured = null;
let featuredIndex = 0;

function setStatus(text, kind) {
  const el = $("recs-status");
  if (!el) return;
  el.textContent = text || "";
  el.className = "status" + (kind ? " " + kind : "");
}

async function loadGz(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Could not load " + url + " (" + res.status + ").");
  const stream = res.body.pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text());
}

async function loadDb() {
  if (db || dbError) return;
  setStatus("Loading the card snapshot…");
  try {
    const [cards, combos, pairs, block2, staples, gameChangers, fastMana, banned, meta, themes, creatureTypes, traps, featuredFile] = await Promise.all([
      loadGz("data/cards_slim.json.gz"),
      loadGz("data/combos_slim.json.gz"),
      loadGz("data/pairs.json.gz"),
      loadGz("data/block2.json.gz"),
      fetch("data/edhrec-staples.json").then((r) => r.json()),
      fetch("data/game_changers.json").then((r) => r.json()),
      fetch("data/fast_mana.json").then((r) => r.json()),
      fetch("data/banned.json").then((r) => r.json()),
      fetch("data/recs-meta.json").then((r) => r.json()),
      fetch("data/themes.json").then((r) => r.json()),
      fetch("data/creature-types.json").then((r) => r.json()),
      fetch("data/trap_index.json").then((r) => r.json()),
      fetch("data/featured-decks.json").then((r) => (r.ok ? r.json() : { decks: [] })),
    ]);
    featuredDecks = (featuredFile && featuredFile.decks) || [];
    renderFeaturedPicker();
    db = indexData({ cards, combos, pairs, block2, staples, edhrec: null, gameChangers, fastMana, banned, meta, themes: prepareThemes(themes), creatureTypes, traps });
    db._cards = cards;
    setStatus("");
  } catch (err) {
    dbError = err && err.message ? err.message : "The card snapshot did not load.";
    setStatus(dbError, "error");
  }
}

function slugsFromIndex(payload) {
  if (Array.isArray(payload)) return payload;
  const rows = payload && payload.commanders;
  if (Array.isArray(rows)) return rows.map((row) => (typeof row === "string" ? row : row.slug)).filter(Boolean);
  return [];
}

async function edhrecFor(commanders) {
  if (!edhIndex) {
    try {
      const res = await fetch("data/edhrec/index.json");
      edhIndex = new Set(res.ok ? slugsFromIndex(await res.json()) : []);
    } catch (err) {
      edhIndex = new Set();
    }
  }
  for (const slug of edhrecCandidates(commanders)) {
    if (!edhIndex.has(slug)) continue;
    try {
      const res = await fetch("data/edhrec/" + slug + ".json");
      if (!res.ok) continue;
      return await res.json();
    } catch (err) {
      /* skip a bad file and try the next slug */
    }
  }
  return null;
}

function visibleRecs() {
  if (!result || !Array.isArray(result.recommendations)) return [];
  const cap = window.MTGRandom ? window.MTGRandom.getMaxPrice() : null;
  return result.recommendations.filter((card) => {
    if (role !== "all" && !(card.roles || []).includes(role) && card.primary_role !== role) return false;
    if (cap == null || !window.MTGRandom) return true;
    const priced = window.MTGRandom.priceOf({ name: card.name, prices: { usd: card.price_usd == null ? null : String(card.price_usd) } });
    if (priced.amount == null) return true;
    return priced.amount <= cap + 1e-9;
  });
}

function sequence() {
  const cards = visibleRecs();
  if (!shuffled) return cards;
  const byName = new Map(cards.map((card) => [card.name, card]));
  return order.map((name) => byName.get(name)).filter(Boolean);
}

function reshuffle() {
  const names = visibleRecs().map((card) => card.name);
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = names[i];
    names[i] = names[j];
    names[j] = tmp;
  }
  order = names;
  index = 0;
}

function tierLabel(tier) {
  if (tier === "top") return "Top pick";
  if (tier === "strong") return "Strong";
  return "Worth a look";
}

function paintTier(el, card) {
  if (!el) return;
  const tier = card.tier || (card.rank <= 15 ? "top" : card.rank <= 40 ? "strong" : "look");
  el.hidden = false;
  el.className = "recs-tier recs-tier-" + (tier === "look" ? "look" : tier);
  el.textContent = tierLabel(tier);
}

function featuredById(id) {
  return featuredDecks.find((deck) => String(deck.id) === String(id)) || null;
}

function renderFeaturedPicker() {
  const wrap = $("recs-featured-pick");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (const deck of featuredDecks) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.textContent = deck.short_name || deck.commander;
    btn.addEventListener("click", () => {
      featured = deck;
      featuredIndex = 0;
      const url = $("recs-url");
      if (url) url.value = deck.url || "";
      showFeatured();
    });
    wrap.appendChild(btn);
  }
}

function showFeatured() {
  const box = $("recs-featured");
  if (!box) return;
  if (!featured || !(featured.recs || []).length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const cards = featured.recs;
  if (featuredIndex < 0) featuredIndex = cards.length - 1;
  if (featuredIndex >= cards.length) featuredIndex = 0;
  const card = cards[featuredIndex];
  const plan = $("recs-featured-plan");
  if (plan) {
    plan.textContent = (featured.commander || featured.name) + " — Bracket " + featured.bracket + (featured.bracket_note ? " (" + featured.bracket_note + ")" : "") + ". " + (featured.plan || "") + " Judgment, not test-proven.";
  }
  const label = $("recs-featured-label");
  if (label) label.textContent = "Featured list (" + cards.length + ")";
  const art = $("recs-feat-art");
  const frame = $("recs-feat-frame");
  if (art) {
    art.hidden = false;
    art.alt = card.name;
    if (art.getAttribute("src") !== card.image_url) {
      if (frame) frame.classList.add("loading");
      art.onload = () => frame && frame.classList.remove("loading");
      art.onerror = () => frame && frame.classList.remove("loading");
      art.src = card.image_url;
    }
  }
  const meta = $("recs-feat-meta");
  if (meta) meta.hidden = false;
  $("recs-feat-counter").textContent = (featuredIndex + 1) + " / " + cards.length;
  paintTier($("recs-feat-tier"), card);
  const check = $("recs-feat-check");
  if (check) {
    const bits = [];
    if (card.hand_checked) bits.push("Hand-checked");
    if (card.extra_confident) bits.push("Extra confident");
    check.hidden = !bits.length;
    check.textContent = bits.join(" · ");
  }
  $("recs-feat-name").textContent = card.name;
  $("recs-feat-role").textContent = card.role || "";
  $("recs-feat-reason").textContent = card.reason || "";
  $("recs-feat-judge").textContent = "Judgment, not test-proven.";
  $("recs-feat-price").textContent = priceLine(card);
  const cut = $("recs-feat-cut");
  if (card.suggested_cut) {
    cut.hidden = false;
    cut.textContent = "Possible cut: " + card.suggested_cut + (card.cut_reason ? " — " + card.cut_reason : "") + ".";
  } else cut.hidden = true;
  const link = $("recs-feat-scry");
  link.href = card.scryfall_uri;
  link.textContent = "View on Scryfall";
}

function priceLine(card) {
  if (!window.MTGRandom) {
    return card.price_usd == null ? "No price listed." : "$" + Number(card.price_usd).toFixed(2) + " (Scryfall)";
  }
  const priced = window.MTGRandom.priceOf({ name: card.name, prices: { usd: card.price_usd == null ? null : String(card.price_usd) } });
  if (priced.amount == null) return "No price listed.";
  const money = window.MTGRandom.money(priced.amount);
  if (priced.source === "ck") return money + " Card Kingdom";
  return money + " Scryfall (no Card Kingdom price)";
}

function showCard() {
  const cards = sequence();
  const frame = $("recs-frame");
  const art = $("recs-art");
  const empty = $("recs-empty");
  const meta = $("recs-meta");
  if (!cards.length) {
    if (empty) {
      empty.hidden = false;
      empty.textContent = result ? "Nothing in this role under the current price cap." : "Paste a deck to see recommendations.";
    }
    if (art) art.hidden = true;
    if (meta) meta.hidden = true;
    if ($("recs-counter")) $("recs-counter").textContent = "0 / 0";
    return;
  }
  if (index < 0) index = cards.length - 1;
  if (index >= cards.length) index = 0;
  const card = cards[index];
  if (empty) empty.hidden = true;
  if (meta) meta.hidden = false;
  if (art) {
    art.hidden = false;
    art.alt = card.name;
    if (art.getAttribute("src") !== card.image_url) {
      frame.classList.add("loading");
      art.onload = () => frame.classList.remove("loading");
      art.onerror = () => frame.classList.remove("loading");
      art.src = card.image_url;
    }
  }
  $("recs-counter").textContent = (index + 1) + " / " + cards.length;
  paintTier($("recs-tier"), card);
  $("recs-name").textContent = card.name;
  const roles = (card.roles && card.roles.length ? card.roles : [card.primary_role]).map(labelRole);
  $("recs-role").textContent = roles.join(" · ");
  $("recs-reason").textContent = card.reason;
  $("recs-judge").textContent = "Judgment, not test-proven.";
  $("recs-price").textContent = priceLine(card);
  const link = $("recs-scry");
  link.href = card.scryfall_uri;
  link.textContent = "View on Scryfall";
  const cut = $("recs-cut");
  if (card.suggested_cut) {
    cut.hidden = false;
    cut.textContent = "Possible cut: " + card.suggested_cut + ".";
  } else cut.hidden = true;
  const warn = $("recs-warn");
  warn.textContent = (card.warnings || []).join(" ");
  warn.hidden = !warn.textContent;
  const gc = $("recs-gc");
  gc.hidden = !card.is_game_changer;
  gc.textContent = "Game Changer";
  const btn = $("recs-add");
  if (btn && window.MTGRandom) {
    const qty = window.MTGRandom.qtyOf(card.name);
    btn.dataset.name = card.name;
    btn.classList.toggle("added", qty > 0);
    btn.textContent = qty ? "In my list · +1" : "+ Add to my list";
  }
}

function labelRole(role) {
  const map = {
    ramp: "Ramp", draw: "Draw", removal: "Removal", counterspell: "Counterspell",
    protection: "Protection", copy: "Copy", wincon: "Finisher", tutor: "Tutor",
    land: "Land", wipe: "Wipe", recursion: "Recursion", other: "Other",
    storm: "Storm", token_maker: "Tokens", payoff: "Payoff", voltron_wincon: "Voltron", blink: "Blink",
  };
  return map[role] || role;
}

function renderSummary() {
  const box = $("recs-summary");
  if (!box || !result) return;
  if (result.error) {
    box.hidden = false;
    box.textContent = result.error;
    return;
  }
  const deck = result.deck;
  const lines = [];
  lines.push(deck.name + " — " + deck.commanders.join(" + ") + ".");
  lines.push(deck.plan || "");
  const counts = deck.primary_counts || {};
  const order = ["land", "removal", "ramp", "draw", "protection", "copy", "tutor", "counterspell", "wincon", "other"];
  const bits = order.filter((role) => counts[role]).map((role) => labelRole(role) + " " + counts[role]);
  lines.push("Role counts: " + (bits.join(", ") || "none") + ".");
  lines.push("Game Changers in the deck: " + deck.game_changers_in_deck + (deck.game_changers && deck.game_changers.length ? " (" + deck.game_changers.join(", ") + ")" : "") + ". Playing this list as Bracket " + deck.bracket_assumed + " (detected " + deck.bracket_detected + ").");
  if (deck.bracket_reason) lines.push(deck.bracket_reason);
  if (deck.sideboard && deck.sideboard.length) lines.push("Sideboard, left out of the 100: " + deck.sideboard.join(", ") + ".");
  if (deck.fast_mana && deck.fast_mana.length) lines.push("Fast mana already in the deck: " + deck.fast_mana.join(", ") + ".");
  if (deck.scryfall_flag_disagrees && deck.scryfall_flag_disagrees.length) {
    lines.push("Scryfall's game_changer flag disagrees with the Dec 14 list for: " + deck.scryfall_flag_disagrees.join(", ") + ". The Dec 14 list is what this page uses.");
  }
  if (deck.maybeboard && deck.maybeboard.length) {
    lines.push("Already in your maybeboard, so not recommended: " + deck.maybeboard.join(", ") + ".");
  }
  if (deck.unmatched_cards && deck.unmatched_cards.length) {
    lines.push("Not in the card snapshot, so they were not tagged: " + deck.unmatched_cards.join(", ") + ".");
  }
  const src = [];
  src.push("The deck was read from the text you pasted. Archidekt only lets its own site read a deck, so a link alone cannot be loaded here.");
  if (result.sources.edhrec) {
    src.push("EDHREC numbers are a saved snapshot of this commander (" + result.sources.edhrec.total_decks + " decks, " + result.sources.edhrec.fetched_at.slice(0, 10) + "). The page does not call EDHREC live, because those requests have come back forbidden.");
  } else {
    src.push("No saved EDHREC page for this commander. EDHREC blocks browser requests, so synergy numbers are left out and the other scores carry that weight. Nothing was invented in their place.");
  }
  src.push("Two-card combos come from a Commander Spellbook snapshot shipped with the site. The live combo site is blocked in the browser, so a combo it never published is not caught.");
  src.push("Every suggestion is judgment, not test-proven.");
  box.hidden = false;
  box.innerHTML = "";
  const p1 = document.createElement("p");
  p1.textContent = lines.filter(Boolean).join(" ");
  const p2 = document.createElement("p");
  p2.textContent = src.join(" ");
  box.appendChild(p1);
  box.appendChild(p2);
  renderRoles();
  renderSide("recs-swaps", "Swap for one of your Game Changers", result.gc_swaps, (row) => row.name + " — " + row.reason);
  renderSide("recs-excluded", "Would break this bracket", result.excluded_by_bracket_check, (row) => row.name + " — " + row.reasons.join(" "));
  renderCuts();
}

function renderRoles() {
  const wrap = $("recs-roles");
  if (!wrap || !result) return;
  const counts = {};
  for (const card of result.recommendations) {
    const key = card.primary_role || "other";
    counts[key] = (counts[key] || 0) + 1;
  }
  wrap.innerHTML = "";
  const roles = ["all"].concat(Object.keys(counts).sort());
  if (!counts[role] && role !== "all") role = "all";
  for (const key of roles) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.setAttribute("aria-pressed", String(key === role));
    btn.textContent = key === "all" ? "All " + result.recommendations.length : labelRole(key) + " " + counts[key];
    btn.addEventListener("click", () => {
      role = key;
      index = 0;
      if (shuffled) reshuffle();
      renderRoles();
      showCard();
    });
    wrap.appendChild(btn);
  }
}

function renderCuts() {
  const el = $("recs-cuts");
  if (!el || !result) return;
  const rows = result.cut_candidates || [];
  el.innerHTML = "";
  el.hidden = false;
  const h = document.createElement("span");
  h.className = "lbl";
  h.textContent = rows.length ? "Possible cuts (" + rows.length + ")" : "Possible cuts";
  el.appendChild(h);
  if (!rows.length) {
    const p = document.createElement("p");
    p.textContent = result.cut_note || "No cut stands out.";
    el.appendChild(p);
    return;
  }
  const list = document.createElement("ul");
  list.className = "recs-side";
  for (const row of rows) {
    const li = document.createElement("li");
    li.textContent = row.name + " — " + row.reason;
    list.appendChild(li);
  }
  el.appendChild(list);
}

function renderSide(id, title, rows, line) {
  const el = $(id);
  if (!el) return;
  el.innerHTML = "";
  if (!rows || !rows.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const h = document.createElement("span");
  h.className = "lbl";
  h.textContent = title + " (" + rows.length + ")";
  const list = document.createElement("ul");
  list.className = "recs-side";
  for (const row of rows) {
    const li = document.createElement("li");
    li.textContent = line(row);
    list.appendChild(li);
  }
  el.appendChild(h);
  el.appendChild(list);
}

function clearEngineResult(message, kind) {
  result = null;
  index = 0;
  order = [];
  setStatus(message, kind);
  showCard();
  const box = $("recs-summary");
  if (box) {
    box.hidden = true;
    box.textContent = "";
  }
  for (const id of ["recs-swaps", "recs-excluded", "recs-cuts"]) {
    const el = $(id);
    if (!el) continue;
    el.hidden = true;
    el.innerHTML = "";
  }
}

async function run() {
  await loadDb();
  if (!db) return;
  const text = $("recs-paste").value;
  const parsed = parseDeckText(text);
  if (!parsed.commanders.length) {
    const url = ($("recs-url").value || text || "").trim();
    const message = /archidekt\.com\/decks\/\d+/.test(url)
      ? "Archidekt does not let other websites read a deck. On the deck page, use Export and paste the text below."
      : "Mark the commander with a Commander heading, or put *CMDR* on that line.";
    clearEngineResult(message, "empty");
    return;
  }
  const idMatch = ($("recs-url").value || "").match(/decks\/(\d+)/);
  setStatus("Scoring…");
  const edhrec = await edhrecFor(parsed.commanders.map((row) => row.name));
  const local = indexData({
    cards: db.cards,
    combos: [],
    edhrec,
    gameChangers: { cards: [] },
    fastMana: { cards: [] },
    banned: { cards: [] },
    meta: db.meta,
  });
  // Reuse the already indexed combo and bracket tables; only swap the EDHREC map.
  db.edhrec = edhrec;
  db.edhBy = local.edhBy;
  const keepers = $("recs-keepers").value.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean);
  lastDeck = {
    id: idMatch ? idMatch[1] : "",
    name: $("recs-title") ? $("recs-title").value : "",
    url: idMatch ? "https://archidekt.com/decks/" + idMatch[1] : "",
    commanders: parsed.commanders.map((row) => row.name),
    cards: parsed.cards,
    maybeboard: (parsed.maybeboard || []).map((row) => row.name),
    sideboard: (parsed.sideboard || []).map((row) => row.name),
  };
  const matched = featuredById(lastDeck.id);
  if (matched) {
    featured = matched;
    featuredIndex = 0;
    showFeatured();
  }
  const bracket = bracketLocked ? bracketPick : undefined;
  const scored = recommend(lastDeck, db, { bracket, top: 120, cuts: 5, keepers });
  if (scored.error) {
    clearEngineResult(scored.error, "error");
    return;
  }
  result = scored;
  if (!bracketLocked) {
    document.querySelectorAll("#recs-bracket button").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.bracket) === result.deck.bracket_detected));
    });
  }
  role = "all";
  index = 0;
  if (shuffled) reshuffle();
  else order = [];
  setStatus(result.recommendations.length + " cards. Use Previous and Next, swipe the card, or the arrow keys.");
  renderSummary();
  showCard();
}

function step(delta) {
  const cards = sequence();
  if (!cards.length) return;
  index = (index + delta + cards.length) % cards.length;
  showCard();
}

function wire() {
  const go = $("recs-go");
  if (!go) return;
  go.addEventListener("click", () => run());
  $("recs-prev").addEventListener("click", () => step(-1));
  $("recs-next").addEventListener("click", () => step(1));
  const featPrev = $("recs-feat-prev");
  const featNext = $("recs-feat-next");
  if (featPrev) featPrev.addEventListener("click", () => { featuredIndex -= 1; showFeatured(); });
  if (featNext) featNext.addEventListener("click", () => { featuredIndex += 1; showFeatured(); });
  const featFrame = $("recs-feat-frame");
  if (featFrame) {
    let featX = 0;
    featFrame.addEventListener("touchstart", (ev) => { featX = ev.changedTouches[0].clientX; }, { passive: true });
    featFrame.addEventListener("touchend", (ev) => {
      const dx = ev.changedTouches[0].clientX - featX;
      if (Math.abs(dx) < 40) return;
      featuredIndex += dx < 0 ? 1 : -1;
      showFeatured();
    }, { passive: true });
  }
  $("recs-add").addEventListener("click", () => {
    const cards = sequence();
    const card = cards[index];
    if (!card || !window.MTGRandom) return;
    window.MTGRandom.addToList(card.name);
    showCard();
  });
  $("recs-shuffle").addEventListener("click", () => {
    shuffled = !shuffled;
    $("recs-shuffle").setAttribute("aria-pressed", String(shuffled));
    if (shuffled) reshuffle();
    else index = 0;
    showCard();
  });
  $("recs-paste").addEventListener("input", () => { bracketLocked = false; });
  document.querySelectorAll("#recs-bracket button").forEach((btn) => {
    btn.addEventListener("click", () => {
      bracketLocked = true;
      bracketPick = Number(btn.dataset.bracket);
      document.querySelectorAll("#recs-bracket button").forEach((other) => {
        other.setAttribute("aria-pressed", String(other === btn));
      });
      if (lastDeck || ($("recs-paste").value || "").trim()) run();
    });
  });
  const frame = $("recs-frame");
  let startX = 0;
  frame.addEventListener("touchstart", (ev) => {
    startX = ev.changedTouches[0].clientX;
  }, { passive: true });
  frame.addEventListener("touchend", (ev) => {
    const dx = ev.changedTouches[0].clientX - startX;
    if (Math.abs(dx) < 40) return;
    step(dx < 0 ? 1 : -1);
  }, { passive: true });
  document.addEventListener("keydown", (ev) => {
    if (!$("recs-pane") || $("recs-pane").hidden) return;
    const tag = (ev.target && ev.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || ev.target.isContentEditable) return;
    if (ev.key === "ArrowRight") { ev.preventDefault(); step(1); }
    if (ev.key === "ArrowLeft") { ev.preventDefault(); step(-1); }
  });
  document.addEventListener("mtg-max-price", () => {
    index = 0;
    showCard();
  });
  const hint = $("recs-bracket-hint");
  if (hint) hint.textContent = "A quiet list detects as Bracket 1. A tutor or one extra turn stays at 2. Bracket 3 is up to 3 Game Changers and no fast mana. Bracket 4 allows 6 Game Changers and 3 fast mana cards. Past those caps, or with mass land denial, the read is Bracket 5. The buttons override that read. Sol Ring is allowed in all of them.";
}

wire();
loadDb();
