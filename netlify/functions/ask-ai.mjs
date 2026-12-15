// Freeform AI route for the Ask card. Same handler as /api/ask (ask.mjs), on its own path: ask.mjs only honours
// the AI path here, so the embed and old clients can never reach it. The path also carries a Netlify per-IP rate
// limit (6/min). NOTE: that rule was not enforced on the deploy preview in testing; the limits that were verified
// are the shared (Netlify Blobs) counters in netlify/lib/askAi.mjs: 5/min and 30/hour per IP, 1500/day overall.
import ask from "./ask.mjs";

export default (req, context) => ask(req, context);

export const config = {
  path: "/api/ask-ai",
  rateLimit: { windowLimit: 6, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
