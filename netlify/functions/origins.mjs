// Origins allowed to call the Ask endpoints from a browser: this site, its
// Netlify deploys (including deploy previews), localhost, and ALLOWED_ORIGINS.
// A request with no Origin is refused, so a bare curl is not an open proxy.

const SITE_ORIGINS = new Set([
  "https://dreamneighborhoodrealty.com",
  "https://www.dreamneighborhoodrealty.com",
  "https://dream-neighborhood-realty.netlify.app",
]);
const EXTRA_ORIGINS = new Set(String(process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean));
const PREVIEW_ORIGIN = /^https:\/\/(deploy-preview-\d+|[a-z0-9-]+)--dream-neighborhood-realty\.netlify\.app$/;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export const originAllowed = (o) => SITE_ORIGINS.has(o) || EXTRA_ORIGINS.has(o) || PREVIEW_ORIGIN.test(o) || LOCAL_ORIGIN.test(o);
