// role_rules_engine.mjs - reference JS port of archidekt_reader.tag_roles().
// Loads role_rules.json and applies it the same way as the Python engine.
// Usage (browser or node): import { tagRoles } from "./role_rules_engine.mjs";
//   tagRoles(rules, {oracle_text, type_line}, scryfallTags = [], archidektCategories = [])
export function compile(rules) {
  if (rules._compiled) return rules;
  const mk = (p, f) => new RegExp(p, (f || "").replace(/g/g, "") + "g");
  for (const r of rules.text_rules) {
    r._rx = mk(r.pattern, r.flags);
    for (const ex of r.exclude || []) {
      ex._rx = new RegExp(ex.pattern, (ex.flags || "").replace(/g/g, ""));
      if (ex.unless) ex._unless = new RegExp(ex.unless.pattern, (ex.unless.flags || "").replace(/g/g, ""));
    }
  }
  const pp = rules.engine.preprocess.oracle_text;
  rules._strip = new RegExp(pp.strip_pattern, (pp.flags || "").includes("g") ? pp.flags : pp.flags + "g");
  rules._compiled = true;
  return rules;
}
function scope(text, m, s) {
  const start = m.index, end = m.index + m[0].length;
  if (s === "match") return m[0];
  if (s === "head") return text.slice(Math.max(0, start - 40), start);
  if (s === "tail") { const dot = text.indexOf(".", end); const cap = end + 100; return text.slice(start, dot === -1 ? cap : Math.min(dot, cap)); }
  return text;
}
function fires(rule, text) {
  rule._rx.lastIndex = 0;
  let m;
  while ((m = rule._rx.exec(text)) !== null) {
    if (m[0].length === 0) rule._rx.lastIndex++;
    const rejected = (rule.exclude || []).some(ex => { const s = scope(text, m, ex.scope); return ex._rx.test(s) && !(ex._unless && ex._unless.test(s)); });
    if (!rejected) return true;
  }
  return false;
}
export function tagRoles(rules, card, tags = [], categories = [], comboWin = false) {
  compile(rules);
  const tl = card.type_line || "";
  const parts = tl.split(" // ");
  const fields = { oracle_text: (card.oracle_text || "").replace(rules._strip, ""), type_line: tl,
                   front_type_line: parts[0], back_type_line: parts.length > 1 ? parts[1] : "" };
  const nonlandFront = !parts[0].includes("Land");
  const ev = {}; const firedIds = new Set();
  const add = (role, src) => (ev[role] ||= []).push(src);
  for (const r of rules.text_rules) {
    if (r.when === "nonland_front" && !nonlandFront) continue;
    if (fires(r, fields[r.field])) { firedIds.add(r.id); add(r.role, "O:" + r.id); }
  }
  const tset = new Set(tags);
  for (const r of rules.tag_rules) {
    if (r.when === "nonland_front" && !nonlandFront) continue;
    let hits = new Set((r.tags || []).filter(t => tset.has(t)));
    for (const t of tset) if ((r.prefixes || []).some(p => t.startsWith(p))) hits.add(t);
    for (const t of r.exclude_tags || []) hits.delete(t);
    hits = [...hits].filter(t => !(r.exclude_prefixes || []).some(p => t.startsWith(p))).sort();
    for (const t of hits) add(r.role, "T:" + t);
  }
  const never = new Set(rules.engine.category_never_gives);
  const catRoles = [];
  for (const c of categories) { const role = rules.category_map[c.trim().toLowerCase()]; if (role && !never.has(role)) { catRoles.push(role); add(role, "A:" + c); } }
  const firedTO = new Set(Object.entries(ev).filter(([, s]) => s.some(x => !x.startsWith("A:"))).map(([r]) => r));
  const flags = []; let primary;
  if (firedIds.has("land-front")) primary = "land";
  else {
    const first = categories.length ? rules.category_map[categories[0].trim().toLowerCase()] : undefined;
    if (first && firedTO.has(first) && first !== "land") primary = first;
    if (!primary) primary = rules.priority.find(r => firedTO.has(r));
    if (!primary && catRoles.length) { primary = catRoles[0]; flags.push("role_from_category_only"); }
    if (!primary) primary = "other";
    if (firedIds.has("land-back")) flags.push("mdfc_land");
  }
  const roles = ["land", ...rules.priority].filter(r => ev[r]);
  return { role: primary, roles: roles.length ? roles : ["other"], role_evidence: ev, role_flags: flags, combo_win_piece: !!comboWin };
}
