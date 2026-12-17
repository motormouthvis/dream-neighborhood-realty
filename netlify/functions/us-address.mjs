// Accept a US street address for /api/ask. MIT, like the rest of this repository.
//
// Any detected or typed US street address is allowed. The customer's data key
// and its monthly limit decide how many of those calls succeed. This check
// only refuses strings that are not a US street address, so a random query
// never becomes a paid data call.

const ABBRS = [
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS",
  "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC",
  "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
  "PR", "VI", "GU", "AS", "MP",
];
const ABBR = new Set(ABBRS);

// Longest names first so "west virginia" wins over "virginia".
const NAMES = [
  ["district of columbia", "DC"],
  ["northern mariana islands", "MP"],
  ["north carolina", "NC"],
  ["north dakota", "ND"],
  ["south carolina", "SC"],
  ["south dakota", "SD"],
  ["west virginia", "WV"],
  ["new hampshire", "NH"],
  ["new jersey", "NJ"],
  ["new mexico", "NM"],
  ["new york", "NY"],
  ["rhode island", "RI"],
  ["puerto rico", "PR"],
  ["american samoa", "AS"],
  ["alabama", "AL"],
  ["alaska", "AK"],
  ["arizona", "AZ"],
  ["arkansas", "AR"],
  ["california", "CA"],
  ["colorado", "CO"],
  ["connecticut", "CT"],
  ["delaware", "DE"],
  ["florida", "FL"],
  ["georgia", "GA"],
  ["hawaii", "HI"],
  ["idaho", "ID"],
  ["illinois", "IL"],
  ["indiana", "IN"],
  ["iowa", "IA"],
  ["kansas", "KS"],
  ["kentucky", "KY"],
  ["louisiana", "LA"],
  ["maine", "ME"],
  ["maryland", "MD"],
  ["massachusetts", "MA"],
  ["michigan", "MI"],
  ["minnesota", "MN"],
  ["mississippi", "MS"],
  ["missouri", "MO"],
  ["montana", "MT"],
  ["nebraska", "NE"],
  ["nevada", "NV"],
  ["ohio", "OH"],
  ["oklahoma", "OK"],
  ["oregon", "OR"],
  ["pennsylvania", "PA"],
  ["tennessee", "TN"],
  ["texas", "TX"],
  ["utah", "UT"],
  ["vermont", "VT"],
  ["virginia", "VA"],
  ["washington", "WA"],
  ["wisconsin", "WI"],
  ["wyoming", "WY"],
  ["guam", "GU"],
].sort((a, b) => b[0].length - a[0].length);

const BAD_ADDRESS_MESSAGE = "Enter a full US street address, like 123 Main St, Springfield, IL 62701.";

function clean(raw) {
  return String(raw || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Street-direction tokens that are also state abbreviations. "123 Oak Street NE"
// is a direction, not Nebraska, unless a comma or a ZIP marks it as the state.
const DIRECTIONALS = new Set(["NE", "NW", "SE", "SW"]);

function findState(rest, hasZip) {
  const trimmed = rest.replace(/[.,]+$/g, "").trim();
  const lower = trimmed.toLowerCase();
  for (const [name, abbr] of NAMES) {
    if (!lower.endsWith(name)) continue;
    const idx = lower.length - name.length;
    const prev = idx === 0 ? "" : lower[idx - 1];
    if (prev && /[a-z]/.test(prev)) continue;
    const before = trimmed.slice(0, idx).replace(/[\s,]+$/g, "");
    if (!before) continue;
    return { before, abbr };
  }
  const m = trimmed.match(/^(.*?)(?:,\s*|\s+)([A-Za-z]{2})\.?$/);
  if (!m || !ABBR.has(m[2].toUpperCase())) return null;
  const abbr = m[2].toUpperCase();
  const comma = /,\s*[A-Za-z]{2}\.?$/.test(trimmed);
  if (DIRECTIONALS.has(abbr) && !comma && !hasZip) return null;
  const before = m[1].replace(/[\s,]+$/g, "");
  if (!before) return null;
  return { before, abbr };
}

// Returns a canonical "street, City, ST ZIP" string, or null.
export function acceptUsAddress(raw) {
  const cleaned = clean(raw);
  if (cleaned.length < 8 || cleaned.length > 200) return null;
  if (/[<>]/.test(cleaned) || /https?:/i.test(cleaned)) return null;

  let body = cleaned;
  let zip = "";
  const zm = body.match(/^(.*?)[\s,]+(\d{5})(?:-(\d{4}))?$/);
  if (zm) {
    body = zm[1];
    zip = zm[3] ? zm[2] + "-" + zm[3] : zm[2];
  }
  const found = findState(body, !!zip);
  if (!found) return null;
  const street = found.before.replace(/\s*,\s*/g, ", ").replace(/\s+/g, " ").trim();
  // A street number, then a street name. Rejects "Springfield, IL" and bare zips.
  if (!/^\d{1,6}[A-Za-z]?(?:-\d{1,6}[A-Za-z]?)?\s+\p{L}/u.test(street)) return null;
  if (street.length < 5) return null;
  return street + ", " + found.abbr + (zip ? " " + zip : "");
}

export { BAD_ADDRESS_MESSAGE };
