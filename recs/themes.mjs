/**
 * Jeff's theme detector. Commander text is 60% of the score, the deck is 40%.
 * A theme with no commander match fires only when 0.8 * deck score is at least 0.5.
 */
export function prepareThemes(raw) {
  const themes = raw.themes.map((theme) => ({
    ...theme,
    commander_signals: (theme.commander_signals || []).map((sig) => ({ ...sig })),
    deck_signals: (theme.deck_signals || []).map((sig) => ({ ...sig })),
    negative_signals: (theme.negative_signals || []).map((sig) => ({ ...sig })),
    queries: theme.queries || [],
  }));
  for (const theme of themes) {
    if (theme.id === "aristocrats_sacrifice") {
      const sig = theme.commander_signals[0];
      if (sig && !sig.regex.includes("dying")) sig.regex += "|creature dying|\\bdying\\b";
    }
    if (theme.id === "blink") {
      theme.commander_signals = theme.commander_signals.filter((sig) => !/additional time/.test(sig.regex));
      theme.deck_signals = theme.deck_signals.filter((sig) => !/additional time/.test(sig.pattern || ""));
      for (const sig of theme.commander_signals) {
        if (sig.regex.startsWith("exile")) sig.regex = "exile [^.]*\\b(?:creature|permanent)s?[\\s\\S]{0,200}?\\breturns? (?:it|that card|those cards|them) to the battlefield";
      }
    }
    if (theme.id === "tribal") {
      for (const sig of theme.commander_signals) {
        if (sig.capture_as === "TYPE") sig.regex = "\\b(other )?([A-Z][a-z]+?)s? (you control|spells?)\\b";
      }
    }
    compile(theme);
  }
  return themes;
}

function compile(theme) {
  for (const sig of theme.commander_signals) {
    sig._rx = new RegExp(sig.regex, sig.case_sensitive ? "" : "i");
  }
  for (const sig of theme.deck_signals) {
    if (sig.dynamic) continue;
    if (sig.type === "keyword") sig._words = String(sig.pattern || "").split("|").map((word) => word.toLowerCase());
    else sig._rx = new RegExp(sig.pattern, "i");
  }
  for (const sig of theme.negative_signals) {
    if (!sig.pattern || sig.type === "note") continue;
    sig._rx = new RegExp(sig.pattern, "i");
  }
  theme._queries = theme.queries.map((query) => compileQuery(query.q));
}

