// "Ask the Neighborhood" — server-side bridge to Dream Neighborhood Data.
//
// The browser never sees the API key, and the key is never put in a URL.
// This function:
//   1. accepts { question, address } for any US street address, or
//      { question, listing } for a slug in src/data/properties.js (the
//      on-site card's picker, including "custom:" plus a typed address).
//      Usage is governed by DN_DATA_API_KEY and that key's monthly allowance.
//   2. refuses other websites via an Origin check (this site, its Netlify
//      previews, and ALLOWED_ORIGINS) and a small per-IP burst limit, so
//      the endpoint is not an open proxy.
//   3. routes the question to Dream Neighborhood Data tools and calls the
//      REST API server-side with the key in the Authorization header.
//   4. returns a short, readable answer. A missing key, a rejected key,
//      and a used-up monthly allowance each get their own message.
//
// Compliant mode only: the API already omits protected-class fields for a
// compliant key; we also strip them here as a second line of defence and
// never surface demographic breakdowns.
import { properties, fullAddress } from "../../src/data/properties.js";
import { acceptUsAddress, BAD_ADDRESS_MESSAGE } from "./us-address.mjs";
import { classifyUpstream, publicApiError } from "./upstream-error.mjs";

const BASE = (process.env.DN_DATA_API_BASE || "https://data.dreamneighborhood.com/api/v1").replace(/\/+$/, "");
const MAX_Q = 300;

// Fields that must never be shown, even if a response ever contained them.
const PROTECTED = new Set([
  "percentage_white", "percentage_african_american", "percentage_native_american",
  "percentage_asian", "percentage_native_hawaiian", "percentage_other_race",
  "percentage_two_races", "percentage_hispanic",
  "percentage_male", "percentage_female", "enrollment_male", "enrollment_female",
  "enrollment_sex_unknown", "enrollment_male_pct", "enrollment_female_pct",
  "enrollment_sex_unknown_pct",
  "demographics",
]);
// Pattern backstop for protected-looking keys that aren't in the list above.
// Median age, the under-18 share, English and US-born shares are shown on the
// Demographics card, so those exact keys are not stripped. Race, ethnicity,
// sex and religion still are. fluent_english_percentage and born_in_usa_percentage
// are not in this pattern; they pass through when dn-data returns them.
const PROTECTED_KEY = /^(?!percentage_under_18$|pct_under_18$|median_age$|fluent_english_percentage$|born_in_usa_percentage$|born_in_the_united_states$|speaks_english_less_than_very_well$|speaks_english_less_than_very_well_percent$)(median_age|age_|pct_age|percentage_age|percent_age|percentage_(under|over)_|pct_(under|over)_|percent_(under|over)_|percentage_(married|single|foreign|female|male)|married_|single_parent|households_with_(children|kids)|family_households|nonfamily|foreign_born|race_|ethnicity)/;
const scrub = (v) => {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!PROTECTED.has(k) && !PROTECTED_KEY.test(k)) o[k] = scrub(x);
    return o;
  }
  return v;
};

// Small per-instance cache so repeated questions don't re-bill the allowance.
const cache = new Map();
const TTL = 6 * 60 * 60 * 1000;
const PLACEHOLDER_KEY = "your-dream-neighborhood-api-key";

class ApiError extends Error {
  constructor(kind, extra) {
    super(kind);
    this.kind = kind;
    if (extra && extra.reset) this.reset = extra.reset;
  }
}

async function dn(path, params) {
  const key = String(process.env.DN_DATA_API_KEY || "").trim();
  if (!key || key === PLACEHOLDER_KEY) throw new ApiError("not_configured");
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE}/${path}?${qs}`;
  if (url.includes(key)) throw new ApiError("upstream");
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const r = await fetch(url, {
    headers: { Authorization: `Api-Key ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    const classified = classifyUpstream(r.status, text);
    throw new ApiError(classified.kind, { reset: classified.reset });
  }
  const v = scrub(await r.json());
  cache.set(url, { t: Date.now(), v });
  return v;
}

