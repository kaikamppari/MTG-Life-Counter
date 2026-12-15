import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { indexData, recommend } from "./score.mjs";

const root = new URL("../", import.meta.url);
function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, root), "utf8"));
}
function readGz(path) {
  return JSON.parse(gunzipSync(readFileSync(new URL(path, root))));
}

const db = indexData({
  cards: readGz("data/cards_slim.json.gz"),
  combos: readGz("data/combos_slim.json.gz"),
  edhrec: readJson("data/edhrec/kalamax-the-stormsire.json"),
  gameChangers: readJson("data/game_changers.json"),
  fastMana: readJson("data/fast_mana.json"),
  banned: readJson("data/banned.json"),
  meta: readJson("data/recs-meta.json"),
});
const deck = readJson("data/fixtures/kalamax-28983224.json");
const sampleTop = [
  "Growth Spiral", "Frantic Search", "Harrow", "Counterspell", "Thrill of Possibility", "Opt",
  "Comet Storm", "Holdout Settlement", "Double Vision", "Ral, Storm Conduit", "Soul's Fire",
  "Goblin Electromancer", "Wavebreak Hippocamp", "Entish Restoration", "Brainstorm",
  "Talrand, Sky Summoner", "Manamorphose", "Lightning Bolt", "Rashmi, Eternities Crafter",
  "Stormcatch Mentor", "Primal Amulet // Primal Wellspring", "An Offer You Can't Refuse",
  "Negate", "Thousand-Year Storm", "Guttersnipe",
];

function run(bracket) {
  return recommend(deck, db, { bracket, top: 80, cuts: 10, keepers: [] });
}

const at3 = run(3);

test("Kalamax primary role counts are not inflated", () => {
  const c = at3.deck.primary_counts;
  const sum = Object.values(c).reduce((a, b) => a + b, 0);
  assert.equal(c.land, 34);
  assert.ok(c.ramp <= 14, "ramp " + c.ramp);
  assert.equal(sum, 100);
});

test("Bracket 3 Game Changers are the three named cards", () => {
  assert.equal(at3.deck.bracket_detected, 3);
  assert.equal(at3.deck.game_changers_in_deck, 3);
  assert.deepEqual(at3.deck.game_changers.slice().sort(), ["Cyclonic Rift", "Gifts Ungiven", "Worldly Tutor"]);
});

test("Bracket 3 blocks fast mana and combo cards, and shows Game Changers as swaps", () => {
  const excluded = new Map(at3.excluded_by_bracket_check.map((row) => [row.name, row.reasons.join(" ")]));
  const swaps = new Map((at3.gc_swaps || []).map((row) => [row.name, row.reason]));
  for (const name of ["Mox Amber", "Dramatic Reversal", "Reverberate", "Dualcaster Mage", "Narset's Reversal", "Mystical Tutor"]) {
    assert.equal(at3.recommendations.some((card) => card.name === name), false, name + " was a normal add");
  }
  assert.match(excluded.get("Mox Amber"), /Fast mana/i);
  assert.match(excluded.get("Dramatic Reversal"), /Isochron Scepter/);
  assert.match(excluded.get("Dramatic Reversal"), /Twinning Staff/);
  assert.match(excluded.get("Reverberate"), /Kalamax|Alania/);
  assert.match(excluded.get("Dualcaster Mage"), /Snap/);
  assert.match(excluded.get("Narset's Reversal"), /Twinning Staff/);
  assert.match(swaps.get("Mystical Tutor"), /Swap for one of your Game Changers/);
  assert.match(swaps.get("Mystical Tutor"), /Cyclonic Rift/);
});

