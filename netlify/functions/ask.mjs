// "Ask the Neighborhood" — server-side bridge to Dream Neighborhood Data.
//
// The browser never sees the API key. This function:
//   1. accepts { question, listing } where `listing` is one of this site's
//      listing slugs (an allowlist, so the endpoint can't be used as a free
//      open proxy for arbitrary addresses),
//   2. routes the question to the matching Dream Neighborhood Data tools
//      (the same tools an AI assistant calls over MCP),
//   3. calls the REST API server-side with DN_DATA_API_KEY (a compliant
//      key stored as a Netlify environment variable), and
//   4. returns a short, readable answer plus the tool calls it made.
//
// Compliant mode only: the API already omits protected-class fields for a
// compliant key; we also strip them here as a second line of defence and
// never surface demographic breakdowns.
import { properties, fullAddress } from "../../src/data/properties.js";

const BASE = "https://data.dreamneighborhood.com/api/v1";
const MAX_Q = 300;

// Fields that must never be shown, even if a response ever contained them.
const PROTECTED = new Set([
  "percentage_white", "percentage_african_american", "percentage_native_american",
  "percentage_asian", "percentage_native_hawaiian", "percentage_other_race",
  "percentage_two_races", "percentage_hispanic", "born_in_the_united_states",
  "speaks_english_less_than_very_well", "speaks_english_less_than_very_well_percent",
  "percentage_male", "percentage_female", "enrollment_male", "enrollment_female",
  "enrollment_sex_unknown", "enrollment_male_pct", "enrollment_female_pct",
  "enrollment_sex_unknown_pct", "percentage_under_18", "pct_under_18", "median_age",
  "demographics",
]);
const scrub = (v) => {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!PROTECTED.has(k)) o[k] = scrub(x);
    return o;
  }
  return v;
};

