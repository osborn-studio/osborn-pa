// Deterministic 110-point article quality engine (8 atomic dimensions).
// Pure functions, zero network, zero execution of article content.
import { readFileSync } from "node:fs";

export function loadConfig(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`config unreadable: ${path}: ${e.message}`);
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (e) {
    throw new Error(`config is not valid JSON: ${path}: ${e.message}`);
  }
  const v = validateConfig(cfg);
  if (!v.ok) throw new Error(`config invalid: ${v.errors.join("; ")}`);
  return cfg;
}

export function validateConfig(cfg) {
  const errors = [];
  const fail = (m) => errors.push(m);
  if (!cfg || typeof cfg !== "object") return { ok: false, errors: ["config must be an object"] };
  if (typeof cfg.config_version !== "string" || !cfg.config_version) fail("config_version missing");
  if (cfg.max_score !== 110) fail("max_score must be 110");
  const fr = cfg.fast_reject;
  if (!fr || typeof fr.min_body_length !== "number" || !Array.isArray(fr.title_blacklist) || fr.title_blacklist.length === 0)
    fail("fast_reject requires numeric min_body_length and non-empty title_blacklist");
  const lv = cfg.thresholds?.levels;
  if (!lv || typeof lv.S !== "number" || typeof lv.A !== "number" || typeof lv.B !== "number")
    fail("thresholds.levels must define numeric S/A/B");
  else if (!(cfg.max_score >= lv.S && lv.S > lv.A && lv.A > lv.B && lv.B >= 0))
    fail("thresholds.levels must descend within max_score: S > A > B >= 0");
  const d = cfg.dimensions;
  const dims = ["depth", "data_indicators", "domain_terms", "citations", "headings", "lists", "conclusion", "research_value"];
  if (!d) fail("dimensions missing");
  else {
    for (const k of dims) if (!d[k]) fail(`dimensions.${k} missing`);
    if (dims.every((k) => typeof d[k]?.max === "number") &&
        dims.reduce((sum, k) => sum + d[k].max, 0) !== cfg.max_score)
      fail("dimension maxima must sum to max_score");
    for (const k of ["data_indicators", "domain_terms", "headings", "lists"]) {
      if (d[k] && !Array.isArray(d[k]?.ladder)) fail(`dimensions.${k}.ladder must be an array`);
    }
    if (d.depth && !Array.isArray(d.depth.ladder)) fail("dimensions.depth.ladder must be an array");
    if (d.citations && !Array.isArray(d.citations.tiers)) fail("dimensions.citations.tiers must be an array");
    if (d.conclusion && typeof d.conclusion.score !== "number") fail("dimensions.conclusion.score must be numeric");
    const patternEntries = [
      ["data_indicators", d.data_indicators?.pattern],
      ...(d.citations?.tiers ?? []).map((t, i) => [`citations.tiers[${i}]`, t.pattern]),
      ["headings", d.headings?.pattern],
      ["lists", d.lists?.pattern],
      ["conclusion", d.conclusion?.pattern],
    ];
    for (const [name, pattern] of patternEntries) {
      if (typeof pattern !== "string") continue;
      try { new RegExp(pattern); } catch { fail(`dimensions.${name} pattern is invalid`); }
    }
  }
  const dp = cfg.domain_profiles;
  if (!dp || !dp.finance) fail("domain_profiles.finance missing");
  else {
    for (const [name, p] of Object.entries(dp)) {
      const tiers = p?.keywords?.primary && p?.keywords?.secondary && p?.keywords?.tertiary && p?.keywords?.research_weight_bonus;
      if (!tiers) fail(`domain_profiles.${name} must define primary/secondary/tertiary/research_weight_bonus keyword tiers`);
      else {
        for (const [tier, t] of Object.entries(p.keywords)) {
          if (!Array.isArray(t.list) || t.list.length === 0 || typeof t.score !== "number")
            fail(`domain_profiles.${name}.keywords.${tier} requires non-empty list and numeric score`);
        }
        const profileMax = Object.values(p.keywords).reduce(
          (sum, t) => sum + (typeof t.score === "number" ? t.score : 0),
          0,
        );
        if (profileMax !== d?.research_value?.max)
          fail(`domain_profiles.${name} keyword scores must sum to research_value.max`);
      }
    }
    const matching = d?.research_value?.matching;
    if (!matching || !Array.isArray(matching.exact_categories) || !Array.isArray(matching.fuzzy) ||
        typeof matching.default_profile !== "string") {
      fail("dimensions.research_value.matching is incomplete");
    } else {
      const referenced = new Set([
        matching.default_profile,
        ...matching.exact_categories,
        ...matching.fuzzy.map((f) => f?.profile),
      ]);
      for (const name of referenced) if (typeof name !== "string" || !dp[name])
        fail(`research_value matching references missing profile: ${String(name)}`);
      for (const f of matching.fuzzy) if (!Array.isArray(f?.category_contains) || f.category_contains.length === 0)
        fail("research_value fuzzy match requires non-empty category_contains");
    }
  }
  return { ok: errors.length === 0, errors };
}

