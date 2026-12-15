// Freeform AI route for the Ask card. Same handler as /api/ask (ask.mjs), on its own path so Netlify can
// enforce a strict per-IP limit on the AI calls across ALL function instances (the in-memory limits in
// ask.mjs / askAi.mjs only see one instance). 6 AI requests per minute per IP; further requests get a 429.
import ask from "./ask.mjs";

export default (req, context) => ask(req, context);

export const config = {
  path: "/api/ask-ai",
  rateLimit: { windowLimit: 6, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
