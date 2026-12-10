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
  { id: "market", re: /price|market|sell|sold|value|worth|days on market|inventory|bidding|over asking|list price/i },
  { id: "amenities", re: /grocery|groceries|coffee|restaurant|food|eat|park|gym|fitness|pharmacy|hospital|daycare|preschool|shop|errand|nearby|close to|walkab/i },
  { id: "people", re: /income|earn|educat|degree|college|rent|renter|own(er|ership)?|homeowner|population|dense|density|employ/i },
  { id: "history", re: /history|historic|founded|famous|notable|fun fact|story|past/i },
  { id: "similar", re: /similar|neighbou?rhoods? like|areas? like|places? like|like this (one|neighbou?rhood|area|place)|comparable (neighbou?rhood|area)s?/i },
  { id: "compare", re: /compar|side[- ]by[- ]side|versus|\bvs\.?\b/i },
];
// "Who lives here" questions. The data has no demographic breakdowns (and a
// compliant key never returns them), so answer that plainly instead of falling
// back to the generic snapshot.
const DEMOGRAPHIC_Q = /demograph|who lives|what kind of people|what type of people|the people (here|there|like)|diversity|diverse|ethnic|racial make|makeup of|neighbou?rs like/i;
const PROTECTED_Q = /\b(race|racial|ethnic|ethnicity|white|black|african|asian|hispanic|latino|latina|latinx|jewish|muslim|religion|church|mosque|synagogue|immigrant|national origin|nationality|language|speak english|gender|male|female|men|women|gay|lgbt|old people|elderly|retirees|young people|families with (kids|children)|kid-free|adults only|disab)\b/i;

const RELIGIOUS_SCHOOL = /(catholic|parochial|christian|religious|faith[- ]based|church|jewish|lutheran|episcopal|islamic)\b.*school|school.*(catholic|parochial|christian|religious|faith[- ]based)/i;
const COMPARE = /compar|side[- ]by[- ]side|versus|\bvs\.?\b/i;

function route(q) {
  let ids = TOPICS.map((t) => ({ id: t.id, at: q.search(t.re) })).filter((t) => t.at >= 0)
    .sort((a, b) => a.at - b.at).map((t) => t.id);
  // "Compare with similar neighborhoods" is one side-by-side answer, not two.
  if (ids.includes("compare") && ids.includes("similar")) ids = ids.filter((t) => t !== "similar");
  if (!ids.length) return ["overview"];
  return ids.slice(0, 3);
}

// ---------- answer builders (each returns {tool, title, text, facts, source}) ----------
function schoolsAnswer(nb) {
  const list = nb.schools?.nearby || [];
  const pub = list.filter((s) => !s.is_private);
  const priv = list.filter((s) => s.is_private);
  const top = pub.slice(0, 3);
  const best = [...pub].filter((s) => s.assessment?.read_pct_prof != null)
    .sort((a, b) => b.assessment.read_pct_prof - a.assessment.read_pct_prof)[0];
  const district = nb.schools?.district?.name;
  const facts = top.map((s) => ({
    label: s.name,
    value: `${gradeSpan(s.grade_low, s.grade_high)} · ${levelName(s)} · ${mi(s.distance_miles)}`,
    sub: s.assessment ? `Reading ${pct(s.assessment.read_pct_prof)} · Math ${pct(s.assessment.math_pct_prof)} proficient (${s.assessment.vintage})` : null,
  }));
  let text = `The closest public school is ${top[0]?.name ?? "not listed"}${top[0] ? `, ${mi(top[0].distance_miles)} away (grades ${gradeSpan(top[0].grade_low, top[0].grade_high)})` : ""}.`;
  if (district) text += ` This address is in ${district}.`;
  const far = list.length ? Math.max(...list.map((s) => s.distance_miles || 0)) : 0;
  if (list.length) text += ` Of the ${list.length} closest schools (all within ${mi(far)}), ${pub.length} are public or charter and ${priv.length} are private.`;
  if (best) text += ` Of the nearby public schools, ${best.name} posts the highest reading proficiency at ${pct(best.assessment.read_pct_prof)}.`;
  return { tool: "get_schools", title: "Schools", text, facts, source: "NCES Common Core of Data, EDFacts assessments and CRDC, via Dream Neighborhood Data. Proficiency years shown per school." };
}

