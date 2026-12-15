import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { edhrecCandidates } from "./edhrec.mjs";

const root = new URL("../data/edhrec/", import.meta.url);
const index = JSON.parse(readFileSync(new URL("index.json", root), "utf8"));
const slugs = new Set(Array.isArray(index) ? index : index.commanders.map((row) => row.slug));

const pairs = [
  ["Frodo, Adventurous Hobbit", "Sam, Loyal Attendant"],
  ["Atreus, Impulsive Son", "Kratos, Stoic Father"],
  ["Kraum, Ludevic's Opus", "Tymna the Weaver"],
  ["Thrasios, Triton Hero", "Tymna the Weaver"],
  ["Leonardo, the Balance", "Michelangelo, the Heart"],
  ["Okaun, Eye of Chaos", "Zndrsplt, Eye of Wisdom"],
  ["Rograkh, Son of Rohgahh", "Thrasios, Triton Hero"],
  ["Rograkh, Son of Rohgahh", "Silas Renn, Seeker Adept"],
  ["Ardenn, Intrepid Archaeologist", "Rograkh, Son of Rohgahh"],
];

test("partner decks resolve the pair page before either solo page", () => {
  assert.ok(pairs.length >= 8);
  for (const commanders of pairs) {
    const candidates = edhrecCandidates(commanders);
    const flipped = edhrecCandidates([...commanders].reverse());
    assert.equal(candidates[0], flipped[0], commanders.join(" + "));
    assert.ok(slugs.has(candidates[0]), candidates[0]);
    assert.ok(existsSync(new URL(candidates[0] + ".json", root)), candidates[0]);
    assert.ok(candidates.indexOf(candidates[0]) < candidates.indexOf(edhrecCandidates([commanders[0]])[0]) || !slugs.has(edhrecCandidates([commanders[0]])[0]));
    const page = JSON.parse(readFileSync(new URL(candidates[0] + ".json", root), "utf8"));
    assert.ok(page.cards.length > 100, candidates[0] + " cards " + page.cards.length);
    assert.equal(page.slug, candidates[0]);
  }
});
