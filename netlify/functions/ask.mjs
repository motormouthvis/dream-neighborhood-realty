// "Ask the Neighborhood" — server-side bridge to Dream Neighborhood Data.
//
// The browser never sees the API key. This function:
//   1. accepts { question, listing } where `listing` is one of this site's
//      listing slugs (an allowlist, so the endpoint can't be used as a free
//      open proxy for arbitrary addresses),
//   2. routes the question to the matching Dream Neighborhood Data tools
//      (the same tools an AI assistant calls over MCP),
//   3. calls the REST API server-side with DN_DATA_API_KEY (a fair-housing
//      compliant key stored as a Netlify environment variable), and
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
  { id: "schools", re: /school|elementary|middle school|high school|kindergarten|education|teacher|district|kids? (go|attend)/i },
  { id: "safety", re: /crime|safe|safety|danger|violent|theft|burglar|police/i },
  { id: "risk", re: /flood|fire|wildfire|climate|risk|hazard|heat|storm|wind|insurance|natural disaster/i },
  { id: "market", re: /price|market|sell|sold|value|worth|apprecia|days on market|inventory|invest|bidding|over asking|list price/i },
  { id: "amenities", re: /grocery|groceries|coffee|restaurant|food|eat|park|gym|fitness|pharmacy|hospital|daycare|preschool|shop|errand|nearby|close to|walkab/i },
  { id: "people", re: /income|earn|educat|degree|college|rent|renter|own(er|ership)?|homeowner|population|dense|density|employ/i },
  { id: "history", re: /history|historic|founded|famous|notable|fun fact|story|past/i },
];
const PROTECTED_Q = /\b(race|racial|ethnic|ethnicity|white|black|african|asian|hispanic|latino|latina|latinx|jewish|muslim|christian|religio|church|mosque|synagogue|immigrant|national origin|nationality|language|speak english|gender|male|female|men|women|gay|lgbt|old people|elderly|retirees|young people|families with (kids|children)|kid-free|adults only|disab)\b/i;

function route(q) {
  const ids = TOPICS.filter((t) => t.re.test(q)).map((t) => t.id);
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
    source: `U.S. Census Bureau ACS 5-year estimates (${c.vintage}), census tract. Fair-housing compliant: no race, ethnicity, sex, age or family-status fields.`,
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

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

export default async (req, context) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "anon";
  if (limited(ip)) return json({ error: "rate_limited", message: "Too many questions at once. Give it a few seconds." }, 429);

  let body;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const q = String(body?.question || "").trim().slice(0, MAX_Q);
  const p = properties.find((x) => x.slug === body?.listing);
  if (!q) return json({ error: "bad_request", message: "Ask a question first." }, 400);
  if (!p) return json({ error: "unknown_listing" }, 400);
  const address = fullAddress(p);

  if (PROTECTED_Q.test(q)) {
    return json({
      address, compliant: true,
      answers: [{
        tool: null, title: "Fair housing",
        text: "Dream Neighborhood Data runs in fair-housing compliant mode, so it doesn't describe who lives in a neighborhood by race, ethnicity, religion, national origin, sex, age or family status. I can tell you about schools, safety, natural hazard risk, the housing market, nearby places, census income and education figures, and local history.",
        facts: [],
      }],
    });
  }

  const topics = route(q);
  try {
    const needsNb = topics.some((t) => t !== "history");
    const [nb, hist] = await Promise.all([
      needsNb ? dn("neighborhood/", { address }) : null,
      topics.includes("history") ? dn("city-history/", { address }) : null,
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
        default: return overviewAnswer(nb);
      }
    });
    return json({ address, compliant: true, live: true, answers });
  } catch (e) {
    const code = String(e?.message || "error");
    return json({ error: code === "not_configured" ? "not_configured" : "upstream", message: "Live neighborhood data is unavailable right now. Please try again in a moment." }, 502);
  }
};

export const config = { path: "/api/ask" };