const re = (pattern, flags = "g") => new RegExp(pattern, flags);

function ladderScore(ladder, count) {
  for (const step of ladder) if (count >= step.min_count) return step.score;
  return 0;
}

function matchProfile(category, cfg) {
  const rv = cfg.dimensions.research_value.matching;
  if (category && rv.exact_categories.includes(category)) return category;
  if (category) {
    const c = category.toLowerCase();
    for (const f of rv.fuzzy || []) {
      if (f.category_contains.some((k) => c.includes(k))) return f.profile;
    }
  }
  return rv.default_profile;
}

/**
 * @param {string} title
 * @param {string} content
 * @param {string} category
 * @param {object} cfg validated rating config
 * @returns {{score:number, level:string, max_score:number, fast_rejected:boolean, profile:string, details:object}}
 */
export function analyze(title, content, category, cfg) {
  const v = validateConfig(cfg);
  if (!v.ok) throw new Error(`config invalid: ${v.errors.join("; ")}`);

  title = typeof title === "string" ? title : "";
  content = typeof content === "string" ? content : "";

  // Step 0: fast reject (body < min length OR blacklisted title)
  if (content.length < cfg.fast_reject.min_body_length ||
      cfg.fast_reject.title_blacklist.some((w) => title.includes(w))) {
    return { score: 0, level: "C", max_score: cfg.max_score, fast_rejected: true, profile: null, details: {} };
  }

  // Step 1: eight atomic dimensions
  const details = {};

  const dl = cfg.dimensions.depth.ladder;
  let depthScore = 0, depthLabel = dl[dl.length - 1].label;
  for (const step of dl) {
    if (content.length >= step.min_chars) { depthScore = step.score; depthLabel = step.label; break; }
  }
  details.depth = { score: depthScore, max: cfg.dimensions.depth.max, chars: content.length, label: depthLabel };

  const di = cfg.dimensions.data_indicators;
  const dataCount = (content.match(re(di.pattern)) || []).length;
  details.data_indicators = { score: ladderScore(di.ladder, dataCount), max: di.max, count: dataCount };

  const dt = cfg.dimensions.domain_terms;
  const matchedTerms = dt.terms.filter((t) => content.includes(t));
  details.domain_terms = { score: ladderScore(dt.ladder, matchedTerms.length), max: dt.max, count: matchedTerms.length, matched: matchedTerms };

  const cit = cfg.dimensions.citations;
  let citScore = 0, citTier = null;
  for (const tier of cit.tiers) {
    if (new RegExp(tier.pattern).test(content)) {
      citScore = tier.score; citTier = tier.name; break; // tiers ordered highest-first; take highest hit
    }
  }
  details.citations = { score: citScore, max: cit.max, tier: citTier };

  const hd = cfg.dimensions.headings;
  const headingCount = (content.match(re(hd.pattern)) || []).length;
  details.headings = { score: ladderScore(hd.ladder, headingCount), max: hd.max, count: headingCount };

  const ls = cfg.dimensions.lists;
  const listCount = (content.match(re(ls.pattern)) || []).length;
  details.lists = { score: ladderScore(ls.ladder, listCount), max: ls.max, count: listCount };

  const cc = cfg.dimensions.conclusion;
  const conclusionHit = new RegExp(cc.pattern).test(content);
  details.conclusion = { score: conclusionHit ? cc.score : 0, max: cc.max, matched: conclusionHit };

  const profile = matchProfile(category, cfg);
  const kw = cfg.domain_profiles[profile].keywords;
  const text = title + content;
  const hit = (list) => list.some((k) => text.includes(k));
  let rvScore = 0;
  const rvDetail = { score: 0, max: cfg.dimensions.research_value.max, tiers: {} };
  for (const tier of ["primary", "secondary", "tertiary", "research_weight_bonus"]) {
    const on = hit(kw[tier].list);
    if (on) rvScore += kw[tier].score;
    rvDetail.tiers[tier] = { hit: on, score: on ? kw[tier].score : 0 };
  }
  rvDetail.score = rvScore;
  details.research_value = rvDetail;

  // Step 2: additive total
  const score = Object.values(details).reduce((a, x) => a + x.score, 0);

  // Step 3: level mapping
  const lv = cfg.thresholds.levels;
  const level = score >= lv.S ? "S" : score >= lv.A ? "A" : score >= lv.B ? "B" : "C";

  return { score, level, max_score: cfg.max_score, fast_rejected: false, profile, details };
}