function strictQuery(q, text, typeLine) {
  const phrases = [...String(q).matchAll(/o:"([^"]{12,})"/gi)].map((match) => match[1].toLowerCase());
  const types = [...String(q).matchAll(/(?:^|[\s(])t:([a-z]+)/gi)].map((match) => match[1].toLowerCase());
  const broad = new Set(["creature", "instant", "sorcery", "artifact", "enchantment", "land", "permanent"]);
  if (!phrases.length && types.every((word) => broad.has(word))) return false;
  if (!phrases.length && !types.length) return false;
  const tl = String(typeLine || "");
  if (phrases.some((phrase) => !text.toLowerCase().includes(phrase))) return false;
  if (types.length && !types.every((word) => new RegExp("\\b" + word + "\\b", "i").test(tl))) return false;
  return phrases.length > 0 || types.length > 0;
}

function compileQuery(q) {
  const src = String(q || "");
  const quoted = [...src.matchAll(/o:"([^"]{8,})"/gi)].map((match) => match[1].toLowerCase());
  const types = [...src.matchAll(/(?:^|[\s(])t:([a-z]+)/gi)].map((match) => match[1].toLowerCase());
  const keywords = [...src.matchAll(/kw:([a-z0-9]+)/gi)].map((match) => match[1].toLowerCase());
  const orMode = /\bOR\b/.test(src);
  return function queryHits(text, typeLine, kws) {
    const checks = [];
    for (const phrase of quoted) checks.push(text.toLowerCase().includes(phrase));
    for (const word of types) checks.push(new RegExp("\\b" + word + "\\b", "i").test(typeLine));
    for (const word of keywords) checks.push(kws.some((kw) => kw.toLowerCase() === word));
    if (!checks.length) return false;
    return orMode ? checks.some(Boolean) : checks.every(Boolean);
  };
}

function signalHits(sig, text, typeLine, kws) {
  if (sig.type === "keyword") return kws.some((word) => sig._words.includes(String(word).toLowerCase()));
  if (sig.type === "type_line") return sig._rx.test(typeLine || "");
  if (sig.type === "oracle_regex") return sig._rx.test(text || "");
  return false;
}

function fieldText(sig, oracle, typeLine, keywords) {
  if (sig.field === "type_line") return typeLine || "";
  if (sig.field === "keywords") return (keywords || []).join(" ");
  return oracle || "";
}

export function cardThemeIds(card, themes) {
  const text = card.oracle_text || "";
  const typeLine = card.type_line || "";
  const kws = card.keywords || [];
  const ids = [];
  for (const theme of themes) {
    if (theme.id === "tribal") continue;
    let hit = false;
    for (const sig of theme.deck_signals) {
      if (sig.dynamic) continue;
      if (signalHits(sig, text, typeLine, kws)) { hit = true; break; }
    }
    // Payoff and enabler queries are the Scryfall form of these signals.
    // OR/AND mixes were tagging every artifact, so only a quoted phrase of
    // 12+ characters or an exact type word is used, and every such term must match.
    if (!hit) {
      for (const query of theme.queries || []) {
        if (strictQuery(query.q, text, typeLine)) { hit = true; break; }
      }
    }
    if (hit) ids.push(theme.id);
  }
  return ids;
}

function clamp(n) {
  return Math.max(0, Math.min(1, n));
}

function singularType(word, catalog) {
  if (!word) return "";
  if (catalog.has(word)) return word;
  if (word.endsWith("s") && catalog.has(word.slice(0, -1))) return word.slice(0, -1);
  return "";
}

function captureTribal(theme, oracle, catalog) {
  for (const sig of theme.commander_signals) {
    if (sig.capture_as !== "TYPE") continue;
    const match = sig._rx.exec(oracle);
    sig._rx.lastIndex = 0;
    if (!match) continue;
    const raw = match[2] || "";
    const type = singularType(raw, catalog) || singularType(raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase(), catalog);
    if (type) return type;
  }
  return "";
}

export function detectThemes(commander, deckCards, themes, creatureTypes) {
  const oracle = commander.ot || commander.oracle_text || "";
  const typeLine = commander.t || commander.type_line || "";
  const keywords = commander.kw || commander.keywords || [];
  const catalog = creatureTypes instanceof Set ? creatureTypes : new Set(creatureTypes || []);
  const nonland = deckCards.filter((card) => !/\bLand\b/.test(String(card.t || card.type_line || "").split(" // ")[0]));
  const tribalTheme = themes.find((theme) => theme.id === "tribal");
  const tribalType = tribalTheme ? captureTribal(tribalTheme, oracle, catalog) : "";
  const fired = [];
  for (const theme of themes) {
    let cmd = 1;
    let cmdHits = 0;
    for (const sig of theme.commander_signals) {
      if (sig._rx.test(fieldText(sig, oracle, typeLine, keywords))) {
        cmd *= (1 - (sig.weight || 0));
        cmdHits += 1;
      }
      sig._rx.lastIndex = 0;
    }
    const commanderScore = cmdHits ? 1 - cmd : 0;
    const signals = theme.deck_signals.filter((sig) => !sig.dynamic);
    const primary = signals.reduce((best, sig) => ((sig.weight || 0) > (best.weight || 0) ? sig : best), signals[0]);
    const tagged = nonland.filter((card) => (card.th || []).includes(theme.id)).length;
    const threshold = (primary && primary.threshold_est) || 1;
    let strength = tagged / threshold;
    if (threshold >= 5) strength = clamp((tagged - 0.4 * threshold) / (0.6 * threshold));
    let deckScore = Math.min(1, Math.max(0, strength));
    if (theme.id === "tribal" && tribalType) {
      const count = nonland.filter((card) => (card.s || []).includes(tribalType)).length;
      deckScore = Math.max(deckScore, Math.min(1, count / 12));
    }
    let penalty = 0;
    for (const sig of theme.negative_signals) {
      if (!sig._rx || sig.type === "note") continue;
      if (sig._rx.test(oracle)) penalty += sig.penalty || 0;
    }
    const matched = commanderScore >= 0.30;
    const final = matched
      ? clamp(0.6 * commanderScore + 0.4 * deckScore - penalty)
      : Math.max(0, 0.8 * deckScore - penalty);
    const cutoff = matched ? 0.45 : 0.50;
    if (final >= cutoff) {
      fired.push({ id: theme.id, name: theme.name, weight: Math.round(final * 100) / 100, depth: tagged / threshold });
    }
  }
  const dragon = /^dragons?$/i.test(tribalType);
  if (dragon) {
    const tribal = fired.find((theme) => theme.id === "tribal");
    if (tribal) {
      const existing = fired.find((theme) => theme.id === "dragons");
      if (existing) existing.weight = Math.max(existing.weight, tribal.weight);
      else fired.push({ id: "dragons", name: "Dragons", weight: tribal.weight });
      fired.splice(fired.indexOf(tribal), 1);
    }
  }
  const seen = new Set();
  const unique = [];
  fired.sort((a, b) => (b.weight - a.weight) || ((b.depth || 0) - (a.depth || 0)));
  for (const theme of fired) {
    if (seen.has(theme.id)) continue;
    seen.add(theme.id);
    unique.push(theme);
  }
  return { themes: unique, tribalType: dragon ? "Dragon" : tribalType };
}

export function matchesFiredTheme(card, fired, tribalType) {
  const ids = new Set(card.th || []);
  const hits = [];
  for (const theme of fired) {
    if (ids.has(theme.id)) hits.push(theme);
    else if (theme.id === "dragons" && (card.s || []).includes("Dragon")) hits.push(theme);
    else if (theme.id === "voltron_equipment_auras" && /Equipment|\bAura\b/.test(card.t || "")) hits.push(theme);
    else if (theme.id === "tribal" && tribalType && (card.s || []).includes(tribalType)) hits.push(theme);
  }
  if (/Equipment|\bAura\b/.test(card.t || "") && !ids.has("graveyard_reanimator") && !ids.has("blink")) {
    const voltron = hits.find((theme) => theme.id === "voltron_equipment_auras");
    if (voltron) return voltron;
  }
  if (ids.has("blink")) {
    const blink = fired.find((theme) => theme.id === "blink") || hits.find((theme) => theme.id === "blink");
    if (blink) return blink;
    const noisy = new Set(["proliferate", "graveyard_reanimator", "self_mill", "plus_one_counters"]);
    const rest = hits.filter((theme) => !noisy.has(theme.id));
    if (rest.length) return rest[0];
    return { id: "blink", name: "Blink / Flicker / ETB", weight: 0.5 };
  }
  return hits[0] || null;
}