function safetyAnswer(nb) {
  const t = nb.crime?.tract, city = nb.crime?.place?.crime;
  if (!t) return { tool: "get_crime", title: "Safety", text: "Dream Neighborhood Data doesn't have a neighborhood crime estimate for this address.", facts: [] };
  const text = `For this neighborhood, Dream Neighborhood estimates about ${t.violent_rate_per_1k?.toFixed(1)} violent and ${t.property_rate_per_1k?.toFixed(1)} property crimes per 1,000 residents a year (grades ${t.violent_grade} and ${t.property_grade}).` +
    (city ? ` City-wide, ${city.agency_name} reported ${city.violent_rate_per_100k?.toLocaleString("en-US")} violent and ${city.property_rate_per_100k?.toLocaleString("en-US")} property crimes per 100,000 residents in ${city.year}.` : "");
  return {
    tool: "get_crime", title: "Safety",
    text,
    facts: [
      { label: "Violent (est.)", value: `${t.violent_rate_per_1k?.toFixed(1)} per 1k · ${t.violent_grade}` },
      { label: "Property (est.)", value: `${t.property_rate_per_1k?.toFixed(1)} per 1k · ${t.property_grade}` },
    ],
    source: `${t.method_text} ${city?.attribution ?? ""}`.trim(),
  };
}

const HAZARD_WORDS = [
  ["inland_flood", /flood/i], ["coastal_flood", /flood|coast/i], ["wildfire", /fire/i],
  ["heat_wave", /heat/i], ["strong_wind", /wind|storm/i], ["hurricane", /hurricane|storm/i],
  ["tornado", /tornado/i], ["lightning", /lightning|storm/i], ["earthquake", /earthquake|quake/i],
];
const hazardName = (k) => k.replace(/_/g, " ");
function riskAnswer(nb, q = "") {
  const c = nb.climate?.tract;
  if (!c) return { tool: "get_climate", title: "Natural hazard risk", text: "No FEMA risk data for this tract.", facts: [] };
  const all = Object.keys(c).filter((k) => /_risk_score$/.test(k) && k !== "risk_score")
    .map((k) => ({ key: k.replace(/_risk_score$/, ""), score: c[k], rating: c[k.replace("_score", "_rating")] }));
  const asked = HAZARD_WORDS.filter(([k, re]) => re.test(q)).map(([k]) => all.find((h) => h.key === k)).filter(Boolean);
  const drivers = all.filter((h) => h.score > 0 && !/^(Very Low|No Rating)$/i.test(h.rating || ""))
    .sort((a, b) => b.score - a.score).slice(0, 3);
  let text = `FEMA's National Risk Index rates this census tract "${c.risk_rating}" overall (score ${Math.round(c.risk_score)} of 100).`;
  if (asked.length) text += ` ${asked.map((h) => `${hazardName(h.key).replace(/^\w/, (m) => m.toUpperCase())}: ${h.rating === "No Rating" ? "no rating for this tract" : `${h.rating} (${Math.round(h.score)})`}`).join(". ")}.`;
  const extra = drivers.filter((d) => !asked.includes(d));
  if (extra.length) text += ` ${asked.length ? "Other notable" : "The main"} drivers: ${extra.map((h) => `${hazardName(h.key)} (${h.rating})`).join(", ")}.`;
  const shown = [...asked, ...extra].slice(0, 3);
  return {
    tool: "get_climate", title: "Natural hazard risk", text,
    facts: [{ label: "Overall", value: `${c.risk_rating} · ${Math.round(c.risk_score)}/100` }, ...shown.map((h) => ({ label: hazardName(h.key).replace(/^\w/, (m) => m.toUpperCase()), value: h.rating === "No Rating" ? "No rating" : `${h.rating} · ${Math.round(h.score)}` }))],
    source: `FEMA National Risk Index (${c.nri_version}), census tract. Higher score means more relative risk.`,
  };
}