// Small per-instance cache so repeated questions don't re-bill the allowance.
const cache = new Map();
const TTL = 6 * 60 * 60 * 1000;
async function dn(path, params) {
  const key = process.env.DN_DATA_API_KEY;
  if (!key) throw new Error("not_configured");
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE}/${path}?${qs}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const r = await fetch(url, {
    headers: { Authorization: `Api-Key ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`upstream_${r.status}`);
  const v = scrub(await r.json());
  cache.set(url, { t: Date.now(), v });
  return v;
}

// Crude per-instance rate limit (demo hygiene, not a security boundary).
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 20;
}

// ---------- formatting helpers ----------
const money = (n) => (n == null ? "n/a" : `$${Math.round(n).toLocaleString("en-US")}`);
const pct = (n, d = 0) => (n == null ? "n/a" : `${Number(n).toFixed(d)}%`);
const frac = (n, d = 1) => (n == null ? "n/a" : `${(n * 100).toFixed(d)}%`);
const mi = (n) => `${Number(n).toFixed(1)} mi`;
const grade = (g) => {
  const s = String(g ?? "").toUpperCase();
  if (s === "-1" || s === "PK") return "PK";
  if (s === "0" || s === "KG") return "K";
  if (s === "UG" || s === "") return null;
  if (s === "TK") return "TK";
  if (Number.isNaN(Number(s))) return null;
  return String(Number(s));
};
const gradeSpan = (lo, hi) => {
  const a = grade(lo), b = grade(hi);
  if (!a || !b) return "Ungraded";
  return a === b ? a : `${a}–${b}`;
};
const levelName = (s) => (s.is_private ? "private" : s.is_charter ? "charter" : "public");
const firstSentences = (t, n = 2) => (t || "").split(/(?<=[.!?])\s+/).slice(0, n).join(" ");

// ---------- intent routing ----------
const TOPICS = [
  { id: "commute", re: /commut|drive time|traffic|transit|bus line|train|get to work/i },
  { id: "schools", re: /school|elementary|middle school|high school|kindergarten|education|teacher|district|kids? (go|attend)/i },
  { id: "safety", re: /crime|safe|safety|danger|violent|theft|burglar|police/i },
  { id: "risk", re: /flood|fire|wildfire|climate|risk|hazard|heat|storm|wind|insurance|natural disaster/i },
  { id: "market", re: /price|market|\brent(s|er|ers|ing|al)?\b|\bown(er|ers|ership)\b|homeowner|sell|sold|value|worth|days on market|inventory|bidding|over asking|list price/i },
  { id: "amenities", re: /grocery|groceries|coffee|restaurant|food|eat|park|gym|fitness|pharmacy|hospital|daycare|preschool|shop|errand|nearby|close to|walkab/i },
  { id: "people", re: /income|\bearn|educat|degree|college|population|\bdens(e|ity)\b|employ|\bjobs?\b/i },
  { id: "history", re: /history|historic|founded|famous|notable|fun fact|story|past/i },
  { id: "similar", re: /similar|neighbou?rhoods? like|areas? like|places? like|like this (one|neighbou?rhood|area|place)|comparable (neighbou?rhood|area)s?/i },
  { id: "compare", re: /compar|side[- ]by[- ]side|versus|\bvs\.?\b/i },
];
// "Summary" / "overview" on its own gets the Summary briefing; "a summary of
// the schools" gets the schools briefing.
const SUMMARY_Q = /\bsummar(y|ies|ize|ise)\b|\boverview\b|snapshot|at a glance|big picture/i;
// "Who lives here" questions. The data has no demographic breakdowns (and a
// compliant key never returns them), so answer that plainly instead of falling
// back to the generic snapshot.
const DEMOGRAPHIC_Q = /demograph|who lives|what kind of people|what type of people|the people (here|there|like)|diversity|diverse|ethnic|racial make|makeup of|neighbou?rs like/i;
const PROTECTED_Q = /\b(race|racial|ethnic|ethnicity|white|black|african|asian|hispanic|latino|latina|latinx|jewish|muslim|religion|church|mosque|synagogue|immigrant|national origin|nationality|language|speak english|gender|male|female|men|women|gay|lgbt|old people|elderly|retirees|young people|families with (kids|children)|kid-free|adults only|disab)\b/i;

const RELIGIOUS_SCHOOL = /(catholic|parochial|christian|religious|faith[- ]based|church|jewish|lutheran|episcopal|islamic)\b.*school|school.*(catholic|parochial|christian|religious|faith[- ]based)/i;
const COMPARE = /compar|side[- ]by[- ]side|versus|\bvs\.?\b/i;

// Briefings a chip may ask for by name (the embed's chips).
const BRIEFINGS = ["summary", "people", "safety", "history", "schools", "market", "amenities", "risk", "similar", "compare"];

function route(q) {
  let ids = TOPICS.map((t) => ({ id: t.id, at: q.search(t.re) })).filter((t) => t.at >= 0)
    .sort((a, b) => a.at - b.at).map((t) => t.id);
  // "Compare with similar neighborhoods" is one side-by-side answer, not two.
  if (ids.includes("compare") && ids.includes("similar")) ids = ids.filter((t) => t !== "similar");
  if (!ids.length) return [SUMMARY_Q.test(q) ? "summary" : "fallback"];
  return ids.slice(0, 3);
}

// ---------- standard briefings (each returns {tool, title, text, facts, source}) ----------
// Every briefing has a FIXED set of facts in a FIXED order, whatever the
// address. A missing value reads "Not available" instead of dropping the row,
// so a buyer who taps the same chip on two homes gets two cards that line up
// field for field. Order of the briefings themselves follows the Dream
// Neighborhood widget's tabs (see BRIEFING_ORDER in the embed).
const NA = "Not available";
const has = (v) => v != null && v !== "" && !Number.isNaN(v);
const val = (v, fmt) => (has(v) ? fmt(v) : NA);
const per1k = (rate, g) => (has(rate) ? `${Number(rate).toFixed(1)} per 1,000${g ? ` · grade ${g}` : ""}` : NA);
const cap = (s) => String(s || "").replace(/^\w/, (m) => m.toUpperCase());

function nearestPublic(list, level) {
  return list.find((s) => !s.is_private && s.school_level === level) || null;
}
function schoolFact(label, s) {
  if (!s) return { label, value: "None in the 15 closest" };
  return {
    label,
    value: `${s.name} · ${mi(s.distance_miles)}`,
    sub: s.assessment ? `Reading ${pct(s.assessment.read_pct_prof)} · Math ${pct(s.assessment.math_pct_prof)} proficient (${s.assessment.vintage})` : `Grades ${gradeSpan(s.grade_low, s.grade_high)} · test results not reported`,
  };
}
function schoolsAnswer(nb) {
  const list = nb?.schools?.nearby || [];
  const pub = list.filter((s) => !s.is_private);
  const elem = nearestPublic(list, "elementary"), mid = nearestPublic(list, "middle"), high = nearestPublic(list, "high");
  const district = nb?.schools?.district?.name;
  const far = list.length ? Math.max(...list.map((s) => s.distance_miles || 0)) : 0;
  const text = list.length
    ? `${district ? `This home is in ${district}. ` : ""}Closest public schools by level, with state test results where reported.`
    : "Dream Neighborhood Data doesn't list schools near this address.";
  return {
    tool: "get_schools", title: "Schools", text,
    facts: [
      { label: "School district", value: district || NA },
      schoolFact("Closest public elementary", elem),
      schoolFact("Closest public middle", mid),
      schoolFact("Closest public high", high),
      { label: "15 closest schools", value: list.length ? `${pub.length} public/charter · ${list.length - pub.length} private` : NA, sub: list.length ? `All within ${mi(far)}` : null },
    ],
    source: "NCES Common Core of Data, EDFacts assessments and CRDC, via Dream Neighborhood Data. Proficiency years shown per school.",
  };
}

function safetyAnswer(nb) {
  const t = nb?.crime?.tract, z = nb?.crime?.zip, c = nb?.crime?.place?.estimate;
  const text = t
    ? `Estimated crimes per 1,000 residents a year, for this neighborhood, its ZIP code and the city as a whole. Letter grades are estimates, not an official rating.`
    : "Dream Neighborhood Data doesn't have a neighborhood crime estimate for this address; city-wide figures are shown where available.";
  return {
    tool: "get_crime", title: "Crime",
    text,
    facts: [
      { label: "Violent crime, this neighborhood", value: per1k(t?.violent_rate_per_1k, t?.violent_grade) },
      { label: "Property crime, this neighborhood", value: per1k(t?.property_rate_per_1k, t?.property_grade) },
      { label: "Violent crime, this ZIP code", value: per1k(z?.violent_rate_per_1k, z?.violent_grade) },
      { label: "Property crime, this ZIP code", value: per1k(z?.property_rate_per_1k, z?.property_grade) },
      { label: "Violent crime, city-wide", value: per1k(c?.violent_rate_per_1k, c?.violent_grade), sub: c?.source_years ? `Reported ${c.source_years}` : null },
      { label: "Property crime, city-wide", value: per1k(c?.property_rate_per_1k, c?.property_grade), sub: c?.source_years ? `Reported ${c.source_years}` : null },
    ],
    source: [t?.method_text, c?.attribution].filter(Boolean).join(" ") || "FBI Crime Data Explorer via Dream Neighborhood Data.",
  };
}

const HAZARD_WORDS = [
  ["inland_flood", /flood/i], ["coastal_flood", /flood|coast/i], ["wildfire", /fire/i],
  ["heat_wave", /heat/i], ["strong_wind", /wind|storm/i], ["hurricane", /hurricane|storm/i],
  ["tornado", /tornado/i], ["lightning", /lightning|storm/i],
];
const hazardName = (k) => k.replace(/_/g, " ");
// Fixed rows, same order for every home.
const RISK_ROWS = [["inland_flood", "Flooding (rivers, rain)"], ["coastal_flood", "Coastal flooding"], ["wildfire", "Wildfire"], ["heat_wave", "Heat waves"], ["strong_wind", "Strong wind"], ["hurricane", "Hurricanes"], ["tornado", "Tornadoes"]];
function hazardValue(c, k) {
  const r = c?.[`${k}_risk_rating`], s = c?.[`${k}_risk_score`];
  if (!r || /^(No Rating|Not Applicable)$/i.test(r)) return "No rating here";
  return has(s) ? `${r} · ${Math.round(s)}/100` : r;
}
function riskAnswer(nb, q = "") {
  const c = nb?.climate?.tract;
  if (!c) return { tool: "get_climate", title: "Flood & fire risk", text: "No FEMA risk data for this neighborhood.", facts: [{ label: "Overall FEMA risk", value: NA }, ...RISK_ROWS.map(([, l]) => ({ label: l, value: NA }))] };
  const asked = HAZARD_WORDS.filter(([, re]) => re.test(q)).map(([k]) => k).filter((k) => c[`${k}_risk_rating`]);
  let text = `FEMA's National Risk Index rates this neighborhood "${c.risk_rating}" overall.`;
  if (asked.length) text += ` You asked about ${[...new Set(asked.map(hazardName))].join(" and ")}: see ${asked.length > 1 ? "those rows" : "that row"} below.`;
  text += " Higher scores mean more risk relative to the rest of the U.S.";
  return {
    tool: "get_climate", title: "Flood & fire risk", text,
    facts: [{ label: "Overall FEMA risk", value: hazardValue({ x_risk_rating: c.risk_rating, x_risk_score: c.risk_score }, "x") }, ...RISK_ROWS.map(([k, l]) => ({ label: l, value: hazardValue(c, k) }))],
    source: `FEMA National Risk Index (${c.nri_version}), census tract.`,
  };
}

// Mirrors the widget's Housing & Market Trends drawer: Housing, Prices,
// Supply & Demand, Market Pace.
function marketAnswer(nb) {
  const z = nb?.housing?.zip, c = nb?.census;
  const yoy = z && has(z.median_sale_price_yoy) ? `${z.median_sale_price_yoy >= 0 ? "Up" : "Down"} ${frac(Math.abs(z.median_sale_price_yoy))} year over year` : null;
  const text = z
    ? `ZIP ${z.geoid} market over the ${z.period_duration} days ending ${z.period_end}, plus the census picture of homes in this neighborhood.`
    : "No recent ZIP-level market data for this address; census housing figures are shown where available.";
  return {
    tool: "get_neighborhood", title: "Housing & market", text,
    facts: [
      { label: "Median sale price (ZIP)", value: val(z?.median_sale_price, money), sub: yoy },
      { label: "Price per sq ft (ZIP)", value: val(z?.median_ppsf, money) },
      { label: "Median home value (census)", value: val(c?.median_home_price_owner_occupied, money) },
      { label: "Median rent (census)", value: val(c?.median_rental_price, (v) => `${money(v)}/mo`) },
      { label: "Owner-occupied homes", value: val(c?.owner_occupied_percent, (v) => pct(v)) },
      { label: "Homes sold · for sale (ZIP)", value: z && has(z.homes_sold) ? `${z.homes_sold} sold · ${has(z.inventory) ? z.inventory : "n/a"} for sale` : NA },
      { label: "Median days on market", value: val(z?.median_dom, (v) => `${v} days`) },
      { label: "Sale price vs. asking", value: val(z?.avg_sale_to_list, (v) => `${frac(v)} of list`), sub: z && has(z.sold_above_list) ? `${frac(z.sold_above_list, 0)} sold over list` : null },
    ],
    source: [z ? `Redfin market data, ZIP ${z.geoid}, ${z.period_duration}-day window ending ${z.period_end}.` : null, c ? `U.S. Census Bureau ACS 5-year (${c.vintage}), census tract.` : null].filter(Boolean).join(" "),
  };
}

// Mirrors the widget's What's Nearby list (places of worship left out on purpose).
const AMENITY_ROWS = [["grocery", "Grocery", "grocery stores"], ["restaurant", "Restaurant", "restaurants"], ["park", "Park", "parks"], ["pharmacy", "Pharmacy", "pharmacies"], ["gym", "Gym", "gyms"], ["daycare", "Daycare", "daycares"], ["hospital", "Hospital", "hospitals"]];
function amenitiesAnswer(nb) {
  const a = nb?.amenities;
  const text = a ? `The closest of each kind of everyday place, and how many are within ${a.miles} miles.` : "No nearby-places data for this address.";
  return {
    tool: "get_neighborhood", title: "What's nearby", text,
    facts: AMENITY_ROWS.map(([k, l, pl]) => {
      const n = a?.nearest?.[k];
      return { label: `Nearest ${l.toLowerCase()}`, value: n ? `${n.name} · ${mi(n.distance_miles)}` : NA, sub: a ? `${(a.counts?.[k] ?? 0).toLocaleString("en-US")} ${pl} within ${a.miles} mi` : null };
    }),
    source: "Overture Maps places, via Dream Neighborhood Data.",
  };
}

// The widget's Education & Employment screen (under Demographics).
function peopleAnswer(nb) {
  const c = nb?.census;
  return {
    tool: "get_census", title: "Education & employment",
    text: c ? "Education, work and income for the census tract around this home." : "No census profile for this address.",
    facts: [
      { label: "Bachelor's degree or higher", value: val(c?.bachelors_degree_or_higher, (v) => pct(v)) },
      { label: "High school diploma or higher", value: val(c?.high_school_graduate_or_higher, (v) => pct(v)) },
      { label: "Employed (labor force)", value: val(c?.percentage_employed, (v) => pct(v)) },
      { label: "Median household income", value: val(c?.median_household_income, money) },
      { label: "Per-person income", value: val(c?.per_capita_income, money) },
    ],
    source: c ? `U.S. Census Bureau ACS 5-year estimates (${c.vintage}), census tract.` : undefined,
  };
}

// The widget's City Information screen (under Demographics).
function historyAnswer(h) {
  const pl = h?.place || {};
  const ff = h?.fun_facts || [];
  const pick = (re) => { const f = ff.find((x) => re.test(x)); return f ? f.replace(re, "").replace(/\s*\(\d{4}\)/, "").replace(/\.$/, "").trim() : null; };
  const founded = pick(/^(Founded|Incorporated|Established|Settled):\s*/i);
  const nick = pick(/^Nickname\(s\):\s*/i);
  return {
    tool: "get_city_history", title: `City information${pl.name ? `: ${pl.name}` : ""}`,
    text: firstSentences(h?.history || h?.summary, 2) || "No city history for this address.",
    facts: [
      { label: "City", value: pl.name ? `${pl.name}${pl.state ? `, ${pl.state}` : ""}` : NA },
      { label: "County", value: pl.county || NA },
      { label: "City population", value: has(pl.population) ? `${Number(pl.population).toLocaleString("en-US")}${pl.population_year ? ` (${pl.population_year})` : ""}` : NA },
      { label: "Founded", value: founded || NA },
      { label: "Nicknames", value: nick ? nick.split(/,\s*/).slice(0, 3).join(", ") : NA },
      { label: "Major industries", value: (h?.industries || []).slice(0, 3).map((i) => i.industry).join(", ") || NA },
    ],
    source: h?.attribution,
  };
}

// The widget's Map and Summary screen: the same seven numbers, in the same
// order, as the Summary panel next to the map.
function summaryAnswer(nb) {
  const c = nb?.census;
  return {
    tool: "get_census", title: "Summary",
    text: c ? "The headline numbers for the census tract around this home, matching the Summary panel in the Dream Neighborhood widget. Tap a topic below for the full briefing." : "No census summary for this address. Tap a topic below for the full briefing.",
    facts: [
      { label: "Household income", value: val(c?.median_household_income, money) },
      { label: "Median home price", value: val(c?.median_home_price_owner_occupied, money) },
      { label: "Median rent", value: val(c?.median_rental_price, money) },
      { label: "Occupied by owners", value: val(c?.owner_occupied_percent, (v) => pct(v)) },
      { label: "Has college degree", value: val(c?.bachelors_degree_or_higher, (v) => pct(v)) },
      { label: "Finished high school", value: val(c?.high_school_graduate_or_higher, (v) => pct(v)) },
      { label: "Employed", value: val(c?.percentage_employed, (v) => pct(v)) },
    ],
    source: c ? `U.S. Census Bureau ACS 5-year estimates (${c.vintage}), census tract, via Dream Neighborhood Data.` : undefined,
  };
}

function shortName(p) { return p.address; }

// ---------- similar / compare neighborhoods (precomputed tract features) ----------
const tractLabel = (loc) => {
  const n = String(loc?.tract?.name || loc?.tract?.geoid || "Census tract");
  const t = /^\d/.test(n) ? `Census Tract ${n}` : n.split(/[;,]/)[0];
  const c = loc?.county?.name ? String(loc.county.name).split(/[;,]/)[0].replace(/ County$/i, "") + " County" : "";
  return c ? `${t}, ${c}` : t;
};
const milesBetween = (a, b) => {
  if (a?.lat == null || b?.lat == null) return null;
  const r = (d) => (d * Math.PI) / 180, R = 3958.8;
  const x = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
const pctAny = (v) => (v == null ? "n/a" : `${(Math.abs(v) <= 1.5 ? v * 100 : v).toFixed(0)}%`);
const yoyAny = (v) => { if (v == null) return "n/a"; const n = Math.abs(v) <= 1.5 ? v * 100 : v; return `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(1)}%`; };
const num1 = (v) => (v == null ? "n/a" : Number(v).toFixed(1));
const int0 = (v) => (v == null ? "n/a" : Math.round(v).toLocaleString("en-US"));
const FEATURE_ROWS = [
  ["Median sale price (ZIP)", (f) => (f?.median_sale_price == null ? "n/a" : money(f.median_sale_price))],
  ["Median home value (census)", (f) => (f?.median_home_value == null ? "n/a" : money(f.median_home_value))],
  ["Sale price, year over year", (f) => yoyAny(f?.price_yoy)],
  ["Median days on market", (f) => int0(f?.median_dom)],
  ["Public school reading proficiency", (f) => pctAny(f?.public_read_pct)],
  ["Violent crimes per 1,000 (est.)", (f) => num1(f?.violent_crime_per_1k)],
  ["FEMA risk score (0–100)", (f) => int0(f?.nri_risk_score)],
  ["Grocery stores within 1 mi", (f) => int0(f?.grocery_1mi)],
  ["Parks within 1 mi", (f) => int0(f?.parks_1mi)],
];
const listJoin = (a) => (a.length < 3 ? a.join(" and ") : `${a.slice(0, -1).join("; ")}; and ${a[a.length - 1]}`);
const SIMILAR_NOTE = "Dream Neighborhood ranks census tracts by how close their percentiles are on prices, the market, schools, amenities, hazard risk and crime. It's a likeness measure, not a quality score.";

async function similarData(address) {
  return dn("neighborhoods/similar/", { address, limit: "5", max_miles: "25" });
}

function similarAnswer(sim, addrStreet) {
  const places = (sim?.places || []).slice(0, 3);
  if (!places.length) return { tool: "similar_neighborhoods", title: "Similar neighborhoods", text: "Dream Neighborhood Data didn't find close matches for this neighborhood nearby.", facts: [] };
  const a = sim.anchor?.location;
  const metro = sim.anchor?.location?.cbsa?.name;
  // Standard rows: always "Most similar", "2nd", "3rd", so two homes line up.
  const RANKS = ["Most similar", "2nd most similar", "3rd most similar"];
  const facts = RANKS.map((label, i) => {
    const p = places[i];
    if (!p) return { label, value: NA };
    const d = milesBetween(a, p.location);
    const f = p.features || {};
    const bits = [f.median_sale_price != null ? `${money(f.median_sale_price)} median sale (ZIP)` : f.median_home_value != null ? `${money(f.median_home_value)} median value` : null,
      f.violent_crime_per_1k != null ? `${num1(f.violent_crime_per_1k)} violent crimes per 1k` : null].filter(Boolean);
    return { label, value: `${tractLabel(p.location)}${d != null ? ` · ${mi(d)} away` : ""}`, sub: bits.join(" · ") || null };
  });
  const text = `The neighborhoods most like this one${metro ? ` in the ${String(metro).split(/[;,]/)[0]} area` : ""}, closest match first. ${SIMILAR_NOTE}`;
  return { tool: "similar_neighborhoods", title: "Similar neighborhoods", text, facts, source: "Dream Neighborhood Data tract features (Census ACS, Redfin, NCES, Overture Maps, FEMA NRI, crime estimates)." };
}

function compareAnswer(sim, addrStreet) {
  const places = (sim?.places || []).slice(0, 2);
  const anchorF = sim?.anchor?.features;
  if (!anchorF || !places.length) return { tool: "compare_neighborhoods", title: "Neighborhoods, side by side", text: "Dream Neighborhood Data doesn't have enough neighborhood features near this address to compare side by side.", facts: [] };
  const a = sim.anchor.location;
  const cols = [{ head: `This home (${addrStreet})`, f: anchorF }, ...places.map((p) => {
    const d = milesBetween(a, p.location);
    return { head: `${tractLabel(p.location)}${d != null ? `, ${mi(d)} away` : ""}`, f: p.features };
  })];
  // Every row, every time (n/a where missing), so two homes' tables line up.
  const rows = FEATURE_ROWS;
  return {
    tool: "compare_neighborhoods", title: "Neighborhoods, side by side",
    text: `Here's the neighborhood around ${addrStreet} next to the ${places.length} most similar nearby neighborhoods. ${SIMILAR_NOTE}`,
    facts: [],
    table: { rows: rows.map(([l]) => l), cols: cols.map((c) => ({ head: c.head, cells: rows.map(([, fn]) => fn(c.f)) })) },
    source: "Dream Neighborhood Data tract features (Census ACS, Redfin, NCES, Overture Maps, FEMA NRI, crime estimates). Census tract level.",
  };
}

// Side-by-side school picture for several listings (first-time buyer use case).
function districtCompare(rows) {
  const cols = rows.map(({ p, nb }) => {
    const list = nb.schools?.nearby || [];
    const pub = list.filter((s) => !s.is_private);
    const elem = pub.find((s) => s.school_level === "elementary") || pub[0];
    const high = pub.find((s) => s.school_level === "high");
    return {
      head: p.address,
      cells: [
        nb.schools?.district?.name ?? "n/a",
        elem ? `${elem.name} (${gradeSpan(elem.grade_low, elem.grade_high)}), ${mi(elem.distance_miles)}` : "n/a",
        elem?.assessment ? `Reading ${pct(elem.assessment.read_pct_prof)} · Math ${pct(elem.assessment.math_pct_prof)} (${elem.assessment.vintage})` : "Not reported",
        high ? `${high.name}, ${mi(high.distance_miles)}` : "None in the 15 closest",
        `${pub.length} public/charter · ${list.length - pub.length} private`,
      ],
    };
  });
  const sameDistrict = new Set(cols.map((c) => c.cells[0])).size === 1;
  const text = `Here are the schools around ${cols.map((c) => c.head).join(", ")} side by side.` +
    (sameDistrict ? ` All ${cols.length} are in ${cols[0].cells[0]}, so the difference is which schools are closest.` : " They fall in different school districts.");
  return {
    tool: "get_schools", args: `× ${cols.length} listings`, title: "School districts, side by side", text, facts: [],
    table: { rows: ["District", "Closest public elementary", "Its test results", "Closest public high school", "15 closest schools"], cols },
    source: "Federal school data (NCES, EDFacts) via Dream Neighborhood Data. Proficiency years shown.",
  };
}

// Religious-school question: the data lists private schools but has no
// affiliation or ranking fields, so say so and show the closest private ones.
function privateSchoolsCompare(sch, q) {
  const priv = (sch.nearby || []).filter((s) => s.is_private && grade(s.grade_low) && Number(grade(s.grade_high)) >= 5).slice(0, 3);
  let faith = (q.match(/catholic|christian|jewish|lutheran|episcopal|islamic|parochial|religious|faith[- ]based/i) || ["religious"])[0].toLowerCase();
  if (/catholic|christian|jewish|lutheran|episcopal|islamic/.test(faith)) faith = faith[0].toUpperCase() + faith.slice(1);
  const text = `Dream Neighborhood Data lists private schools, but it doesn't record a school's religious affiliation or rank private schools, so I can't say which ${faith} schools are best. Here are the ${priv.length} closest private schools side by side. Check affiliation and outcomes with each school directly.`;
  return {
    tool: "get_schools", args: 'level: "private"', title: "Closest private schools, side by side", text, facts: [],
    table: priv.length ? {
      rows: ["Distance", "Grades", "Enrollment", "Students per teacher", "Phone"],
      cols: priv.map((s) => ({ head: s.name, cells: [mi(s.distance_miles), gradeSpan(s.grade_low, s.grade_high), s.enrollment != null ? String(s.enrollment) : "n/a", s.student_teacher_ratio != null ? String(s.student_teacher_ratio) : "n/a", s.phone || "n/a"] })),
    } : null,
    source: `NCES Private School Survey (${priv[0]?.vintage ?? "latest"}) via Dream Neighborhood Data.`,
  };
}

function commuteNote(nb) {
  const a = nb.amenities?.nearest || {};
  const near = ["grocery", "pharmacy", "hospital"].filter((k) => a[k]).map((k) => `${k === "grocery" ? "grocery store" : k} ${a[k].name} (${mi(a[k].distance_miles)})`);
  return {
    tool: null, title: "Commute times",
    text: `Commute and travel times aren't part of Dream Neighborhood Data, so I can't estimate them for this address.${near.length ? ` For everyday trips, the closest ${near.join(", ")}.` : ""}`,
    facts: [],
  };
}

// ---------- embed guardrails (prototype) ----------
// Addresses the embed may ask about: our demo listings plus the unlisted test
// page's address. Anything else is refused before any data call is made.
const EMBED_TEST_TARGETS = [
  { slug: "embed-test", address: "233 Peachtree Street NE", city: "Atlanta", state: "GA", zip: "30303", neighborhood: "Downtown Atlanta" },
];
const ABBR = { street: "st", avenue: "ave", drive: "dr", road: "rd", boulevard: "blvd", lane: "ln", court: "ct", place: "pl", north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw" };
const norm = (t) => String(t || "").toLowerCase().replace(/[.,#]/g, " ").split(/\s+/).filter(Boolean).map((w) => ABBR[w] || w).join(" ");
function matchAllowedAddress(raw) {
  const cand = norm(String(raw || "").slice(0, 200));
  if (!cand) return null;
  const zip = (cand.match(/\b(\d{5})\b/) || [])[1];
  return [...properties, ...EMBED_TEST_TARGETS].find((t) => {
    if (zip && zip !== t.zip) return false;
    const street = norm(t.address);
    return cand === street || cand.startsWith(street + " ");
  }) || null;
}

// Origins allowed to call this endpoint from a browser. Requests with no
// Origin header (same-origin GETs, curl) are still limited by the address
// allowlist above.
const ALLOWED_ORIGINS = new Set(["https://dreamneighborhoodrealty.com", "https://www.dreamneighborhoodrealty.com"]);
const PREVIEW_ORIGIN = /^https:\/\/(deploy-preview-\d+|[a-z0-9-]+)--dream-neighborhood-realty\.netlify\.app$/;
const originAllowed = (o) => ALLOWED_ORIGINS.has(o) || PREVIEW_ORIGIN.test(o);

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

async function handle(req, context) {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "anon";
  if (limited(ip)) return json({ error: "rate_limited", message: "Too many questions at once. Give it a few seconds." }, 429);

  let body;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const q = String(body?.question || "").trim().slice(0, MAX_Q);
  if (!q) return json({ error: "bad_request", message: "Ask a question first." }, 400);
  // Either one of our listing slugs, or an address detected by the embed. An
  // embed address is only honoured if it matches the allowlist, and what goes
  // to the data API is always OUR canonical address string, never the raw input.
  const p = body?.listing ? properties.find((x) => x.slug === body.listing) : matchAllowedAddress(body?.address);
  if (!p) {
    return body?.listing
      ? json({ error: "unknown_listing" }, 400)
      : json({ error: "address_not_allowed", message: "This prototype only answers for approved demo addresses so far." }, 403);
  }
  const address = fullAddress(p);

  // A chip names its briefing outright, so the same chip always returns the
  // same standard briefing, whatever words its question uses.
  // "overview" is the old name of the Summary chip (older cached embeds).
  const askedTopic = body?.topic === "overview" ? "summary" : body?.topic;
  const chipTopic = BRIEFINGS.includes(askedTopic) ? askedTopic : null;
  const isReligiousSchool = !chipTopic && RELIGIOUS_SCHOOL.test(q);
  const isDistrictCompare = !chipTopic && /school|district/i.test(q) && COMPARE.test(q) && !isReligiousSchool;

  if (isDistrictCompare || isReligiousSchool) {
    try {
      if (isReligiousSchool) {
        const sch = await dn("schools/", { address, level: "private", limit: "12", miles: "5" });
        return json({ address, live: true, topics: ["schools"], answers: [privateSchoolsCompare(sch, q)] });
      }
      const lower = q.toLowerCase();
      let picks = properties.filter((x) => lower.includes(x.address.toLowerCase()) || lower.includes(x.address.split(" ").slice(1, 3).join(" ").toLowerCase()));
      if (!picks.some((x) => x.slug === p.slug) && picks.length < 2) picks.unshift(p);
      for (const x of properties) { if (picks.length >= 3) break; if (!picks.includes(x) && !picks.some((y) => y.zip === x.zip)) picks.push(x); }
      const pos = (x) => { const i = lower.indexOf(x.address.split(" ").slice(1, 3).join(" ").toLowerCase()); return i < 0 ? (x.slug === p.slug ? -1 : 1e6) : i; };
      picks = picks.sort((a, b) => pos(a) - pos(b)).slice(0, 4);
      const rows = await Promise.all(picks.map(async (x) => ({ p: x, nb: await dn("neighborhood/", { address: fullAddress(x) }) })));
      return json({ address, live: true, topics: ["schools", "compare"], answers: [districtCompare(rows)] });
    } catch (e) {
      return json({ error: "upstream", message: "Live neighborhood data is unavailable right now. Please try again in a moment." }, 502);
    }
  }

  if (!chipTopic && (PROTECTED_Q.test(q) || DEMOGRAPHIC_Q.test(q))) {
    return json({
      address, compliant: true, topics: [],
      answers: [{
        tool: null, title: "Who lives here isn't something this data answers",
        text: "Dream Neighborhood Data doesn't answer who lives in an area. Under fair housing rules it has no breakdowns by race, ethnicity, religion, national origin, sex, age, disability or family status. I can tell you about schools, safety, flood and fire risk, home prices, nearby places, local history, and similar neighborhoods.",
        facts: [],
      }],
    });
  }

  const topics = chipTopic ? [chipTopic] : route(q);
  try {
    const needsNb = topics.some((t) => !["history", "similar", "compare"].includes(t));
    const needsSim = topics.includes("similar") || topics.includes("compare");
    // Commute alone isn't in the data; pair it with an overview-free note.
    const [nb, hist, sim] = await Promise.all([
      needsNb ? dn("neighborhood/", { address }) : null,
      topics.includes("history") ? dn("city-history/", { address }) : null,
      needsSim ? similarData(address) : null,
    ]);
    const answers = topics.map((t) => {
      switch (t) {
        case "schools": return schoolsAnswer(nb);
        case "safety": return safetyAnswer(nb);
        case "risk": return riskAnswer(nb, q);
        case "market": return marketAnswer(nb);
        case "amenities": return amenitiesAnswer(nb);
        case "people": return peopleAnswer(nb);
        case "history": return historyAnswer(hist);
        case "commute": return commuteNote(nb);
        case "similar": return similarAnswer(sim, p.address);
        case "compare": return compareAnswer(sim, p.address);
        default: return summaryAnswer(nb); // "summary" and the no-topic fallback
      }
    });
    return json({ address, live: true, topics: topics.filter((t) => t !== "fallback"), answers });
  } catch (e) {
    const code = String(e?.message || "error");
    return json({ error: code === "not_configured" ? "not_configured" : "upstream", message: "Live neighborhood data is unavailable right now. Please try again in a moment." }, 502);
  }
};

export default async (req, context) => {
  const origin = req.headers.get("origin");
  const cors = origin && originAllowed(origin)
    ? { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "600", vary: "Origin" }
    : { vary: "Origin" };
  if (origin && !originAllowed(origin)) {
    return new Response(JSON.stringify({ error: "origin_not_allowed", message: "This prototype only runs on approved sites so far." }), { status: 403, headers: { "content-type": "application/json; charset=utf-8", ...cors } });
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const res = await handle(req, context);
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
};

export const config = { path: "/api/ask" };
