/**
 * Dave's trap rules, with the uploaded fixes applied.
 * Traps only demote or block candidate recommendations. They never suggest cuts.
 * Keepers, including Kalamax's keepers, are never trapped.
 */

function cmp(n, op, value) {
  if (op === ">=") return n >= value;
  if (op === "<=") return n <= value;
  if (op === ">") return n > value;
  if (op === "<") return n < value;
  if (op === "==") return n === value;
  return false;
}

export function prepareTraps(raw) {
  if (!raw || !raw.rules) return null;
  const sets = {};
  for (const [id, names] of Object.entries(raw.sets || {})) sets[id] = new Set(names);
  return {
    rules: raw.rules,
    hits: raw.hits || {},
    modal: raw.modal || {},
    lords: raw.lords || {},
    changelings: new Set(raw.changelings || []),
    sets,
    etb_stoppers: new Set(raw.etb_stoppers || []),
    humility: new Set(raw.humility || []),
    token_types: raw.token_types || {},
  };
}

function countSet(set, names) {
  if (!set || !names) return 0;
  let n = 0;
  for (const name of names) if (set.has(name)) n += 1;
  return n;
}

function clauseOk(clause, index, ctx, subtype) {
  if (!clause) return true;
  if (clause.kind === "metric") return cmp(ctx.metrics[clause.metric] || 0, clause.op, clause.value);
  if (clause.kind === "count") {
    const names = clause.scope === "commander" ? ctx.commanderNames : ctx.deckNames;
    return cmp(countSet(index.sets[clause.set], names), clause.op, clause.value);
  }
  if (clause.kind === "template") {
    const map = clause.scope === "commander" ? ctx.commanderSubtypes : ctx.deckSubtypes;
    const extra = (ctx.changelingCount && ctx.changelingCount[clause.scope]) || 0;
    return cmp((map.get(subtype) || 0) + extra, clause.op, clause.value);
  }
  return false;
}

function whenOk(when, index, ctx, subtype) {
  if (!when) return true;
  const all = (when.all || []).every((clause) => clauseOk(clause, index, ctx, subtype));
  const any = !when.any || when.any.some((clause) => clauseOk(clause, index, ctx, subtype));
  return all && any;
}

export function evaluateTraps(index, card, ctx) {
  const empty = { factor: 1, block: [], warnings: [] };
  if (!index || !card || !ctx) return empty;
  const key = ctx.norm(card.n);
  const face = ctx.norm(ctx.front(card.n));
  if (ctx.keepers && (ctx.keepers.has(key) || ctx.keepers.has(face))) return empty;
  let penalty = 0;
  const block = [];
  const warnings = [];
  const seen = new Set();
  for (const rule of index.rules) {
    const ids = new Set([...(index.hits[key] || []), ...(index.hits[face] || [])]);
    const modalIds = new Set([...(index.modal[key] || []), ...(index.modal[face] || [])]);
    const lordSubs = index.lords[key] || index.lords[face] || null;
    if (rule.kind === "self_subtype_lord") {
      if (!lordSubs || !lordSubs.length) continue;
      const subtype = lordSubs[0];
      if (!whenOk(rule.when, index, ctx, subtype)) continue;
    } else if (modalIds.has(rule.id)) {
      if (!whenOk(rule.when, index, ctx)) continue;
      if (!seen.has(rule.id)) {
        seen.add(rule.id);
        warnings.push("Modal wipe: you choose the modes, so this is not treated as a forced wipe. " + rule.reason);
      }
      continue;
    } else if (!ids.has(rule.id)) {
      continue;
    } else if (!whenOk(rule.when, index, ctx)) {
      continue;
    }
    if (seen.has(rule.id)) continue;
    seen.add(rule.id);
    if (rule.action === "block") block.push(rule.reason);
    else penalty += rule.weight || 0;
  }
  if (ctx.blinkOrTokens && index.etb_stoppers && (index.etb_stoppers.has(key) || index.etb_stoppers.has(face))) {
    block.push("Stops enter-the-battlefield and token triggers, which this deck is built on.");
  }
  if (ctx.creatureHeavy && index.humility && (index.humility.has(key) || index.humility.has(face))) {
    block.push("Removes abilities from every creature in a creature-heavy deck.");
  }
  const tokenTypes = index.token_types && (index.token_types[key] || index.token_types[face]);
  if (ctx.tribal && tokenTypes && tokenTypes.length && !tokenTypes.some((type) => type.toLowerCase() === String(ctx.tribal).toLowerCase())) {
    penalty += -0.55;
    warnings.push("Makes " + tokenTypes.join(" and ") + " tokens, off-plan in a " + ctx.tribal + " deck.");
  }
  if (penalty < -1) penalty = -1;
  return { factor: block.length ? 0 : Math.max(0, 1 + penalty), block, warnings };
}