function marketAnswer(nb) {
  const z = nb.housing?.zip, co = nb.housing?.county;
  if (!z) return { tool: "get_neighborhood", args: "sections: [housing]", title: "Housing market", text: "No recent ZIP-level market data for this address.", facts: [] };
  const text = `In ZIP ${z.geoid}, the median sale price was ${money(z.median_sale_price)} (${z.median_sale_price_yoy >= 0 ? "up" : "down"} ${frac(Math.abs(z.median_sale_price_yoy))} year over year). Homes sold in a median ${z.median_dom} days, ${frac(z.sold_above_list, 0)} went over list price, and they sold at ${frac(z.avg_sale_to_list)} of asking on average.` +
    (co ? ` The ${nb.location?.county?.name ?? ""} County median was ${money(co.median_sale_price)}.` : "");
  return {
    tool: "get_neighborhood", args: "sections: [housing]", title: "Housing market", text,
    facts: [
      { label: "Median sale price", value: money(z.median_sale_price) },
      { label: "Year over year", value: `${z.median_sale_price_yoy >= 0 ? "+" : "−"}${frac(Math.abs(z.median_sale_price_yoy))}` },
      { label: "Median days on market", value: String(z.median_dom) },
      { label: "Sold above list", value: frac(z.sold_above_list, 0) },
    ],
    source: `Redfin market data, ${z.period_duration}-day window ending ${z.period_end}.`,
  };
}

const AMENITY_LABELS = { grocery: "Grocery", restaurant: "Restaurant", park: "Park", pharmacy: "Pharmacy", gym: "Gym", daycare: "Daycare", hospital: "Hospital" };
const AMENITY_PLURAL = { grocery: "grocery stores", restaurant: "restaurants", park: "parks", pharmacy: "pharmacies", gym: "gyms", daycare: "daycares", hospital: "hospitals" };
function amenitiesAnswer(nb, q) {
  const a = nb.amenities;
  if (!a) return { tool: "get_neighborhood", args: "sections: [amenities]", title: "Nearby", text: "No amenity data for this address.", facts: [] };
  let keys = Object.keys(AMENITY_LABELS);
  const asked = keys.filter((k) => new RegExp(k === "restaurant" ? "restaurant|food|eat|coffee" : k === "grocery" ? "grocer" : k === "gym" ? "gym|fitness" : k === "daycare" ? "daycare|preschool" : k, "i").test(q));
  if (asked.length) keys = asked;
  const near = keys.map((k) => a.nearest?.[k] && { k, n: a.nearest[k] }).filter(Boolean);
  const text = near.slice(0, 4).map(({ k, n }) => `The nearest ${k === "grocery" ? "grocery store" : AMENITY_LABELS[k].toLowerCase()} is ${n.name}, ${mi(n.distance_miles)} away`).join(". ") + "." +
    ` Within ${a.miles} miles there are ${keys.slice(0, 4).map((k) => `${(a.counts?.[k] ?? 0).toLocaleString("en-US")} ${AMENITY_PLURAL[k]}`).join(", ")}.`;
  return {
    tool: "get_neighborhood", args: "sections: [amenities]", title: "Nearby", text,
    facts: near.slice(0, 4).map(({ k, n }) => ({ label: AMENITY_LABELS[k], value: `${n.name} · ${mi(n.distance_miles)}` })),
    source: "Overture Maps places, via Dream Neighborhood Data.",
  };
}

function peopleAnswer(nb) {
  const c = nb.census;
  if (!c) return { tool: "get_census", title: "Census profile", text: "No census profile for this address.", facts: [] };
  const text = `In this census tract, the median household income is ${money(c.median_household_income)}, ${pct(c.bachelors_degree_or_higher)} of adults hold a bachelor's degree or higher, and ${pct(c.owner_occupied_percent)} of homes are owner-occupied. Median rent is ${money(c.median_rental_price)} a month.`;
  return {
    tool: "get_census", title: "Census profile", text,
    facts: [
      { label: "Median household income", value: money(c.median_household_income) },
      { label: "Bachelor's or higher", value: pct(c.bachelors_degree_or_higher) },
      { label: "Owner-occupied", value: pct(c.owner_occupied_percent) },
      { label: "Median rent", value: `${money(c.median_rental_price)}/mo` },
    ],
    source: `U.S. Census Bureau ACS 5-year estimates (${c.vintage}), census tract.`,
  };
}