function apiFailure(e) {
  const kind = e instanceof ApiError ? e.kind : "upstream";
  const body = publicApiError(kind, e && e.reset);
  return json({ error: body.error, message: body.message }, body.status);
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

// ---------- question normalising + typo repair ----------
// Lower-case, strip punctuation ("Trader Joe's" -> "trader joes"), then repair
// the common misspellings buyers type ("scools", "saftey", "restaraunts").
const TYPOS = {
  scool: "school", scools: "schools", shcool: "school", shcools: "schools", skool: "school", skools: "schools", schol: "school", schols: "schools",
  saftey: "safety", safty: "safety", saftety: "safety", safe3: "safe", crim: "crime", crimee: "crime", crimes: "crime", crme: "crime",
  restaraunt: "restaurant", restaraunts: "restaurants", resturant: "restaurant", resturants: "restaurants", restraunt: "restaurant", restraunts: "restaurants",
  avrage: "average", averge: "average", avarage: "average", averege: "average", avg: "average", medain: "median", mdian: "median", medien: "median",
  hospitl: "hospital", pharmcy: "pharmacy", farmacy: "pharmacy", grocerys: "groceries", grocry: "grocery", comute: "commute", commmute: "commute",
  taxs: "taxes", flod: "flood", flud: "flood", wildfir: "wildfire", demograpics: "demographics", demographcs: "demographics",
  incom: "income", incomee: "income", histroy: "history", histry: "history", simlar: "similar", similiar: "similar", simular: "similar",
  neigborhood: "neighborhood", neighbourhood: "neighborhood", nieghborhood: "neighborhood", neighborhod: "neighborhood", nabe: "neighborhood",
};
const VOCAB = ["school", "schools", "elementary", "kindergarten", "safety", "dangerous", "violent", "burglary", "average", "median", "restaurant", "restaurants", "neighborhood", "neighborhoods", "groceries", "grocery", "commute", "commuting", "transit", "history", "historic", "similar", "compare", "comparison", "summary", "overview", "income", "employment", "unemployment", "education", "population", "amenities", "hospital", "hospitals", "pharmacy", "pharmacies", "walkable", "demographics", "residents", "retirees", "seniors", "families", "children", "millennials", "diverse", "diversity", "parking", "weather", "politics", "property", "insurance", "earthquake", "hurricane", "tornado", "proficiency", "flooding", "wildfire", "climate", "housing", "expensive", "affordable", "downtown", "traffic", "daycare", "preschool", "private", "charter", "district", "homeownership", "renters", "utilities", "internet", "pollution", "nightlife", "bedrooms", "mortgage", "playground", "shopping", "coffee", "market", "transportation", "temperature", "religion", "ethnicity", "disability", "immigrants", "language", "languages", "wheelchair", "neighbors", "college", "degree", "poverty", "wealthy", "density", "crowded", "famous", "founded", "similar", "alternatives", "average", "percentage", "percent", "teachers", "ratings", "scores", "reading", "science", "graduation", "pharmacies", "supermarket", "gym", "fitness", "yoga"];
const VOCAB_SET = new Set(VOCAB);
// Damerau-Levenshtein (optimal string alignment) distance.
function editDistance(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}
function fixWord(w) {
  if (TYPOS[w]) return TYPOS[w];
  if (w.length < 6 || VOCAB_SET.has(w) || !/^[a-z]+$/.test(w)) return w;
  const max = w.length >= 9 ? 2 : 1;
  let best = null, bd = max + 1;
  for (const v of VOCAB) {
    if (Math.abs(v.length - w.length) > max) continue;
    const dist = editDistance(w, v);
    if (dist < bd) { bd = dist; best = v; }
  }
  return best && bd <= max ? best : w;
}
function normalize(raw) {
  const s = String(raw || "").toLowerCase()
    .replace(/[\u2018\u2019\u00b4`]/g, "'").replace(/&/g, " and ")
    .replace(/'s\b/g, "s").replace(/'/g, "")
    .replace(/[^a-z0-9+% ]+/g, " ").replace(/\s+/g, " ").trim();
  return s.split(" ").map(fixWord).join(" ");
}

// ---------- intent routing ----------
// Words that would be misread are neutralised first (home age vs. resident
// age, "single family" vs. "singles", "Asian restaurants" vs. a people
// question, "sex offender registry" vs. a protected class).
const ETHNIC_FOOD = /\b(asian|mexican|chinese|korean|japanese|thai|italian|indian|vietnamese|latin|latino|hispanic|african|ethnic|kosher|halal|persian|arab|jewish|soul|black owned|southern)\s+(restaurants?|food|cuisine|groceries|grocery( stores?)?|markets?|bakeries|bakery|shops?|cafes?|eateries|dining|spots?)\b/g;
const HOME_NOUN = "homes?|houses?|buildings?|roofs?|properties|property|construction|housing|plumbing|wiring|hvac|furnace|appliances?|pipes?|infrastructure|building stock|windows?|siding";
const NEUTRAL = [
  [/\brenters? (vs|versus|or|and) (owners?|homeowners?)\b|\b(owners?|homeowners?) (vs|versus|or|and) renters?\b/g, " renters owners "],
  [/\bprice history\b/g, " price trends "],
  [/\b(vs|versus|compared to|relative to) (the )?(asking|list|listing|ask|original|sale)( price)?\b/g, " "],
  [/\b(job|labou?r|employment|work) market\b/g, " jobs "],
  [/\bhigh school (graduates?|diplomas?|dropouts?)\b/g, " graduates "],
  [ETHNIC_FOOD, " restaurants "],
  [/\bsex offenders?( registry| registries| list)?\b/g, " sexoffenders "],
  [/\bsingle family\b/g, " singlefamily "],
  [/\b(white|blue) collar\b/g, " workforce "],
  [/\b(dual language|language immersion|bilingual education|bilingual programs?|immersion)\b/g, " school "],
  [/\b(walk|transit|bike) scores?\b/g, " walkable "],
  [/\brent (vs|versus|or) (buy|own)\w*|\b(buy|buying|own|owning) (vs|versus|or) rent\w*|\bbuy or rent\b|\brent or buy\b/g, " rent buy market "],
  [new RegExp("\\bwhen was (this|the|that) (house|home|property|building|place) (built|constructed)\\b|\\b(ages?|age) of (the |this |these |those |a |an )?(" + HOME_NOUN + ")\\b|\\b(" + HOME_NOUN + ") ages?\\b|\\bhow old (are|is) (the |this |these |those |that )?(" + HOME_NOUN + ")\\b|\\bhow old (are|is) (it|they) (inside|really)\\b", "g"), " homeage "],
  [/\bhow old (is|are) (this|the|that) (neighbou?rhood|area|city|town|place|community|district)\b|\bage of (this|the) (neighbou?rhood|area|city|town)\b|\bhow long has (this|the|it) (neighbou?rhood|area|city|town)? ?been (here|around)\b/g, " history "],
];
// Resident age and the share under 18. These route to the Demographics
// briefing, which shows the census fields dn-data returns.
const AGE_Q = /\b(average|avg|median|mean|typical|overall)\s+ages?( of (the |all |local )?(residents?|people|homeowners?|owners?|buyers?|renters?|households?|neighbou?rs?|locals?|population|citizens|folks))?\b|\bages? (of|for) (the |all )?(residents?|people|homeowners?|owners?|buyers?|renters?|households?|neighbou?rs?|locals?|population|citizens|folks)\b|\bage (distribution|breakdown|groups?|range|demographics?|makeup|mix|profile|statistics|stats)\b|\bhow old (are|is) (the |all the |most |most of the )?(residents?|people|folks|everyone|everybody|neighbou?rs?|owners?|homeowners?|buyers?|population|community|locals?|households?|citizens)\b|\bunder 18\b|\bunder eighteen\b|\bminors\b|\b(percent|percentage|share|number|proportion|how many|how much) (of )?(the )?(kids|children|minors|youth|teens|teenagers)\b|\bhow many (kids|children|minors|teens|teenagers) (live|are|there)\b|\bages?\b|\baged\b/;
const AGE_Q_G = new RegExp(AGE_Q.source, "g");
// Protected classes (race, ethnicity, religion, national origin, sex,
// disability, family status) plus "who lives here" profile questions.
const FH_Q = new RegExp("\\b(" + [
  "race", "racial", "racially", "ethnic", "ethnicity", "ethnicities", "white", "black", "african", "african american", "asian", "hispanic", "latino", "latina", "latinx", "latin american", "caucasian",
  "jewish", "jews", "muslim", "muslims", "christian", "christians", "catholic", "catholics", "hindu", "hindus", "mormon", "mormons", "buddhist", "religion", "religions", "religious", "church", "churches", "mosque", "mosques", "synagogue", "synagogues", "worship", "places of worship",
  "immigrant", "immigrants", "immigration", "foreign born", "foreigners", "expats", "national origin", "nationality", "nationalities", "native born", "born in the us", "native american", "native americans", "language", "languages", "bilingual", "spanish speaking", "speak spanish", "speak english", "english speakers", "english speaking",
  "gender", "male", "female", "men", "women", "woman", "sex", "gay", "lesbian", "lgbt", "lgbtq", "lgbtq+", "lgbtqia", "queer", "transgender", "same sex",
  "disabled", "disability", "disabilities", "handicap", "handicapped", "wheelchair", "wheelchairs",
  "minority", "minorities", "diverse", "diversity", "demographic", "demographics", "demographic makeup", "racial makeup", "racial composition",
].map((w) => w.replace(/[+]/g, "\\+")).join("|") + ")(?=\\b|\\s|$)", "i");
const PEOPLE_Q = /\bwho (lives|live|moves|else lives)\b|\bwho s (here|around|living|my neighbou?rs?)\b|\bwho are (my|the) neighbou?rs\b|\b(what|which) (kind|kinds|type|types|sort|sorts) of (people|folks|neighbou?rs|residents|families|crowd)\b|\bthe (people|folks|neighbou?rs|crowd) (here|there|like|are like|around)\b|\bpeople like (me|us|you)\b|\bmy kind of (people|folks|neighbou?rs)\b|\bneighbou?rs like\b|\bwhat are the (people|neighbou?rs|residents) like\b|\bhow are the (people|neighbou?rs|residents)\b|\bmakeup of\b|\bwho is the (typical|average)\b|\btypical (resident|neighbou?r|homeowner|person|buyer)s?\b|\bwho would my neighbou?rs\b|\bnational origins?\b|\b(chinese|korean|mexican|indian|irish|italian|russian|vietnamese|filipino|persian|arab|polish|german|japanese|thai|cuban|puerto rican)s? (population|people|community|residents|neighbou?rs|families|americans|immigrants)\b|\b(population|percent|percentage|share|number) of (chinese|korean|mexican|indian|irish|italian|russian|vietnamese|filipino|persian|arab|polish|german|japanese|thai|cuban)\b/;
// Family status and age-group "who lives here" profiles.
const FAMILY_Q = /\bfamilies\b|^(a )?family$|\bfamily (friendly|oriented|neighbou?rhood|community|focused|centered|area|vibe)\b|\b(kid|kids|child|children) friendly\b|\bgood for (kids|children|families|a family|family|young kids|small kids|raising)\b|\b(raise|raising) (a |my |our )?(kids|children|family|a family)\b|\b(have|having) (kids|children)\b|\bchild ?less\b|\bchild ?free\b|\bkid ?free\b|\bno (kids|children)\b|\bwithout (kids|children)\b|\badults? only\b|\badult communit(y|ies)\b|\bsingles\b|\bsingle (people|adults?|professionals?|person|men|women|parents?|moms?|dads?)\b|\bmarried\b|\bmarriage\b|\bcouples\b|\bnewlyweds?\b|\bhouseholds? with\b|\bhousehold (size|types?|makeup|composition)\b|\bfamily (size|status|makeup)\b|\bfamilial\b|\bpregnan\w*\b|\bdivorc\w*\b|\bwidow\w*\b/;
const AGEGROUP_Q = /\bretirees?\b|\bretired\b|\bretirement (community|communities|town|area|home|homes)\b|\bretire\b|\bseniors?\b(?! (high|year|class|prom|yearbook))|\bsenior (citizens?|living|community|communities|housing|friendly)\b|\belderly\b|\b(old|older|aging|ageing) (people|folks|residents|crowd|population|couples|adults|generation)\b|\byoung (people|professionals?|adults?|families|couples|crowd|folks|residents|singles|renters|buyers)\b|\byounger (people|crowd|residents|folks|adults|generation)\b|\byouthful\b|\bmillennials?\b|\bgen z\b|\bgenz\b|\bgen x\b|\bgenx\b|\bgen alpha\b|\bboomers?\b|\bbaby boomers?\b|\bgenerations?\b|\bempty nesters?\b|\b55 ?(plus|\+)(?=\s|$)|\bover 55\b|\bactive adult\b|\bcollege students\b|\bgrad students\b|\bretiree\b|\bkids? ?(crowd|population)\b|\bhipsters?\b|\byuppies\b|\bboomer\b/;

const RELIGIOUS_SCHOOL = /\b(catholic|parochial|christian|religious|faith based|church|jewish|lutheran|episcopal|islamic|muslim|baptist|methodist|orthodox|hebrew|yeshiva|montessori)\b.*\bschools?\b|\bschools?\b.*\b(catholic|parochial|christian|religious|faith based|jewish|lutheran|episcopal|islamic|baptist|methodist)\b/;
const COMPARE = /\bcompar(e|es|ed|ing|ison|isons)\b|\bside by side\b|\bversus\b|\bvs\b/;

// Things the data doesn't hold. Each is stripped from the question (so its
// words can't be mistaken for a topic) and named in the "not covered" card.
const OOS = [
  ["property taxes", /\b(property |real estate |home |house |sales |income |local |school )?tax(es|ation)?\b|\btax rates?\b|\bmill(age)? rates?\b|\bassessed (value|valuation)s?\b/],
  ["HOA fees", /\bhoas?\b|\bhomeowners? associations?\b|\bassociation fees?\b|\bcondo fees?\b|\bmaintenance fees?\b|\bmello roos\b|\bcc ?and ?rs\b/],
  ["mortgage and interest rates", /\bmortgages?\b|\binterest rates?\b|\bloans?\b|\bdown payments?\b|\bclosing costs?\b|\bfinancing\b|\bpre ?approv\w*\b|\brefinanc\w*\b|\bapr\b|\blenders?\b/],
  ["insurance costs", /\b(home|homeowners?|house|renters?|car|auto) insurance( costs?| rates?| premiums?| prices?)?\b|\binsurance (costs?|rates?|premiums?|quotes?|prices?)\b|(?<!flood |fire |wildfire |hazard )\binsurance\b/],
  ["zoning and building permits", /\bzoning\b|\bzoned\b|\bland use\b|\bpermits?\b|\bsetbacks?\b|\badus?\b|\baccessory dwelling\b|\bbuilding codes?\b|\bvariances?\b|\bdevelopment plans?\b|\bupcoming development\b|\bnew construction\b|\bconstruction (nearby|projects?)\b/],
  ["parking", /\b(street |garage |guest |overnight |permit |free )?parking\b|\bgarages?\b|\bdriveways?\b|\bcarports?\b/],
  ["noise levels", /\b(airport|freeway|highway|train|traffic|street|road|construction|plane) noise\b|\bnoise\b|\bnoisy\b|\bloud\b|\bquiet\b|\bpeaceful\b|\bcalm\b|\bserene\b|\btranquil\b|\bflight paths?\b|\bairplanes?\b|\bbusy streets?\b|\bpeace and quiet\b/],
  ["internet and cell service", /\binternet\b|\bwifi\b|\bwi fi\b|\bfiber\b|\bbroadband\b|\bcell (service|coverage|signal|reception|phone)\b|\b[345]g\b|\bisps?\b|\bcable tv\b|\bstreaming\b|\bmbps\b|\bgig(abit)?\b|\bconnectivity\b|\breception\b|\bspectrum\b|\bcomcast\b|\bat and t\b/],
  ["weather and climate conditions", /\bweather\b|\btemperatures?\b|\brain(fall|y)?\b|\bsnow(fall|y)?\b|\bhumid\w*\b|\bsunny\b|\bsunshine\b|\bseasons?\b|\bwinters?\b|\bsummers?\b|\bhow (hot|cold|warm)\b|\bclimate\b(?! (risk|change|hazard|score|danger))|\bprecipitation\b|\bfog\w*\b|\bmicroclimate\b/],
  ["air and water quality", /\bair quality\b|\bpollution\b|\bsmog\b|\baqi\b|\bpollen\b|\ballergens?\b|\bwater quality\b|\bcontamination\b|\bsuperfund\b|\btoxic\b|\bradon\b|\blead (pipes?|paint)\b|\bdrinking water\b/],
  ["politics and voting", /\bpolitic\w*\b|\bvote\b|\bvotes\b|\bvoting\b|\bvoters?\b|\belections?\b|\bpresidential\b|\bcandidates?\b|\brepublican\w*\b|\bdemocrat\w*\b|\bconservative\w*\b|\bliberal\w*\b|\bred or blue\b|\bred state\b|\bblue state\b|\bswing (state|district)\b|\bleft or right\b|\bpartisan\b|\bmayor\b|\bcity council\b|\bcouncil ?(member|district)\b|\btrump\b|\bbiden\b/],
  ["nightlife", /\bnightlife\b|\bnight life\b|\bbars?\b|\bclubs?\b|\bpubs?\b|\bbreweries\b|\bbrewery\b|\btaverns?\b|\bcocktails?\b|\bmusic venues?\b|\bconcerts?\b|\blive music\b|\bdancing\b|\bnight spots?\b|\bparty scene\b/],
  ["sex offender registries", /\bsexoffenders?\b/],
  ["bedrooms, square footage and other home details", new RegExp("\\bhomeage\\b|\\bbedrooms?\\b|\\bbeds\\b|\\bbathrooms?\\b|\\bbaths?\\b|(?<!per )\\bsquare (feet|foot|footage)\\b|(?<!per )\\bsq ?ft\\b|\\bsqft\\b|\\blot (size|sizes)\\b|\\bacres?\\b|\\byear built\\b|\\bbuilt in\\b|\\broofs?\\b|\\bhvac\\b|\\bfoundation\\b|\\bpools?\\b|\\bbasements?\\b|\\byards?\\b|\\bbackyard\\b|\\bfloor ?plans?\\b|\\brenovat\\w*|\\bremodel\\w*|\\bappliances?\\b|\\bkitchens?\\b|\\blisting agents?\\b|\\bopen houses?\\b|\\bshowings?\\b|\\bhow many floors\\b|\\bstories\\b|\\bmls\\b|\\bfurnished\\b|\\bfixer\\b|\\bmove in ready\\b|\\binspections?\\b|\\bappraisals?\\b|\\bhome warranty\\b|\\bwindows\\b")],
  ["trash pickup and utilities", /\btrash\b|\bgarbage\b|\brecycl\w*\b|\bpickup day\b|\bwaste\b|\bsewer\b|\bseptic\b|\butilit\w*( costs?| bills?| prices?)?\b|\belectric (bill|rates?|company)\b|\bwater (bill|rates?)\b|\bgas (bill|company)\b|\bpower outages?\b|\bwater pressure\b|\bwell water\b/],
  ["short-term rental and landlord rules", /\bairbnb\b|\bvrbo\b|\bshort term rentals?\b|\bshort term\b|\bvacation rentals?\b|\bstr\b|\brental rules\b|\brental restrictions?\b|\brent control\b|\blandlords?\b|\btenants?\b|\blease\b|\bsubletting\b|\brent stabiliz\w*\b/],
  ["EV charging and solar", /\bev\b|\bev charg\w*\b|\belectric vehicles?\b|\bcharging stations?\b|\bsolar\w*\b|\bheat pump\b|\bwind turbine\b|\benergy (efficiency|costs?|bills?)\b|\bgreen energy\b|\bpowerwall\b|\btesla\b/],
  ["pets and dog parks", /\bdog parks?\b|\bpets?\b|\bdogs?\b|\bcats?\b|\bvets?\b|\bveterinar\w*\b|\bgroomers?\b|\bleash\b|\bpuppy\b|\bpuppies\b/],
  ["investment returns", /\bcap rates?\b|\broi\b|\brental (income|yield)\b|\bcash flow\b/],
  ["other kinds of places (libraries, banks, fire stations, theaters and so on)", /\blibrar(y|ies)\b|\bmuseums?\b|\btheat(er|re)s?\b|\bcinemas?\b|\bmovies?\b|\bbanks?\b|\batms?\b|\bgas stations?\b|\bpost offices?\b|\bhardware stores?\b|\bbookstores?\b|\bsalons?\b|\bbarbers?\b|\bdentists?\b|\bdoctors? offices?\b|\bfire (station|department|dept)s?\b|\bpolice stations?\b|\bemergency (services|response)\b|\buniversit(y|ies)\b|\bcolleges? (nearby|near|close)\b|\bcommunity centers?\b|\bgolf\b|\bbeach(es)?\b|\bocean\b|\bmountains?\b|\bski(ing)?\b|\bfarmers? markets?\b|\bflea markets?\b|\bchurch schools?\b/],
];
const OOS_G = OOS.map(([label, re]) => [label, re && new RegExp(re.source, "g")]);

const TOPICS = [
  { id: "commute", re: /\bcommut\w*|\bdrive time\b|\bdriving (time|distance)\b|\btraffic\b|\btransit\b|\bpublic transportation\b|\btransportation\b|\bbus(es)?\b|\btrains?\b|\bsubway\b|\bmetro\b|\blight rail\b|\bbart\b|\bfreeways?\b|\bhighways?\b|\bget to work\b|\bto downtown\b|\bdowntown\b|\bairport\b|\bhow long (does it take )?to (get|drive|walk|reach|go)\b|\bwalk to (work|downtown)\b|\bbikes?\b|\bbiking\b|\brush hour\b|\bcar (dependent|needed)\b|\bdrive to\b|\buber\b|\blyft\b/ },
  { id: "schools", re: /\bschools?\b|\bschooling\b|\belementary\b|\bkindergarten\b|\bteachers?\b|\bdistricts?\b|\bclassrooms?\b|\bstudent teacher\b|\btest scores?\b|\bgraduation\b|\bproficien\w*\b|\bmath\b|\bmaths\b|\breading (scores?|levels?|proficien\w*)\b|\bcharters?\b|\bmagnets?\b|\bacademics?\b|\bacademic\b|\bgreatschools\b|\beducation\b|\bk ?12\b|\benrollment\b|\bstandardized\b|\bsat scores?\b|\bap (classes|courses)\b|\bkids? (go|attend)\b|\bsend (my|our) (kids?|children)\b|\bimmersion\b|\bprep\b|\bpublic schools?\b|\bprivate schools?\b|\breading\b|\bscience scores?\b/ },
  { id: "safety", re: /\bcrimes?\b|\bcriminal\b|\bsafe\b|\bsafer\b|\bsafest\b|\bsafety\b|\bunsafe\b|\bdanger\w*\b|\bviolen\w*\b|\btheft\w*\b|\bburglar\w*\b|\brobber\w*\b|\bbreak ?ins?\b|\bpolice\b|\bpolicing\b|\bsketchy\b|\bshady\b|\bgangs?\b|\bmurder\w*\b|\bhomicide\w*\b|\bassault\w*\b|\bvandal\w*\b|\bshoot(ing|ings)\b|\bcarjack\w*\b|\bstolen\b|\bwalk(ing)? alone\b|\bghetto\b|\brough (area|neighbou?rhood)\b|\bbad (area|neighbou?rhood|part of town)\b|\bcrim\b|\bpackage thefts?\b|\bporch pirates?\b|\bhomeless\w*\b/ },
  { id: "risk", re: /\bflood\w*\b|\bwild ?fires?\b|\bfires?\b|\bearthquakes?\b|\bseismic\b|\bfault lines?\b|\bhurricanes?\b|\btornado(es)?\b|\bcyclones?\b|\bclimate (risk|change|hazard|score|danger)s?\b|\bnatural (disasters?|hazards?|catastrophes?)\b|\bdisasters?\b|\bhazards?\b|\brisks?\b|\brisky\b|\bheat( waves?)?\b|\bheatwaves?\b|\bwind\b|\bwindy\b|\bstorms?\b|\blightning\b|\bhail\b|\blandslides?\b|\bmudslides?\b|\bdrought\b|\btsunami\b|\bsinkholes?\b|\bsea level\b|\bstorm surge\b|\bfemas?\b|\bfloodplain\b|\bburn zones?\b|\bsmoke\b/ },
  { id: "market", re: /\bprices?\b|\bpriced\b|\bpricing\b|\bpricey\b|\bmarkets?\b|\brents?\b|\brented\b|\brenters?\b|\brenting\b|\brentals?\b|\bown\b|\bowners?\b|\bownership\b|\bowning\b|\bhomeowners?\b|\bhomeownership\b|\bbuy(ing|er|ers)?\b|\bbought\b|\bsell(ing)?\b|\bsold\b|\bvalues?\b|\bworth\b|\bdays on (the )?market\b|\binventory\b|\bbidding\b|\bover asking\b|\blist(ing)? price\b|\bafford\w*\b|\bcheap\w*\b|\bexpensive\b|\bcosts?\b|\bcost of living\b|\bhousing\b|\binvest\w*\b|\bappreciat\w*\b|\btrends?\b|\bforecasts?\b|\bpredict\w*\b|\bbubble\b|\bcrash\b|\bsupply\b|\bdemand\b|\bsale price\b|\bbargains?\b|\bppsf\b|\bper (square )?(foot|feet|sq ?ft)\b|\bbudget\b|\bnegotiat\w*\b|\bcomps\b|\bfor sale\b|\bhomes? sales?\b|\bhomes? sold\b|\bhouses? sold\b|\bprice (drops?|cuts?)\b|\bcompetitive\b|\bhow much (is|for) (a |the |this )?(house|home|place|property)\b/ },
  { id: "amenities", re: /\bgrocer(y|ies)\b|\bsupermarkets?\b|\btrader joes\b|\bwhole foods\b|\bcostco\b|\btarget\b|\bwalmart\b|\baldi\b|\bkroger\b|\bpublix\b|\bsafeway\b|\bralphs\b|\bvons\b|\bsprouts\b|\bconvenience stores?\b|\bbodegas?\b|\bcoffee\b|\bcafes?\b|\bstarbucks\b|\brestaurants?\b|\bfood\b|\beat\b|\beating\b|\beateries\b|\bdining\b|\bdinner\b|\blunch\b|\bbrunch\b|\bbreakfast\b|\bpizza\b|\bsushi\b|\btacos?\b|\btakeout\b|\btake out\b|\bbakery\b|\bbakeries\b|\bparks?\b|\bplaygrounds?\b|\btrails?\b|\bhik(e|es|ing)\b|\bgreen ?spaces?\b|\bgyms?\b|\bfitness\b|\byoga\b|\bpilates\b|\bworkout\b|\bpharmac(y|ies)\b|\bcvs\b|\bwalgreens\b|\bdrugstores?\b|\bhospitals?\b|\burgent care\b|\bclinics?\b|\bmedical\b|\bhealth ?care\b|\bdoctors?\b|\bdaycares?\b|\bday cares?\b|\bchild ?care\b|\bpreschools?\b|\bpre ?school\b|\bnursery\b|\bshop(s|ping)?\b|\bstores?\b|\bmalls?\b|\berrands?\b|\bwalkab\w*|\bwalkable\b|\bwalking distance\b|\bwalk to\b|\bthings to do\b|\bwhat to do\b|\bentertainment\b|\bactivities\b|\battractions\b|\bamenit\w*\b|\bwhats (around|near)\b|\bwhat is (around|near)\b|\bpedestrian\b|\bfun\b(?! facts?)|\bcar free\b|\bcoffeeshops?\b|\blocal spots\b/ },
  { id: "people", re: /\bincomes?\b|\bearn\w*\b|\bsalar(y|ies)\b|\bwages?\b|\beducated\b|\beducation (level|attainment|and employment)\b|\beducational attainment\b|\bdegrees?\b|\bbachelors?\b|\bcollege\b|\bgraduates?\b|\bdiploma\b|\bpopulation\b|\bpopulated\b|\bdens(e|ity)\b|\bcrowd(ed|s|ing)?\b|\bhow many (people|residents|folks)\b|\bpeople live\b|\bemploy\w*\b|\bunemploy\w*\b|\bjobs?\b|\bwork ?force\b|\blabor\b|\bcareers?\b|\boccupations?\b|\bwealth\w*\b|\brich\b|\baffluent\b|\bpoor\b|\bpoverty\b|\blow income\b|\bmiddle class\b|\bupscale\b|\beconom\w*\b|\bhousehold income\b|\bcensus\b|\bpay\b|\bhigh school (diploma|graduates?)\b|\bresidents\b/ },
  { id: "history", re: /\bhistor\w*\b|\bfounded\b|\bfounding\b|\bfamous\b|\bnotable\b|\bfun facts?\b|\bstory\b|\bthe past\b|\bheritage\b|\blandmarks?\b|\bnicknames?\b|\bwhen was (it|this|the|that)\b.{0,30}\b(built|settled|established|incorporated|founded|started|created|named)\b|\borigins?\b|\bindustr(y|ies)\b|\bcity (info|information|facts)\b|\bwho founded\b|\bwhat (city|town|county|state) is this\b|\bhow (big|large) is the (city|town)\b|\bnamed after\b|\bknown for\b|\bcelebrit\w*\b|\bcounty\b|\bold town\b/ },
  { id: "similar", re: /\bsimilar\b|(?<!\b(this|the|that|what|your|an?) )\b(neighbou?rhoods?|areas?|places?|towns?) like\b|\blike this (one|neighbou?rhood|area|place)\b|\bcomparable\b|\balternatives?\b|\bother (neighbou?rhoods?|areas?)\b|\bwhere else\b|\bnearby neighbou?rhoods?\b|\bneighbou?rhoods? (near|nearby|around)\b|\bmore like\b|\bresembl\w*\b/ },
  { id: "compare", re: COMPARE },
];
// Generic "nearby" words only count when nothing more specific was asked.
const WEAK_AMENITY = /\bnearby\b|\bnear by\b|\bclose to\b|\baround here\b|\bwithin walking\b|\bnearest\b|\bclosest\b|\bnear\b|\baround\b|\bwalk\b|\bwalking\b|\bstores\b/;
// "Summary" / "overview" on its own gets the Summary briefing; "a summary of
// the schools" gets the schools briefing.
const SUMMARY_Q = /\bsummar(y|ies|ize|ise)\b|\boverview\b|\bsnapshot\b|\bat a glance\b|\bbig picture\b|\btell me (about|more|everything)\b|\bwhats it like\b|\bwhat is it like\b|\bwhat its like\b|\bwhat s it like\b|\bdescribe\b|\bwhat should i know\b|\bred flags?\b|\bdeal ?breakers?\b|\bconcerns?\b|\bdrawbacks?\b|\bnegatives?\b|\bpositives?\b|\bbest part\b|\bworst part\b|\bwhat do you know\b|\bpros and cons\b|\bpros cons\b|\bupsides?\b|\bdownsides?\b|\bgood and bad\b|\bhighlights?\b|\bkey (facts|stats|numbers|points)\b|\bgeneral (info|information)\b|\b(neighbou?rhood|area) (info|information|stats|facts|profile|vibe|feel|basics|snapshot)\b|\bvibes?\b|\bgood (place|area|neighbou?rhood|spot|location)\b|\bnice (area|neighbou?rhood|place)\b|\b(live|living|move|moving) (here|there|in)\b|\babout (this|the|here|it)\b|\bneighbou?rhood\b|\binfo(rmation)?\b|\bfacts\b|\bstats\b|\bnumbers\b|\bdata\b|\bwhy (here|this)\b|\bwhat can you tell me\b|\bany(thing)? else\b|\bbasics\b|\bthe area\b|\bthis area\b|\bthis place\b|\bwhere am i\b/;
const HELP_Q = /^(hi|hello|hey|hiya|howdy|yo|sup|hola|good (morning|afternoon|evening)|thanks|thank you|thx|ok|okay|test|testing|help|hmm|hmmm|um|yes|no|cool|great|nice|bye|lol)( there| everyone| bot)?$|\bwhat can (you|i) (do|ask|help)\b|\bhow does this work\b|\bhelp me\b|\bwho are you\b|\bwhat are you\b|\bwhat is this\b(?! (area|place|neighbou?rhood|city|town|home|house|location|address|zip|street|block|community|part)\b)|\bhow do (i|you) use\b|\bwhat do you (do|cover|know about)\b|\bwhat topics\b|\bwhat questions\b|\bwhat (else )?can i ask\b/;

// Briefings a chip may ask for by name (the embed's chips).
const BRIEFINGS = ["summary", "demographics", "people", "safety", "history", "schools", "market", "amenities", "walkbike", "risk", "similar", "compare"];

// Work out what a typed question is asking. Returns
//   { kind: "religious" | "fh" | "help" | "topics" | "none", topics, labels }
// "none" means nothing the data covers was recognised.
function analyze(raw) {
  let t = normalize(raw);
  for (const [re, rep] of NEUTRAL) t = t.replace(re, rep);
  // "are the schools good for kids" is a school question, not a family-status one.
  if (/\bschools?\b|\beducation\b/.test(t)) t = t.replace(/\bgood for (kids|children|families)\b/g, " ");
  t = t.replace(/\s+/g, " ").trim();
  if (RELIGIOUS_SCHOOL.test(t)) return { kind: "religious", t };
  const ageHit = AGE_Q.test(t);
  const noAge = ageHit ? t.replace(AGE_Q_G, " ") : t;
  if (FH_Q.test(noAge) || PEOPLE_Q.test(noAge) || FAMILY_Q.test(noAge) || AGEGROUP_Q.test(noAge)) return { kind: "fh", t };
  if (HELP_Q.test(t)) return { kind: "help", t };
  const labels = [];
  t = noAge;
  for (const [label, re] of OOS_G) {
    if (!re) continue;
    const next = t.replace(re, " ");
    if (next !== t) { labels.push(label); t = next; }
  }
  t = t.replace(/\s+/g, " ").trim();
  const schoolText = t.replace(/\beducation(al)? (level|attainment|and employment)\b|\beducated\b/g, " ");
  let found = TOPICS.map((tp) => ({ id: tp.id, at: (tp.id === "schools" ? schoolText : t).search(tp.re) })).filter((x) => x.at >= 0);
  // "tell me about the schools" is a schools question, not a summary one;
  // a bare "nearby" only means amenities when nothing else was named.
  if (!found.length && !labels.length && WEAK_AMENITY.test(t)) found = [{ id: "amenities", at: 0 }];
  let ids = found.sort((a, b) => a.at - b.at).map((x) => x.id);
  // "Compare with similar neighborhoods" is one side-by-side answer, not two.
  if (ids.includes("compare") && ids.includes("similar")) ids = ids.filter((x) => x !== "similar");
  // A lone "people" hit from the word "residents" never beats a real topic.
  if (!ids.length && !labels.length && SUMMARY_Q.test(t)) ids = ["summary"];
  // Median age and the under-18 share are the Demographics briefing, not a gap.
  if (ageHit && !ids.includes("demographics")) ids.unshift("demographics");
  if (!ids.length) return { kind: "none", topics: [], labels, t };
  return { kind: "topics", topics: ids.slice(0, 3), labels, t };
}

// ---------- standard briefings (each returns {tool, title, text, facts, source}) ----------
// Every briefing has a FIXED set of facts in a FIXED order, whatever the
// address. A missing value reads "Not available" instead of dropping the row,
// so a buyer who taps the same chip on two homes gets two cards that line up
// field for field. Demographics is the exception: a census field dn-data has
// not returned yet is left off the card. Order of the briefings themselves
// follows the Dream Neighborhood widget's tabs (see BRIEFING_ORDER in the embed).
const NA = "Not available";
const has = (v) => v != null && v !== "" && !Number.isNaN(v);
const val = (v, fmt) => (has(v) ? fmt(v) : NA);
// Crime is shown as a rate per 1,000 residents next to the national average; no letter grades (Bill, 2026-12-15).
// dn-data's crime response has no national average, so these are the FBI's 2023 national rates
// (violent 363.8 and property 1,916.7 per 100,000 = 3.64 and 19.2 per 1,000; FBI "Crime in the Nation, 2023",
// as reported by Axios 2024-09-23), rounded to one decimal.
const NATIONAL_PER_1K = { violent: 3.6, property: 19.2 };
const per1k = (rate, kind) => (has(rate) ? `${Number(rate).toFixed(1)} per 1,000 (national avg ${NATIONAL_PER_1K[kind].toFixed(1)})` : NA);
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
    // The widget's full school list: kind, grades, students, student-teacher ratio, town and distance.
    list: list.map((s) => ({
      title: s.name,
      lines: [
        `${s.is_private ? "Private school" : s.is_charter ? "Charter school" : "Public school"} · Grades ${gradeSpan(s.grade_low, s.grade_high)}`,
        `${has(s.enrollment) ? `${Number(s.enrollment).toLocaleString("en-US")} students` : "Students not reported"}${has(s.student_teacher_ratio) ? ` · ${Number(s.student_teacher_ratio).toFixed(1)}:1 student-teacher ratio` : ""}`,
        `${s.city ? `${s.city} · ` : ""}${mi(s.distance_miles)} away`,
      ],
    })),
    source: "NCES Common Core of Data, EDFacts assessments and CRDC, via Dream Neighborhood Data. Proficiency years shown per school.",
  };
}

function safetyAnswer(nb) {
  const t = nb?.crime?.tract, z = nb?.crime?.zip, c = nb?.crime?.place?.estimate;
  const text = t
    ? `Estimated crimes per 1,000 residents a year, for this neighborhood, its ZIP code and the city as a whole, next to the national average (FBI, 2023).`
    : "Dream Neighborhood Data doesn't have a neighborhood crime estimate for this address; city-wide figures are shown where available.";
  return {
    tool: "get_crime", title: "Crime",
    text,
    facts: [
      { label: "Violent crime, this neighborhood", value: per1k(t?.violent_rate_per_1k, "violent") },
      { label: "Property crime, this neighborhood", value: per1k(t?.property_rate_per_1k, "property") },
      { label: "Violent crime, this ZIP code", value: per1k(z?.violent_rate_per_1k, "violent") },
      { label: "Property crime, this ZIP code", value: per1k(z?.property_rate_per_1k, "property") },
      { label: "Violent crime, city-wide", value: per1k(c?.violent_rate_per_1k, "violent"), sub: c?.source_years ? `Reported ${c.source_years}` : null },
      { label: "Property crime, city-wide", value: per1k(c?.property_rate_per_1k, "property"), sub: c?.source_years ? `Reported ${c.source_years}` : null },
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
  const unlisted = [["earthquake", /earthquake|seismic|fault line/], ["landslide", /landslide|mudslide/], ["drought", /drought/], ["hail", /\bhail\b/], ["tsunami", /tsunami/], ["sea level rise", /sea level|storm surge/]].filter(([, re]) => re.test(q)).map(([n]) => n);
  if (unlisted.length) text += " This card doesn't break out " + unlisted.join(" or ") + " risk, so the overall rating and the hazards below are the closest answer.";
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
  const yoy = (v) => (has(v) ? `${v >= 0 ? "Up" : "Down"} ${frac(Math.abs(v))} year over year` : null);
  // Housing mix from the census "units in structure" counts: 2+ homes per building, and mobile homes.
  const total = c?.units_in_structure_total;
  const multi = has(total) && total > 0 && [c.units_in_structure_2, c.units_in_structure_3_4, c.units_in_structure_5_9, c.units_in_structure_10_19, c.units_in_structure_20_plus].every(has)
    ? (c.units_in_structure_2 + c.units_in_structure_3_4 + c.units_in_structure_5_9 + c.units_in_structure_10_19 + c.units_in_structure_20_plus) / total * 100 : null;
  const mobile = has(total) && total > 0 && has(c?.units_in_structure_mobile_home) ? c.units_in_structure_mobile_home / total * 100 : null;
  const text = z
    ? `ZIP ${z.geoid} market over the ${z.period_duration} days ending ${z.period_end}, plus the census picture of homes in this neighborhood. Same sections as the Dream Neighborhood widget: Housing, Prices, Supply & demand, Market pace.`
    : "No recent ZIP-level market data for this address; census housing figures are shown where available.";
  return {
    tool: "get_neighborhood", title: "Housing & market", text,
    facts: [
      { group: "Housing", label: "Median home price (ZIP sales)", value: val(z?.median_sale_price, money) },
      { group: "Housing", label: "Median home value (census)", value: val(c?.median_home_price_owner_occupied, money) },
      { group: "Housing", label: "Median rent (census)", value: val(c?.median_rental_price, (v) => `${money(v)}/mo`) },
      { group: "Housing", label: "Median price per sq ft (ZIP)", value: val(z?.median_ppsf, (v) => `$${Number(v).toFixed(1)} / sq ft`) },
      { group: "Housing", label: "Homes occupied by owner", value: val(c?.owner_occupied_percent, (v) => pct(v)) },
      { group: "Housing", label: "High-density housing", value: val(multi, (v) => pct(v)), sub: "Buildings with 2 or more homes" },
      { group: "Housing", label: "Mobile homes", value: val(mobile, (v) => pct(v)) },
      { group: "Prices", label: "Median sale price (ZIP)", value: val(z?.median_sale_price, money), sub: yoy(z?.median_sale_price_yoy) },
      { group: "Prices", label: "Median price per sq ft (ZIP)", value: val(z?.median_ppsf, (v) => `$${Number(v).toFixed(1)} / sq ft`) },
      { group: "Prices", label: "Median list price (ZIP)", value: val(z?.median_list_price, money) },
      { group: "Supply & demand", label: "Homes for sale (ZIP)", value: val(z?.inventory, (v) => Number(v).toLocaleString("en-US")) },
      { group: "Supply & demand", label: "New listings (ZIP)", value: val(z?.new_listings, (v) => Number(v).toLocaleString("en-US")) },
      { group: "Supply & demand", label: "Homes sold (ZIP)", value: val(z?.homes_sold, (v) => Number(v).toLocaleString("en-US")) },
      { group: "Supply & demand", label: "Months of supply (ZIP)", value: val(z?.months_of_supply, (v) => `${Number(v).toFixed(1)} mo`) },
      { group: "Market pace", label: "Median days on market", value: val(z?.median_dom, (v) => `${v} days`) },
      { group: "Market pace", label: "Sale price vs. asking", value: val(z?.avg_sale_to_list, (v) => `${frac(v)} of list`) },
      { group: "Market pace", label: "Sold above list price", value: val(z?.sold_above_list, (v) => frac(v, 1)) },
    ],
    source: [z ? `Redfin market data, ZIP ${z.geoid}, ${z.period_duration}-day window ending ${z.period_end}.` : null, c ? `U.S. Census Bureau ACS 5-year (${c.vintage}), census tract.` : null].filter(Boolean).join(" "),
  };
}

// The widget's Population & Age screen. Rows appear only when dn-data returned them.
function firstPresent(...vals) {
  for (const v of vals) if (has(v)) return v;
  return null;
}
function englishShare(c) {
  if (!c) return null;
  if (has(c.fluent_english_percentage)) return Number(c.fluent_english_percentage);
  if (has(c.speaks_english_less_than_very_well_percent)) return 100 - Number(c.speaks_english_less_than_very_well_percent);
  if (has(c.speaks_english_less_than_very_well)) return 100 - Number(c.speaks_english_less_than_very_well);
  return null;
}
function demographicsAnswer(nb, hist) {
  const c = nb?.census, pl = hist?.place;
  const perSqMi = has(c?.population_density_per_sq_km) ? c.population_density_per_sq_km * 2.589988 : null;
  const one = (v) => Number(v).toFixed(1);
  const onePct = (v) => `${Number(v).toFixed(1)}%`;
  const rows = [
    ["Neighborhood population", c?.total_population, (v) => Number(v).toLocaleString("en-US")],
    ["Median age", c?.median_age, one],
    ["Under 18", firstPresent(c?.percentage_under_18, c?.pct_under_18), onePct],
    ["Speak English", englishShare(c), onePct],
    ["Born in USA", firstPresent(c?.born_in_the_united_states, c?.born_in_usa_percentage), onePct],
    ["Population density", perSqMi, (v) => `${Math.round(v).toLocaleString("en-US")} per sq mi`],
    ["Homes in the neighborhood", c?.total_number_of_homes, (v) => Number(v).toLocaleString("en-US")],
    ["City or town population", pl?.population, (v) => `${Number(v).toLocaleString("en-US")}${pl.population_year ? ` (${pl.population_year})` : ""}`],
  ];
  return {
    tool: "get_census", title: "Demographics",
    text: "Population, age, and housing figures for the census tract around this home.",
    facts: rows.filter(([, v]) => has(v)).map(([label, v, fmt]) => ({ label, value: fmt(v) })),
    source: [c ? `U.S. Census Bureau ACS 5-year estimates (${c.vintage}), census tract.` : null, pl ? "Place population from the city profile (Wikipedia and Census), via Dream Neighborhood Data." : null].filter(Boolean).join(" "),
  };
}

// The widget's Walk & Bike screen. The data gives the nearest place of each kind (not counts inside a radius),
// so each row says whether the nearest one is inside a 0.5-mile walk or a 1.5-mile ride (straight-line distance).
const WALKBIKE_ROWS = [["Groceries", ["grocery"]], ["Restaurants", ["restaurant"]], ["Parks", ["park"]], ["Fitness", ["gym"]], ["Medical", ["pharmacy", "hospital"]]];
function walkBikeAnswer(nb) {
  const a = nb?.amenities;
  return {
    tool: "get_neighborhood", title: "Walk & bike",
    text: a ? "Whether at least one of each kind of place is inside a 0.5-mile walk or a 1.5-mile bike ride. Distances are straight-line, not routes." : "No nearby-places data for this address.",
    facts: WALKBIKE_ROWS.map(([label, keys]) => {
      const near = keys.map((k) => a?.nearest?.[k]).filter((n) => n && has(n.distance_miles)).sort((x, y) => x.distance_miles - y.distance_miles)[0];
      if (!near) return { label, value: NA };
      const d = near.distance_miles;
      return { label, value: d <= 0.5 ? "Inside a 0.5-mile walk" : d <= 1.5 ? "Inside a 1.5-mile bike ride" : "Farther than 1.5 miles", sub: `Nearest: ${near.name} · ${mi(d)}` };
    }),
    source: "Overture Maps places, via Dream Neighborhood Data.",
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
      { label: "Average household income", value: val(c?.average_household_income, money) },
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
    text: c ? "The headline numbers for the census tract around this home. Tap a topic chip for the full briefing." : "No census summary for this address. Tap a topic chip for the full briefing.",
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

// A demo-card listing slug, a "custom:" address typed into the on-site card,
// or any US street address from the embed. The string sent to the data API is
// the canonical form, never the raw body. Side-by-side school-district compare
// of the sample homes runs only when `catalog` is one of those listings.
function resolveTarget(body) {
  const listing = body?.listing;
  if (listing != null && String(listing) !== "") {
    const raw = String(listing);
    if (raw.startsWith("custom:")) {
      const address = acceptUsAddress(raw.slice("custom:".length));
      if (!address) return { error: "bad_address" };
      return { address, label: address.split(",")[0].trim() || address, catalog: null };
    }
    const p = properties.find((x) => x.slug === raw);
    if (!p) return { error: "unknown_listing" };
    return { address: fullAddress(p), label: p.address, catalog: p };
  }
  const address = acceptUsAddress(body?.address);
  if (!address) return { error: "bad_address" };
  return { address, label: address.split(",")[0].trim() || address, catalog: null };
}

// Origins allowed to call this endpoint from a browser: this site, its Netlify
// deploys (including deploy previews), localhost, and ALLOWED_ORIGINS.
// A request with no Origin is refused, so a bare curl is not an open proxy.
const SITE_ORIGINS = new Set([
  "https://dreamneighborhoodrealty.com",
  "https://www.dreamneighborhoodrealty.com",
  "https://dream-neighborhood-realty.netlify.app",
]);
const EXTRA_ORIGINS = new Set(String(process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean));
const PREVIEW_ORIGIN = /^https:\/\/(deploy-preview-\d+|[a-z0-9-]+)--dream-neighborhood-realty\.netlify\.app$/;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const originAllowed = (o) => SITE_ORIGINS.has(o) || EXTRA_ORIGINS.has(o) || PREVIEW_ORIGIN.test(o) || LOCAL_ORIGIN.test(o);

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

// ---------- "not covered" and help cards ----------
const CAN_ANSWER = "schools, crime, housing and market trends, flood and fire risk, education and employment, nearby places, city history, and similar neighborhoods";
const EXAMPLE_ASKS = [
  ["Schools", "\u201cHow are the schools?\u201d"], ["Crime", "\u201cIs it safe here?\u201d"], ["Housing & market", "\u201cWhat do homes cost?\u201d"],
  ["Flood & fire risk", "\u201cWhat's the flood risk?\u201d"], ["Education & employment", "\u201cWhat's the median income?\u201d"],
  ["Nearby places", "\u201cAny good restaurants nearby?\u201d"], ["City history", "\u201cWhat's the history here?\u201d"], ["Similar neighborhoods", "\u201cShow me similar neighborhoods\u201d"],
];
const andList = (a) => (a.length < 3 ? a.join(" and ") : a.slice(0, -1).join(", ") + ", and " + a[a.length - 1]);
function notCoveredCard(labels, kind) {
  const facts = EXAMPLE_ASKS.map(([label, value]) => ({ label, value }));
  if (kind === "help") {
    return { tool: null, title: "What you can ask", text: "Ask about this neighborhood in your own words. I can answer questions about " + CAN_ANSWER + ".", facts };
  }
  if (kind === "labels") {
    return { tool: null, title: "Not in this dataset", text: "Dream Neighborhood Data doesn't currently include " + andList(labels) + ". This view covers area-level data for the address, not listing details or local services. I can answer questions about " + CAN_ANSWER + ".", facts };
  }
  return { tool: null, title: "Not in this dataset", text: "I couldn't match that to something Dream Neighborhood Data covers. I can answer questions about " + CAN_ANSWER + ".", facts };
}

async function handle(req, context) {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "anon";
  if (limited(ip)) return json({ error: "rate_limited", message: "Too many questions at once. Give it a few seconds." }, 429);

  let body;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const q = String(body?.question || "").trim().slice(0, MAX_Q);
  if (!q) return json({ error: "bad_request", message: "Ask a question first." }, 400);
  const target = resolveTarget(body);
  if (target.error === "unknown_listing") return json({ error: "unknown_listing", message: "That home isn't on this site." }, 400);
  if (target.error === "bad_address") return json({ error: "bad_address", message: BAD_ADDRESS_MESSAGE }, 400);
  const address = target.address;
  const label = target.label;
  const catalog = target.catalog;

  // A chip names its briefing outright, so the same chip always returns the
  // same standard briefing, whatever words its question uses.
  // "overview" is the old name of the Summary chip (older cached embeds).
  const askedTopic = body?.topic === "overview" ? "summary" : body?.topic;
  const chipTopic = BRIEFINGS.includes(askedTopic) ? askedTopic : null;
  const parsed = chipTopic ? null : analyze(q);
  const nq = parsed?.t || "";
  const isReligiousSchool = parsed?.kind === "religious";
  const isDistrictCompare = parsed?.kind === "topics" && /\bschools?\b|\bdistricts?\b/.test(nq) && COMPARE.test(nq);

  // Side-by-side school districts only for the on-site card, which names homes
  // from src/data/properties.js. A freeform or typed address stays on the
  // single-address path, so one question doesn't fan out across the sample listings.
  if (isReligiousSchool || (isDistrictCompare && catalog)) {
    try {
      if (isReligiousSchool) {
        const sch = await dn("schools/", { address, level: "private", limit: "12", miles: "5" });
        return json({ address, live: true, topics: ["schools"], answers: [privateSchoolsCompare(sch, nq)] });
      }
      const lower = q.toLowerCase();
      let picks = properties.filter((x) => lower.includes(x.address.toLowerCase()) || lower.includes(x.address.split(" ").slice(1, 3).join(" ").toLowerCase()));
      if (!picks.some((x) => x.slug === catalog.slug) && picks.length < 2) picks.unshift(catalog);
      for (const x of properties) { if (picks.length >= 3) break; if (!picks.includes(x) && !picks.some((y) => y.zip === x.zip)) picks.push(x); }
      const pos = (x) => { const i = lower.indexOf(x.address.split(" ").slice(1, 3).join(" ").toLowerCase()); return i < 0 ? (x.slug === catalog.slug ? -1 : 1e6) : i; };
      picks = picks.sort((a, b) => pos(a) - pos(b)).slice(0, 4);
      const rows = await Promise.all(picks.map(async (x) => ({ p: x, nb: await dn("neighborhood/", { address: fullAddress(x) }) })));
      return json({ address, live: true, topics: ["schools", "compare"], answers: [districtCompare(rows)] });
    } catch (e) {
      return apiFailure(e);
    }
  }

  // Race, ethnicity, religion, national origin, sex, disability and family
  // status ("who lives here") questions are never answered.
  if (parsed?.kind === "fh") {
    return json({
      address, compliant: true, topics: [],
      answers: [{
        tool: null, title: "Who lives here isn't something this data answers",
        text: "Dream Neighborhood Data doesn't answer who lives in an area. Under fair housing rules it has no breakdowns by race, ethnicity, religion, national origin, sex, disability or family status. I can tell you about schools, safety, flood and fire risk, home prices, nearby places, local history, and similar neighborhoods.",
        facts: [],
      }],
    });
  }

  // A question the data doesn't cover never gets the Summary card.
  if (parsed?.kind === "help") return json({ address, live: false, topics: [], answers: [notCoveredCard([], "help")] });
  if (parsed?.kind === "none") return json({ address, live: false, topics: [], answers: [notCoveredCard(parsed.labels, parsed.labels.length ? "labels" : "unknown")] });

  const topics = chipTopic ? [chipTopic] : parsed.topics;
  try {
    const needsNb = topics.some((t) => !["history", "similar", "compare"].includes(t));
    const needsSim = topics.includes("similar") || topics.includes("compare");
    // Commute alone isn't in the data; pair it with an overview-free note.
    const [nb, hist, sim] = await Promise.all([
      needsNb ? dn("neighborhood/", { address }) : null,
      topics.includes("history") || topics.includes("demographics") ? dn("city-history/", { address }) : null,
      needsSim ? similarData(address) : null,
    ]);
    const answers = topics.map((t) => {
      switch (t) {
        case "schools": return schoolsAnswer(nb);
        case "safety": return safetyAnswer(nb);
        case "risk": return riskAnswer(nb, nq || q.toLowerCase());
        case "market": return marketAnswer(nb);
        case "amenities": return amenitiesAnswer(nb);
        case "people": return peopleAnswer(nb);
        case "demographics": return demographicsAnswer(nb, hist);
        case "walkbike": return walkBikeAnswer(nb);
        case "history": return historyAnswer(hist);
        case "commute": return commuteNote(nb);
        case "similar": return similarAnswer(sim, label);
        case "compare": return compareAnswer(sim, label);
        default: return summaryAnswer(nb); // "summary" and the no-topic fallback
      }
    });
    // Part of a multi-part question the data doesn't hold: say so, once.
    if (parsed?.labels?.length && answers[0]) {
      answers[0] = { ...answers[0], text: (answers[0].text ? answers[0].text + " " : "") + "Dream Neighborhood Data doesn't currently include " + andList(parsed.labels) + ", so that part of your question isn't covered." };
    }
    return json({ address, live: true, topics, answers });
  } catch (e) {
    return apiFailure(e);
  }
};

export default async (req, context) => {
  const origin = req.headers.get("origin");
  const cors = origin && originAllowed(origin)
    ? { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "600", vary: "Origin" }
    : { vary: "Origin" };
  if (!origin || !originAllowed(origin)) {
    return new Response(JSON.stringify({ error: "origin_not_allowed", message: "This website isn't allowed to use this Ask box yet. Add it to ALLOWED_ORIGINS on the server." }), { status: 403, headers: { "content-type": "application/json; charset=utf-8", ...cors } });
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const res = await handle(req, context);
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
};

export const config = { path: "/api/ask" };
