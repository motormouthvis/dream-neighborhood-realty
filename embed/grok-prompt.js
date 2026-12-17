// Talk to Grok prompt. MIT, like the rest of this repository.
//
// The prompt always names the connector URL first, then tells Grok to ask the
// user what it can tell them about the listing address. Keep that order and
// wording. Do not add steering ("safe", "good for families") or anything
// about who lives in an area.

export const DN_MCP_URL = "https://data.dreamneighborhood.com/mcp";

// Frozen sentence. Tests lock this string.
export const GROK_PROMPT_PREFIX =
  "Use the Dream Neighborhood connector at " + DN_MCP_URL + ". " +
  "Then ask the user what it can tell them about ";

export function buildGrokPrompt(address) {
  return GROK_PROMPT_PREFIX + String(address || "").trim() + ".";
}

// Empty when there is no address, so the button is not a prompt-less link.
export function grokHref(address) {
  const a = String(address || "").trim();
  if (!a) return "";
  return "https://grok.com/?q=" + encodeURIComponent(buildGrokPrompt(a));
}