function historyAnswer(h) {
  const fact = (h.fun_facts || []).find((f) => !/^Nickname|Birthplace/i.test(f)) || (h.fun_facts || [])[0];
  const text = `${firstSentences(h.history || h.summary, 2)}${fact ? ` Fun fact: ${fact}` : ""}`;
  return { tool: "get_city_history", title: `History of ${h.place?.name ?? "the area"}`, text, facts: [], source: h.attribution };
}

function overviewAnswer(nb) {
  const s = schoolsAnswer(nb), m = marketAnswer(nb), r = riskAnswer(nb), a = amenitiesAnswer(nb, "grocery park");
  const z = nb.housing?.zip;
  const text = [
    s.facts[0] ? `Nearest public school: ${s.facts[0].label} (${s.facts[0].value}).` : "",
    z ? `ZIP ${z.geoid} median sale price ${money(z.median_sale_price)}, ${z.median_dom} days on market.` : "",
    nb.climate?.tract ? `FEMA overall risk: ${nb.climate.tract.risk_rating}.` : "",
    a.facts.length ? `Closest grocery: ${a.facts[0].value}.` : "",
  ].filter(Boolean).join(" ");
  return { tool: "get_neighborhood", title: "Neighborhood snapshot", text: text + " Ask about schools, safety, flood or fire risk, prices, parks or history for more.", facts: [], source: "Dream Neighborhood Data (Census ACS, FEMA NRI, Redfin, NCES, Overture Maps)." };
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
  const facts = places.map((p) => {
    const d = milesBetween(a, p.location);
    const f = p.features || {};
    const bits = [f.median_sale_price != null ? `${money(f.median_sale_price)} median sale (ZIP)` : f.median_home_value != null ? `${money(f.median_home_value)} median value` : null,
      f.violent_crime_per_1k != null ? `${num1(f.violent_crime_per_1k)} violent crimes per 1k` : null].filter(Boolean);
    return { label: tractLabel(p.location), value: d != null ? `${mi(d)} away` : "Nearby", sub: bits.join(" · ") || null };
  });
  const text = `The ${places.length} neighborhoods most like the one around ${addrStreet}${metro ? ` in the ${String(metro).split(/[;,]/)[0]} area` : ""} are ${listJoin(facts.map((f) => `${f.label}${f.value !== "Nearby" ? ` (${f.value})` : ""}`))}. ${SIMILAR_NOTE}`;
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
  const rows = FEATURE_ROWS.filter(([, fn]) => cols.some((c) => fn(c.f) !== "n/a"));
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

  const isReligiousSchool = RELIGIOUS_SCHOOL.test(q);
  const isDistrictCompare = /school|district/i.test(q) && COMPARE.test(q) && !isReligiousSchool;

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

  if (PROTECTED_Q.test(q) || DEMOGRAPHIC_Q.test(q)) {
    return json({
      address, compliant: true, topics: [],
      answers: [{
        tool: null, title: "Who lives here isn't something this data answers",
        text: "Dream Neighborhood Data doesn't answer who lives in an area. Under fair housing rules it has no breakdowns by race, ethnicity, religion, national origin, sex, age, disability or family status. I can tell you about schools, safety, flood and fire risk, home prices, nearby places, local history, and similar neighborhoods.",
        facts: [],
      }],
    });
  }

  const topics = route(q);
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
        case "amenities": return amenitiesAnswer(nb, q);
        case "people": return peopleAnswer(nb);
        case "history": return historyAnswer(hist);
        case "commute": return commuteNote(nb);
        case "similar": return similarAnswer(sim, p.address);
        case "compare": return compareAnswer(sim, p.address);
        default: return overviewAnswer(nb);
      }
    });
    return json({ address, live: true, topics: topics.filter((t) => t !== "overview"), answers });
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
