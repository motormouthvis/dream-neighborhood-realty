// Address suggestions for the Ask box. The browser never sees the data key.
// GET (with an Origin header) and POST both work. Same-origin GET from the
// page omits Origin, so the embed POSTs. dn-data is always called with GET.
import { originAllowed } from "./origins.mjs";

const BASE = (process.env.DN_DATA_API_BASE || "https://data.dreamneighborhood.com/api/v1").replace(/\/+$/, "");
const PLACEHOLDER_KEY = "your-dream-neighborhood-api-key";

const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 120;
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...cors },
  });
}

function finite(v, lo, hi) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
}

async function readQuery(req) {
  const url = new URL(req.url);
  let q = url.searchParams.get("q");
  let limit = url.searchParams.get("limit");
  let lat = url.searchParams.get("lat");
  let lng = url.searchParams.get("lng");
  if (req.method === "POST") {
    try {
      const body = await req.json();
      if (body && typeof body === "object") {
        if (body.q != null) q = body.q;
        if (body.limit != null) limit = body.limit;
        if (body.lat != null) lat = body.lat;
        if (body.lng != null) lng = body.lng;
      }
    } catch { /* query string still applies */ }
  }
  q = String(q || "").trim().slice(0, 200);
  let n = Number(limit);
  if (!Number.isFinite(n) || n < 1) n = 6;
  n = Math.min(10, Math.round(n));
  return { q, limit: n, lat: finite(lat, -90, 90), lng: finite(lng, -180, 180) };
}

export default async (req, context) => {
  const origin = req.headers.get("origin");
  const cors = origin && originAllowed(origin)
    ? {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "600",
      vary: "Origin",
    }
    : { vary: "Origin" };
  if (!origin || !originAllowed(origin)) {
    return json({ error: "origin_not_allowed", message: "This website isn't allowed to use this Ask box yet. Add it to ALLOWED_ORIGINS on the server." }, 403, cors);
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "GET" && req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);

  const { q, limit, lat, lng } = await readQuery(req);
  if (q.length < 2) return json({ results: [] }, 200, cors);

  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "anon";
  if (limited(ip)) return json({ error: "rate_limited", results: [] }, 429, cors);

  const key = String(process.env.DN_DATA_API_KEY || "").trim();
  if (!key || key === PLACEHOLDER_KEY) return json({ error: "not_configured", results: [] }, 503, cors);

  const params = new URLSearchParams({ q, limit: String(limit) });
  if (lat != null) params.set("lat", String(lat));
  if (lng != null) params.set("lng", String(lng));
  const upstream = `${BASE}/addresses/suggest/?${params}`;
  if (upstream.includes(key)) return json({ error: "upstream", results: [] }, 502, cors);
  try {
    const r = await fetch(upstream, {
      headers: { Authorization: `Api-Key ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return json({ error: "upstream", results: [] }, 502, cors);
    const body = await r.json();
    const results = (Array.isArray(body?.results) ? body.results : []).slice(0, limit).map((item) => ({
      kind: item && item.kind ? String(item.kind) : "",
      label: String(item && item.label || "").trim(),
      query: String(item && (item.query || item.label) || "").trim(),
    })).filter((item) => item.label && item.query);
    return json({ results }, 200, cors);
  } catch {
    return json({ error: "upstream", results: [] }, 502, cors);
  }
};

export const config = { path: "/api/suggest" };