test("Fierce Guardianship and Force of Will are blocked only at the Game Changer cap", () => {
  const names = new Set(at3.recommendations.map((card) => card.name));
  assert.equal(names.has("Fierce Guardianship"), false);
  assert.equal(names.has("Force of Will"), false);
  const at4 = run(4);
  const allowed = new Set(at4.recommendations.map((card) => card.name));
  const stillOut = new Set(at4.excluded_by_bracket_check.map((row) => row.name));
  assert.equal(stillOut.has("Fierce Guardianship"), false);
  assert.equal(stillOut.has("Force of Will"), false);
  assert.ok(allowed.has("Fierce Guardianship") || allowed.has("Force of Will") || !stillOut.has("Mystical Tutor"));
});

test("top recommendations overlap the sample list", () => {
  const ours = new Set(at3.recommendations.slice(0, 50).map((card) => card.name));
  const hit = sampleTop.filter((name) => ours.has(name));
  assert.ok(hit.length >= 15, "overlap " + hit.length + ": " + hit.join(", "));
});

test("every recommendation has a specific reason and the judgment label", () => {
  assert.ok(at3.recommendations.length >= 50);
  for (const card of at3.recommendations) {
    assert.ok(card.reason && card.reason.length > 20, card.name);
    assert.equal(card.judgment, "judgment, not test-proven");
    assert.equal(/matches the deck's instants theme/i.test(card.reason), false, card.name + " " + card.reason);
  }
});

test("voltron pump, storm, and false X-burn tags", () => {
  const by = new Map(db.cards.map((card) => [card.n, card]));
  for (const name of ["Bulk Up", "Unleash Fury", "Kessig Wolf Run"]) {
    assert.ok((by.get(name).r || []).includes("voltron_wincon"), name + " roles " + by.get(name).r);
  }
  const warrens = by.get("Empty the Warrens");
  assert.equal((warrens.r || []).includes("copy"), false, warrens.r);
  assert.ok((warrens.r || []).includes("storm") || (warrens.r || []).includes("token_maker"));
  for (const name of ["Fling", "Wheel of Misfortune", "Blood Artist"]) {
    assert.equal((by.get(name).r || []).includes("wincon"), false, name + " roles " + by.get(name).r);
    assert.equal((by.get(name).r || []).includes("voltron_wincon"), false, name);
  }
});

test("Kalamax keepers and Isochron Scepter are not offered as cuts", () => {
  const cuts = new Set(at3.cut_candidates.map((row) => row.name));
  for (const name of ["Test of Priorities", "Signal the Clans", "The Reaver Cleaver", "Kalamax, the Stormsire", "Isochron Scepter"]) {
    assert.equal(cuts.has(name), false, name);
  }
});

test("Aesi gaps give Cyclonic Rift and Rhystic Study a role_fit above 0", () => {
  const aesiDb = indexData({
    cards: db.cards,
    combos: readGz("data/combos_slim.json.gz"),
    edhrec: null,
    gameChangers: readJson("data/game_changers.json"),
    fastMana: readJson("data/fast_mana.json"),
    banned: readJson("data/banned.json"),
    meta: {},
  });
  const aesi = recommend(readJson("data/fixtures/aesi-6669115.json"), aesiDb, { bracket: 3, top: 400 });
  assert.equal(aesi.deck.commanders[0], "Aesi, Tyrant of Gyre Strait");
  assert.equal(aesi.deck.themes[0].label, "landfall");
  for (const name of ["Cyclonic Rift", "Rhystic Study"]) {
    const card = aesi.recommendations.find((row) => row.name === name);
    assert.ok(card, name + " missing");
    assert.ok(card.components.role_fit > 0, name + " role_fit " + card.components.role_fit);
  }
});

test("Teysa's lead theme is sacrifice, not lifegain", () => {
  const teysa = recommend(readJson("data/fixtures/teysa-2743878.json"), db, { bracket: 3, top: 20 });
  const labels = teysa.deck.themes.map((theme) => theme.label);
  assert.equal(labels[0], "sacrifice");
  assert.equal(labels.includes("lifegain"), false, labels.join(", "));
  assert.equal(new Set(labels).size, labels.length);
});
