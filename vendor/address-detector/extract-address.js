/**
 * Address extraction from the host page.
 *
 * Shared by the popup and inline SDK bundles, and vendored verbatim by Dream Neighborhood Schools.
 *
 * There are two orders, because there are two kinds of page and the same evidence means different
 * things on each. `readAddress` names whichever strategy won.
 *
 * On a page showing one house for sale, best evidence first:
 *
 *   1. IDX Broker's own fields, when the page is unmistakably theirs
 *   2. the browser tab title
 *   3. structured data: JSON-LD, then Open Graph, then microdata
 *   4. a full address spelled out in the web address
 *   5. the footer — HOA and office lines on community pages
 *   6. last resort, and not an address: a place name inferred from the title or a path segment
 *
 * On a page that is not one house — a neighborhood, a city, an area — the place name moves above the
 * structured data and the footer:
 *
 *   1. IDX Broker's own fields
 *   2. the browser tab title
 *   3. a full address spelled out in the web address
 *   4. a place name from the web address or the title
 *   5. structured data
 *   6. the footer
 *
 * Mirrored in ``apps/explorer_popup/utils.py``, which the server uses on the same pages.
 */

const _JSONLD_NON_PROPERTY_TYPES = new Set([
  'realestateagent',
  'organization',
  'corporation',
  'localbusiness',
  'person',
  'professionalservice',
  'webpage',
  'website',
  'breadcrumblist',
]);

function _isNonPropertyEntity(item) {
  const raw = item['@type'];
  if (!raw) return false;
  const types = Array.isArray(raw) ? raw : [raw];
  return types.some((t) => _JSONLD_NON_PROPERTY_TYPES.has(String(t).toLowerCase()));
}

function flattenLinkedData(data) {
  if (Array.isArray(data)) return data.flatMap(flattenLinkedData);
  if (data && typeof data === 'object') {
    const items = [data];
    if (data['@graph']) items.push(...flattenLinkedData(data['@graph']));
    return items;
  }
  return [];
}

function extractFromJsonLd() {
  try {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
      const items = flattenLinkedData(JSON.parse(script.textContent));
      for (const item of items) {
        if (_isNonPropertyEntity(item)) continue;
        const addr = item.address || item.location?.address;
        if (typeof addr === 'string') return addr;
        if (addr?.streetAddress) {
          return [addr.streetAddress, addr.addressLocality, addr.addressRegion, addr.postalCode]
            .filter(Boolean)
            .join(', ');
        }
      }
    }
  } catch { /* best-effort */ }
  return null;
}

function extractFromOgMeta() {
  const street = document.querySelector('meta[property="og:street-address"]')?.content;
  if (!street) return null;
  const locality = document.querySelector('meta[property="og:locality"]')?.content;
  const region = document.querySelector('meta[property="og:region"]')?.content;
  const zip = document.querySelector('meta[property="og:postal-code"]')?.content;
  return [street, locality, region, zip].filter(Boolean).join(', ');
}

function extractFromMicrodata() {
  const street = document.querySelector('[itemprop="streetAddress"]')?.textContent?.trim();
  if (!street) return null;
  const locality = document.querySelector('[itemprop="addressLocality"]')?.textContent?.trim();
  const region = document.querySelector('[itemprop="addressRegion"]')?.textContent?.trim();
  const zip = document.querySelector('[itemprop="postalCode"]')?.textContent?.trim();
  return [street, locality, region, zip].filter(Boolean).join(', ');
}

const _DIRECTIONALS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);

// Mirrors apps/explorer_popup/utils.py — US state abbreviations + street suffixes for no-comma titles
const _US_STATE_ABBREVS = new Set(
  'al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc'.split(
    ' ',
  ),
);

const _STREET_SUFFIXES = new Set([
  'st', 'street', 'ave', 'avenue', 'blvd', 'boulevard', 'dr', 'drive',
  'rd', 'road', 'ln', 'lane', 'ct', 'court', 'pl', 'place', 'way',
  'cir', 'circle', 'pkwy', 'parkway', 'ter', 'terrace', 'trl', 'trail',
  'hwy', 'highway', 'cv', 'cove', 'pt', 'point', 'loop', 'path', 'run',
  'pass', 'walk', 'row', 'xing', 'crossing', 'vw', 'view', 'oval',
  'sq', 'square', 'aly', 'alley', 'rdg', 'ridge', 'gln', 'glen',
  'knl', 'knoll', 'holw', 'hollow', 'crst', 'crest', 'mnr', 'manor',
  'cres', 'crescent', 'brg', 'bridge', 'grn', 'green',
  'unit', 'apt', 'ste', 'suite',
]);

function _normalizeTitleToken(tok) {
  return tok.trim().replace(/[.,#]+$/g, '');
}

/**
 * Parse "7444 River Bend Cir Nashville TN 37221" (no commas). Returns comma-separated address or null.
 */
function parseTitleAddressNoCommas(title) {
  let main = title.trim();
  if (!main) return null;
  if (main.includes(' | ')) main = main.split(' | ', 1)[0].trim();
  if (!main) return null;

  const m = main.match(/\b([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/);
  if (!m) return null;
  const stateTok = m[1];
  if (!_US_STATE_ABBREVS.has(stateTok.toLowerCase())) return null;
  const zipTok = m[2];

  const prefix = main.slice(0, m.index).trimEnd();
  const parts = prefix.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;

  const first = _normalizeTitleToken(parts[0]);
  if (!/^\d+$/.test(first)) return null;
  parts[0] = first;

  let suffixIdx = null;
  for (let i = 1; i < parts.length; i += 1) {
    const t = _normalizeTitleToken(parts[i]).toLowerCase();
    if (_STREET_SUFFIXES.has(t)) suffixIdx = i;
    if (['unit', 'apt', 'ste', 'suite'].includes(t) && i + 1 < parts.length) suffixIdx = i + 1;
  }

  if (suffixIdx !== null && suffixIdx + 1 < parts.length) {
    if (_DIRECTIONALS.has(_normalizeTitleToken(parts[suffixIdx + 1]).toLowerCase())) suffixIdx += 1;
  }

  let streetWords;
  let cityWords;
  if (suffixIdx !== null && suffixIdx + 1 < parts.length) {
    streetWords = parts.slice(0, suffixIdx + 1);
    cityWords = parts.slice(suffixIdx + 1);
  } else {
    if (parts.length < 3) return null;
    streetWords = parts.slice(0, -1);
    cityWords = parts.slice(-1);
  }
  if (!cityWords.length) return null;

  const capWord = (w) => {
    const n = _normalizeTitleToken(w);
    if (!n) return n;
    return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
  };
  const street = streetWords.map(capWord).join(' ');
  const city = cityWords.map(capWord).join(' ');
  const state = stateTok.toUpperCase();
  return `${street}, ${city}, ${state} ${zipTok}`;
}

/** Comma-form title prefix (aligned with extract_address_from_title in utils.py) */
const _TITLE_COMMA_ADDR_RE =
  /^(\d+\s+[A-Za-z0-9\s.#]+,\s*[A-Za-z\s]+,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?)/;

/** Single-comma / "in" form: "8255 Longbay Blvd in Sarasota, FL – Acreage" */
const _TITLE_SINGLE_COMMA_RE =
  /^(\d+\s+[A-Za-z0-9\s.#]+?)(?:\s+in\s+|\s*,\s*)([A-Za-z][A-Za-z\s]*?),\s*([A-Z]{2})(?:\s+(\d{5}(?:-\d{4})?))?/;

function extractFromDocumentTitle() {
  const title = (document.title || '').trim();
  if (!title) return null;
  const main = title.includes(' | ') ? title.split(' | ', 1)[0].trim() : title;
  const commaM = main.match(_TITLE_COMMA_ADDR_RE);
  if (commaM) return commaM[1].trim().replace(/,\s*$/, '');

  const scM = main.match(_TITLE_SINGLE_COMMA_RE);
  if (scM && _US_STATE_ABBREVS.has(scM[3].toLowerCase())) {
    const street = scM[1].trim();
    const city = scM[2].trim();
    const state = scM[3].toUpperCase();
    const zip = scM[4] || '';
    if (street && city) {
      return zip ? `${street}, ${city}, ${state} ${zip}` : `${street}, ${city}, ${state}`;
    }
  }

  return parseTitleAddressNoCommas(main);
}

function tryNoCommaAddressInText(text) {
  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const addr = parseTitleAddressNoCommas(line);
    if (addr) return addr;
  }
  return null;
}

const _ADDR_RE = /\d{1,6}\s+[A-Za-z0-9#'.]+(?:\s+[A-Za-z0-9#'.]+)*\s*,\s*[A-Za-z\s]+,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?/;

/*
 * Reading the whole visible page for anything address-shaped used to live here, behind a
 * per-customer switch called ``searchPageContent``. Both are gone, and it is worth writing down why
 * so that the next person who wants a fallback does not rebuild this one.
 *
 * The switch was indefensible on its own. A per-customer toggle for a reading strategy is the code
 * admitting it cannot read a page and handing the guess to a setting nobody could evaluate: it was
 * phrased as a technical detail no realtor could judge, its effect was invisible until it was wrong,
 * and it meant two customers on the same platform behaved differently for a reason recorded nowhere,
 * so every bug report was ambiguous — did reading fail, or was the flag off?
 *
 * The strategy behind it was worse than useless, in two ways that were measured rather than argued:
 *
 * - **It ran too early.** It came before the footer scan and before the web address, so on a
 *   RealtyCandy AeroIDX page — where a complete, correct street address sits in the URL and nowhere
 *   else — any address-shaped string in the body would have won.
 * - **Its guard was class-name guesswork.** It skipped elements named ``footer``, ``contact`` or
 *   ``agent``. On teamdoherty.com not one of those names appears anywhere, and the agency's own
 *   office address sits in the body inside ``cparagraph-MWeBQecZ65``. Switching the setting on for
 *   that customer would have swapped the listing for the office, one postcode away.
 *
 * Three production Explorers had it on, two of them ours. So almost nothing is lost.
 *
 * If a fallback is wanted again, the shape to build is a scan **scoped to the listing itself** —
 * the container the platform mounted the property into — rather than to the document, and running
 * last rather than fourth. That is a different thing from what was here.
 */

// ---------------------------------------------------------------------------
// Address extraction from URL slug (mirrors apps/explorer_popup/utils.py)
// ---------------------------------------------------------------------------

// Matches a slug that starts with a street number followed by address parts and a 2-letter state.
// e.g. "3309-n-indian-river-drive-fort-pierce-fl-34946" or "123-main-st-austin-tx-78701"
const _SLUG_ADDRESS_RE = /(\d+[-–][a-zA-Z0-9]+(?:[-–][a-zA-Z0-9]+)*[-–][a-zA-Z]{2,})(?:[-–](\d{5}))?/;

const _ADDRESS_QUERY_PARAMS = new Set(['address', 'addr', 'location', 'prop_address', 'property_address']);

function _capWord(w) {
  const n = w.replace(/[.,#]+$/, '');
  if (!n) return n;
  return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
}

function _tryParseSlugAddress(segment) {
  const match = _SLUG_ADDRESS_RE.exec(segment);
  if (!match) return null;

  const slug = match[0]; // full match including optional zip
  const parts = slug.split(/[-–]/);

  // Need at least: number, street-word, city-word, state
  if (parts.length < 4) return null;

  // Scan right-to-left for the state abbreviation (avoids confusing
  // directionals like "NE" with Nebraska)
  let stateIdx = null;
  for (let i = parts.length - 1; i > 1; i--) {
    if (parts[i].length === 2 && _US_STATE_ABBREVS.has(parts[i].toLowerCase())) {
      stateIdx = i;
      break;
    }
  }
  if (stateIdx === null) return null;

  const streetParts = parts.slice(0, stateIdx);

  // Find the last street suffix to split street from city
  let suffixIdx = null;
  for (let i = 0; i < streetParts.length; i++) {
    const p = streetParts[i].toLowerCase();
    if (_STREET_SUFFIXES.has(p)) suffixIdx = i;
    if (['unit', 'apt', 'ste', 'suite'].includes(p) && i + 1 < streetParts.length) suffixIdx = i + 1;
  }

  // Include a directional (N/S/E/W etc.) that follows the street type suffix
  if (suffixIdx !== null && suffixIdx + 1 < streetParts.length &&
      _DIRECTIONALS.has(streetParts[suffixIdx + 1].toLowerCase())) {
    suffixIdx += 1;
  }

  let street, city;
  if (suffixIdx !== null && suffixIdx + 1 < stateIdx) {
    street = streetParts.slice(0, suffixIdx + 1).map(_capWord).join(' ');
    city = streetParts.slice(suffixIdx + 1, stateIdx).map(_capWord).join(' ');
  } else {
    const cityStart = Math.max(2, stateIdx - 2);
    street = streetParts.slice(0, cityStart).map(_capWord).join(' ');
    city = streetParts.slice(cityStart, stateIdx).map(_capWord).join(' ');
  }

  if (!street || !city) return null;

  const state = parts[stateIdx].toUpperCase();
  const zip = (stateIdx + 1 < parts.length && /^\d{5}$/.test(parts[stateIdx + 1]))
    ? ' ' + parts[stateIdx + 1]
    : '';

  return `${street}, ${city}, ${state}${zip}`;
}

/**
 * Extract a property address from a URL path or query parameters.
 * Handles listing slugs like /3309-n-indian-river-drive-fort-pierce-fl-34946/.
 * Mirrors apps/explorer_popup/utils.py extract_address_from_url.
 */
function extractAddressFromUrl(url) {
  try {
    const parsed = new URL(url);

    // Check address-bearing query params first — they're an explicit signal
    for (const [key, value] of parsed.searchParams) {
      if (_ADDRESS_QUERY_PARAMS.has(key.toLowerCase())) {
        const addr = _tryParseSlugAddress(decodeURIComponent(value));
        if (addr) return addr;
      }
    }

    const path = decodeURIComponent(parsed.pathname).replace(/^\/|\/$/g, '');
    if (!path) return null;

    for (const segment of path.split('/')) {
      const addr = _tryParseSlugAddress(segment);
      if (addr) return addr;
    }
  } catch { /* best-effort */ }
  return null;
}

// ---------------------------------------------------------------------------
// Neighbourhood / city-name extraction (for area pages with no street number)
// ---------------------------------------------------------------------------

/** "Bradenton Homes for Sale", "Melbourne, FL Real Estate", etc. */
const _NEIGHBORHOOD_TITLE_RE =
  /^([A-Za-z][A-Za-z\s'.]{1,60}?)(?:,\s*([A-Z]{2}))?\s+(?:homes?\s+for\s+sale|real\s+estate(?:\s*&\s*homes?\s+for\s+sale)?|propert(?:y|ies)(?:\s+for\s+sale)?|listings?|condos?(?:\s+for\s+sale)?|townhomes?(?:\s+for\s+sale)?|houses?\s+for\s+sale|neighborhoods?|communit(?:y|ies)|realty|market\s+trends?)/i;

/** "Homes for Sale in Austin, TX", "Properties in Bradenton" */
const _NEIGHBORHOOD_IN_RE =
  /^(?:homes?\s+for\s+sale|propert(?:y|ies)|listings?|condos?(?:\s+for\s+sale)?|houses?\s+for\s+sale)\s+in\s+([A-Za-z][A-Za-z\s'.]{1,60}?)(?:,\s*([A-Z]{2}))?(?:\s*[-–|].*)?$/i;

const _NON_NEIGHBORHOOD_SLUGS = new Set([
  'listings', 'listing', 'search', 'results', 'homes', 'homes-for-sale',
  'for-sale', 'for-rent', 'buy', 'rent', 'properties', 'property',
  'details', 'detail', 'real-estate', 'realestate', 'mls', 'idx',
  'featured', 'sold', 'pending', 'new-construction', 'luxury',
  'residential', 'commercial', 'about', 'contact', 'team', 'blog',
  'news', 'page', 'home', 'services', 'resources', 'agents', 'agent',
  'buyers', 'sellers', 'market', 'community', 'communities',
  'neighborhoods', 'neighborhood', 'areas', 'area', 'map', 'gallery',
  'photos', 'video', 'virtual-tour', 'login', 'register', 'signup',
  'account', 'profile', 'privacy', 'terms', 'sitemap', 'faq', 'help',
  'index', 'estate', 'estates',
  'testimonials', 'reviews', 'careers', 'jobs', 'staff', 'office', 'offices',
  'financing', 'mortgage', 'calculator', 'valuation', 'sell', 'selling', 'buying',
  'process', 'why', 'welcome', 'apply', 'schedule', 'subscribe',
  // Pages named after the thing they list. These are the dangerous ones, because they do not fail to
  // geocode — they succeed, onto the institution itself. A realtor's /schools page in Florida was
  // resolved to 42 West Madison Street: the head office of Chicago Public Schools. Amenity and data
  // pages carry the same hazard, so they are named here rather than waited for.
  'schools', 'school', 'school-district', 'school-districts', 'district', 'districts',
  'amenities', 'attractions', 'things-to-do', 'dining', 'restaurants', 'shopping',
  'recreation', 'entertainment', 'nightlife',
  'guide', 'guides', 'relocation', 'relocating', 'moving', 'lifestyle', 'explore', 'discover',
  'demographics', 'statistics', 'stats', 'data', 'report', 'reports', 'insights', 'trends',
  // Deliberately absent: parks, golf, beaches, springs, heights. Each is a page word on some sites and
  // a real town on others — Golf, Illinois; Parks, Arizona — and a slug is not enough to tell which.
]);

//: Words that turn a page name into a phrase without changing what it is: `about-us` is the about page,
//: `meet-the-team` is the team page. Dropped before the check below.
const _PAGE_FILLER = new Set(['our', 'the', 'a', 'an', 'meet', 'us', 'me', 'my', 'you', 'your', 'page']);

/**
 * Is this path segment the name of a page rather than the name of a place?
 *
 * Matching whole slugs against a list is not enough, because the list holds `about` and real sites say
 * `about-us`. That single missing suffix is how an agency's About page came to be geocoded as the
 * neighborhood of "About Us", which resolves, confidently, to Fresno.
 *
 * So the filler words come out first and what is left has to be a place name in its own right. Somewhere
 * genuinely called The Villages survives, because "villages" is not a page word.
 */
function _isPageNameNotPlace(slug) {
  if (_NON_NEIGHBORHOOD_SLUGS.has(slug)) return true;
  const words = slug.split('-').filter((word) => !_PAGE_FILLER.has(word));
  return words.length > 0 && words.every((word) => _NON_NEIGHBORHOOD_SLUGS.has(word));
}

function _titleCaseWords(str) {
  return str.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Extract a city/neighbourhood name from area page titles, e.g.:
 *   "Bradenton Homes for Sale"      → "Bradenton"
 *   "Bradenton, FL Real Estate"     → "Bradenton, FL"
 *   "Homes for Sale in Austin, TX"  → "Austin, TX"
 */
export function extractNeighborhoodFromTitle(rawTitle) {
  if (!rawTitle) return null;
  let title = rawTitle.trim();
  if (title.includes(' | ')) title = title.split(' | ', 1)[0].trim();
  if (title.includes(' – ')) title = title.split(' – ', 1)[0].trim();
  if (!title) return null;

  const m1 = title.match(_NEIGHBORHOOD_TITLE_RE);
  if (m1) {
    const city = m1[1].trim().replace(/,\s*$/, '');
    const state = m1[2] || '';
    if (city && !/^\d/.test(city) && city.length >= 4) {
      if (state && _US_STATE_ABBREVS.has(state.toLowerCase())) {
        return `${_titleCaseWords(city)}, ${state.toUpperCase()}`;
      }
      return _titleCaseWords(city);
    }
  }

  const m2 = title.match(_NEIGHBORHOOD_IN_RE);
  if (m2) {
    const city = m2[1].trim().replace(/,\s*$/, '');
    const state = m2[2] || '';
    if (city && !/^\d/.test(city) && city.length >= 4) {
      if (state && _US_STATE_ABBREVS.has(state.toLowerCase())) {
        return `${_titleCaseWords(city)}, ${state.toUpperCase()}`;
      }
      return _titleCaseWords(city);
    }
  }

  return null;
}

/* -------------------------------------------------------------- IDX Broker */

//: Markup only IDX Broker produces. Required before reading any of its fields, because names like
//: `address` and `state` are ordinary form fields anywhere else and would otherwise pick up an agent's
//: office address from a contact form.
const _IDX_BROKER_MARKERS = [
  '#idx-details-content',
  '.IDX-detailsField',
  '[id^="idx-"]',
  '[class^="IDX-"]',
  'form[action*="idxbroker"]',
];

function _onIdxBroker() {
  try {
    if (/\/idx\//i.test(window.location.pathname)) return true;
    return _IDX_BROKER_MARKERS.some((selector) => document.querySelector(selector));
  } catch {
    return false;
  }
}

/**
 * IDX Broker's `coords`, which is the best thing on the page and not what its name suggests.
 *
 * It is not a pair of numbers. It is an array of listing records, each carrying the address, the town,
 * the state, the ZIP and the latitude and longitude, the last two usually as strings:
 *
 *     var coords = [{"address":"301 Channel Drive","cityName":"Island Lake","state":"Illinois",
 *                    "stateAbrv":"IL","zipcode":"60042","lat":"42.281979","lng":"-88.193459",
 *                    "streetNumber":"301","streetName":"Channel Drive","streetDirection":"",
 *                    "unitNumber":"", ...}];
 *
 * Read off a live customer page, so those are the field names rather than a description of them. Note
 * `lat` and `lng`, not `latitude` and `longitude`, and that `state` is the full name with the
 * abbreviation under `stateAbrv`.
 *
 * On some layouts this is the only thing on the page that says where the property is, so treating it as
 * a flat `[lat, lng]` pair means finding nothing at all on those pages. That is exactly what this code
 * did when it was first written from a description instead of from the markup.
 *
 * Returns a record only when there is exactly one. A detail page carries one; the results page on the
 * same site carries twenty-five, and taking the first would confidently describe whichever listing
 * happened to sort first as though it were the whole page.
 */
function _idxRecord() {
  const only = (value) => {
    if (Array.isArray(value)) return value.length === 1 ? value[0] : null;
    return value && typeof value === 'object' ? value : null;
  };

  try {
    const record = only(typeof window !== 'undefined' ? window.coords : null);
    if (record) return record;

    // Not every layout leaves it on `window`: the assignment is often inside an initialiser. Matched as
    // whole JSON rather than field by field, so the object form parses rather than being scraped.
    for (const script of document.querySelectorAll('script:not([src])')) {
      const match = /coords\s*=\s*(\[[\s\S]*?\]|\{[\s\S]*?\})\s*;/.exec(script.textContent || '');
      if (!match) continue;
      try {
        const parsed = only(JSON.parse(match[1]));
        if (parsed) return parsed;
      } catch {
        // Not JSON we can read. Try the next script rather than giving up on the page.
      }
    }
  } catch {
    // Fall through to the lead form.
  }
  return null;
}

function _field(record, names) {
  for (const name of names) {
    const value = record && record[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return '';
}

//: IDX spells the state both ways depending on the layout.
const _IDX_STATE = ['stateAbrv', 'stateAbbr', 'state'];

/**
 * The street line, which is sometimes one field and sometimes four.
 *
 * When `address` is absent it has to be built from the parts. The result must contain a digit, because
 * without a house number the parts can assemble into a street name on its own, which geocodes to the
 * middle of a road that may run for miles.
 */
function _idxStreet(record) {
  const whole = _field(record, ['address', 'streetAddress']);
  if (whole) return whole;

  const composed = [
    _field(record, ['streetNumber']),
    _field(record, ['streetDirection']),
    _field(record, ['streetName']),
    _field(record, ['unitNumber']),
  ].filter(Boolean).join(' ').trim();
  return /\d/.test(composed) ? composed : '';
}

//: The lead-capture form's hidden inputs. The last resort: present on fewer layouts than `coords`, and
//: carrying no coordinates.
const _IDX_INPUTS = {
  street: ['address', 'streetAddress', 'idx-address'],
  city: ['cityName', 'city'],
  state: _IDX_STATE,
  zip: ['zipcode', 'zip', 'postalCode'],
};

function _idxInputValue(names) {
  for (const name of names) {
    const el = document.querySelector(
      `input[name="${name}"], input[id="${name}"], input[name="idx-${name}"]`,
    );
    const value = el && typeof el.value === 'string' ? el.value.trim() : '';
    // IDX ships these inputs empty on pages that are not a single listing, so blank means "not here"
    // rather than "no value".
    if (value) return value;
  }
  return '';
}

function _joinAddress(street, city, state, zip) {
  if (!street || !(city || zip)) return null;
  const tail = [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return tail ? `${street}, ${tail}` : street;
}

/**
 * Read the listing address out of an IDX Broker page.
 *
 * IDX Broker is invisible to every generic strategy: the title and URL carry an MLS id and nothing else,
 * and what JSON-LD exists describes the surrounding WordPress post.
 *
 * The `coords` record is tried first because it is the most complete thing on the page and present on
 * layouts where the lead form is not. Returns null unless the page is unmistakably IDX Broker and names
 * at least a street and a town, since a state on its own is not worth geocoding.
 */
export function extractFromIdxBroker() {
  try {
    if (!_onIdxBroker()) return null;

    const record = _idxRecord();
    if (record) {
      const fromRecord = _joinAddress(
        _idxStreet(record),
        _field(record, ['cityName', 'city']),
        _field(record, _IDX_STATE),
        _field(record, ['zipcode', 'zip', 'postalCode']),
      );
      if (fromRecord) return fromRecord;
    }

    return _joinAddress(
      _idxInputValue(_IDX_INPUTS.street),
      _idxInputValue(_IDX_INPUTS.city),
      _idxInputValue(_IDX_INPUTS.state),
      _idxInputValue(_IDX_INPUTS.zip),
    );
  } catch {
    return null;
  }
}

function _plausible(lat, lng) {
  return (
    Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    // 0,0 is in the Atlantic and is what an uninitialised pair looks like.
    && !(lat === 0 && lng === 0)
  );
}

/**
 * Coordinates the page states outright, rather than an address for us to geocode.
 *
 * Worth more than an address when it is there: it is the position the platform itself is using for its
 * own map, so it needs no geocoding, cannot be mis-geocoded, and costs no round trip.
 */
export function extractCoordsFromPage() {
  try {
    if (!_onIdxBroker()) return null;
    const record = _idxRecord();
    if (!record) return null;
    // Both spellings, because one IDX Broker site uses both: `lat`/`lng` on a detail page and
    // `latitude`/`longitude` on its search results. Strings in every case seen, but numbers cost
    // nothing to take.
    const lat = parseFloat(_field(record, ['lat', 'latitude']));
    const lng = parseFloat(_field(record, ['lng', 'longitude', 'lon']));
    return _plausible(lat, lng) ? { lat, lng } : null;
  } catch {
    return null;
  }
}

/**
 * Extract a city/neighbourhood from URLs like:
 *   /bradenton-fl/               → "Bradenton, FL"
 *   /neighborhoods/melbourne-fl  → "Melbourne, FL"
 *   /neighborhoods/bradenton     → "Bradenton"
 *   /bradenton/                  → "Bradenton"
 */
export function extractNeighborhoodFromUrl(url) {
  try {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname).replace(/^\/|\/$/g, '');
    if (!path) return null;

    const segments = path.split('/').filter(Boolean);

    // Walk from deepest segment upward (most specific first)
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const raw = segments[i].toLowerCase().replace(/\.(html?|php|aspx?)$/, '');
      if (!raw || /^\d/.test(raw) || raw.length < 3 || raw.length > 60) continue;
      if (_isPageNameNotPlace(raw)) continue;
      if (/\d/.test(raw)) continue;
      if (!/^[a-z]+(?:-[a-z]+)*$/.test(raw)) continue;

      const parts = raw.split('-');
      if (parts.length >= 2 && _US_STATE_ABBREVS.has(parts[parts.length - 1])) {
        const state = parts[parts.length - 1].toUpperCase();
        const name = parts.slice(0, -1).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
        if (name) return `${name}, ${state}`;
      }

      return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    }
  } catch { /* best-effort */ }
  return null;
}

// CSS selectors that target footer elements on any website layout
const _FOOTER_SELECTORS = [
  'footer',
  '[role="contentinfo"]',
  '[class*="footer"]',
  '[id*="footer"]',
  '[class*="Footer"]',
  '[id*="Footer"]',
].join(',');

/**
 * Scan the page footer for a US street address.
 * Useful for community/neighbourhood pages where the footer contains
 * the HOA or office address (e.g. "3500 Bishops Gate Blvd, Mt Laurel, NJ 08054").
 */
function extractFromFooter() {
  const footerEls = document.querySelectorAll(_FOOTER_SELECTORS);
  if (!footerEls.length) return null;

  for (const footer of footerEls) {
    const text = (footer.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    const match = text.match(_ADDR_RE);
    if (match) return match[0].trim();

    const noComma = tryNoCommaAddressInText(text);
    if (noComma) return noComma;
  }
  return null;
}

/* ------------------------------------------------- What kind of page is this? */

//: URL shapes that mean "one property", not a list of them. Matched against the path and query.
const LISTING_URL = [
  /\/listing[s]?[/?]/i,
  /\/property[/?-]/i,
  /\/properties\/[^/]+/i,
  /\/home-?details?/i,
  /\/homes?\/[^/]+\/[^/]+/i,
  /\/idx\/[^/]*(detail|listing|property)/i,
  /[?&](listingid|listing_id|mlsid|mls_id|propertyid)=/i,
  //: An identifier of any shape, not just a number. `?id=` followed by a digit was the old test, and
  //: RealtyCandy AeroIDX numbers its listings `OC26110211` — letters first. That one character cost
  //: us every internal click-through on those sites; see `/details/` below.
  /[?&]id=[A-Za-z0-9][A-Za-z0-9-]{3,}/i,
  //: AeroIDX's detail page. `details` alone is too broad to trust as a path word, so it is anchored
  //: to a query string being present, which their detail pages always have and their other pages
  //: do not.
  /\/details\/?\?/i,
];

//: Containers the big IDX platforms mount a listing into. Their presence says the page is theirs; the
//: address arriving late is exactly the behaviour we are waiting for.
const LISTING_CONTAINERS = [
  '.ihf-container', '.ihf-detail', '[class*="ihf-listing"]',   // iHomeFinder / Kestrel
  '#idx-details-content', '.IDX-detailsField', '[id^="idx-"]',  // IDX Broker
  '[class*="ylopo"]', '[data-ylopo]',                            // Ylopo
  '[class*="sierra-listing"]',                                   // Sierra Interactive
  'script[src*="aeroidx"]', '[class*="aeroidx"]',                // RealtyCandy AeroIDX
  '[itemtype*="SingleFamilyResidence"]', '[itemtype*="Residence"]',
];

//: An MLS number on the page. Strong: index pages list many, detail pages name one, and neither a home
//: page nor a blog post carries one at all.
const MLS_ON_PAGE = /\bMLS\s*#?\s*[:\s]?\s*[A-Z0-9-]{5,}/i;

/**
 * Does this page look like one property rather than a list of them or a marketing page?
 *
 * Three things hang off this answer, and only the first is in this file:
 *
 * - **Which order the strategies above run in.** A street published on a page about an area is
 *   usually not what the page is about; a street published on a page about a house is.
 * - **Whether an unreadable page gets a label** saying we are showing the general area.
 * - **How long we are willing to wait**, in `detect-address.js`. A page that is not a listing gets
 *   one second instead of three, on the reasonable ground that no address is coming.
 *
 * Which makes a false negative expensive several times over, and RealtyCandy's AeroIDX was the proof.
 * Their detail pages are `/details/?id=OC26110211`, matching none of the shapes above — the old
 * identifier test wanted a digit after `id=` and theirs starts with letters. So the page was not a
 * listing, so it got the one-second grace, and AeroIDX rewrites the URL and title at about 1500ms.
 * Measured on `teamdoherty.com`: the reader gave up at 1002ms with nothing, half a second early, and
 * then the fallback to the realtor's configured address went unlabelled as well, because labelling is
 * gated on this same answer. One missed platform, both failures.
 *
 * A false positive puts an explanatory line on a page that had no listing, which is mild. A false
 * negative reads nothing and then presents another town as this house, which is the failure this
 * module exists to stop. Even so this stays conservative, because a label that shows up on the wrong
 * pages stops being read.
 */
export function looksLikeSingleListing({ scanText = true } = {}) {
  try {
    const href = window.location.href || '';
    if (LISTING_URL.some((pattern) => pattern.test(href))) return true;
    if (LISTING_CONTAINERS.some((selector) => document.querySelector(selector))) return true;
    if (!scanText) return false;
    // `textContent`, not `innerText`: the latter forces a layout pass, and this runs on every page view
    // on every customer site. `scanText: false` skips even this while polling, because reading the whole
    // body builds the entire string before the slice and we would be doing it several times a second.
    const text = (document.body && document.body.textContent) || '';
    return MLS_ON_PAGE.test(text.slice(0, 4000));
  } catch {
    return false;
  }
}

/**
 * Top-level entry point used by the popup/inline SDK bundles.
 *
 * Returns the address, or null. Use ``readAddress`` when you also need to know which strategy
 * produced it, which is nearly always: "we found an address" hides the difference between reading a
 * street address off the page and inventing a town from a word in a path.
 */
export function extractAddressFromPage(options) {
  return readAddress(options).address;
}

/**
 * The same reading, with its provenance.
 *
 * ``{ address, source }``, where ``source`` names the strategy that won and is null when nothing did.
 *
 * The source exists because a boolean hid the failures that mattered. A site that used to read a
 * street address from its structured data and now guesses a town from its path still returns
 * something truthy and still puts a pin on a map, so nothing — not a test, not the real-page probe,
 * not production — could tell the two apart. It also took three browser sessions in one afternoon to
 * discover that AeroIDX, a platform rolled out across agent sites, was being carried entirely by
 * ``url``, our last strategy before guessing.
 *
 * ``singleListing`` says whether this page is one house for sale, which changes the order. Pass it
 * when you already know — ``detect-address.js`` does, from a verdict that is taken once with the full
 * check and then kept as the page fills in, which is better evidence than anything we can work out
 * here from scratch. Left out, it is worked out on the spot.
 */
export function readAddress({ singleListing } = {}) {
  const listing = singleListing === undefined ? looksLikeSingleListing() : Boolean(singleListing);

  // IDX Broker first, because on those pages every generic strategy below is actively misleading: the
  // title and URL carry only an MLS id, and the JSON-LD describes the WordPress post rather than the
  // property. Gated on the platform's own markup, so a contact form's "address" field on some other
  // site cannot trigger it. Contributed by Dream Schools, where four of ten customers are on IDX Broker.
  const fromIdxBroker = extractFromIdxBroker();
  if (fromIdxBroker) return { address: fromIdxBroker, source: 'idx-broker' };

  // Title next: on a listing page the address is the page's subject and sits at the start of the
  // title. Structured data may describe the agency or the blog post around the listing instead. This
  // only ever returns a street address — a title that merely names a place is a guess and is read
  // further down — so it is above everything on both kinds of page.
  const fromTitle = extractFromDocumentTitle();
  if (fromTitle) return { address: fromTitle, source: 'title' };

  const structuredData = () => {
    const fromJsonLd = extractFromJsonLd();
    if (fromJsonLd) return { address: fromJsonLd, source: 'json-ld' };
    const fromOg = extractFromOgMeta();
    if (fromOg) return { address: fromOg, source: 'open-graph' };
    const fromMicrodata = extractFromMicrodata();
    if (fromMicrodata) return { address: fromMicrodata, source: 'microdata' };
    return null;
  };

  // A full address spelled out in the web address, e.g.
  // `/3309-n-indian-river-drive-fort-pierce-fl-34946/` or `?address=27301-Via-San-Pedro-…`.
  //
  // This used to run *after* the footer scan, which was wrong and is the kind of wrong that only
  // shows up on a real page. The web address is about the page; a footer is about the office. On an
  // AeroIDX listing the URL holds the only correct address anywhere on the page while the agency's
  // own office sits in the body, so a footer-shaped office line would have beaten the listing.
  const streetInUrl = () => {
    const fromUrl = extractAddressFromUrl(window.location.href);
    return fromUrl ? { address: fromUrl, source: 'url' } : null;
  };

  // Footer: community and neighbourhood pages where the only address is the HOA or office line. Not
  // a listing address, and it is placed after the URL for exactly that reason.
  const footer = () => {
    const fromFooter = extractFromFooter();
    return fromFooter ? { address: fromFooter, source: 'footer' } : null;
  };

  // Not an address at all: a place name inferred from the title or a path segment. Refused on
  // anything that looks like a single property — see `geocode.js`. Reported as its own source so that
  // a customer resolving this way shows up as one.
  const placeName = () => {
    const guessedFromTitle = extractNeighborhoodFromTitle(document.title);
    if (guessedFromTitle) return { address: guessedFromTitle, source: 'title-place-name' };
    const guessedFromUrl = extractNeighborhoodFromUrl(window.location.href);
    if (guessedFromUrl) return { address: guessedFromUrl, source: 'url-place-name' };
    return null;
  };

  /*
   * The place name is last on a house and fourth on everything else, and that difference is the whole
   * of this change.
   *
   * On a house it has to be last: a town inferred from a word in a path, shown as confidently as a
   * street we actually read, is the substitution this module exists to stop.
   *
   * On a page that is not a house it has to beat the structured data, the footer and the realtor's
   * configured address, because a street published on a page about an area is usually about something
   * else. Found on `dreamneighborhoodrealty.com/neighborhood/hollywood-hills-ca/`, which publishes
   * `{"@type":"Place","name":"Hollywood Hills, CA"}` with `streetAddress: "2000 N Fuller Ave"` and the
   * same street again in `og:street-address`. So the reader answered with one house four miles down
   * the hill, on a page about the whole neighborhood, and the name the visitor wanted was sitting in
   * the path all along. An office line in a footer is the same mistake with a different owner.
   *
   * A street spelled out in the web address still wins on both, because that is the page naming its
   * own subject rather than us inferring one.
   */
  const order = listing
    ? [structuredData, streetInUrl, footer, placeName]
    : [streetInUrl, placeName, structuredData, footer];

  for (const strategy of order) {
    const read = strategy();
    if (read) return read;
  }

  return { address: null, source: null };
}
