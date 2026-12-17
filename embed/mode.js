// How the embed chooses pop-up vs inline. MIT, like the rest of this repository.
//
// 1. data-mode on the script tag wins ("popup" or "inline"; "pop-up" counts as popup).
// 2. Otherwise data-mode on the [data-dn-ask] element wins.
// 3. Otherwise a [data-dn-ask] element means inline, which is how existing
//    container installs stay in the page.
// 4. Otherwise a plain script tag is a pop-up.

export function normalizeMode(value) {
  const v = String(value || "").trim().toLowerCase();
  if (v === "popup" || v === "pop-up") return "popup";
  if (v === "inline") return "inline";
  return "";
}

export function resolveMode({ scriptMode, containerMode, hasContainer } = {}) {
  const fromScript = normalizeMode(scriptMode);
  if (fromScript) return fromScript;
  const fromContainer = normalizeMode(containerMode);
  if (fromContainer) return fromContainer;
  if (hasContainer) return "inline";
  return "popup";
}

// Which experiences the box shows. data-show="ask", "talk", or "ask,talk".
// The script tag wins when it has the attribute. An unknown name, or no
// recognized name, shows both. Order and spaces around the comma don't matter.
export function resolveShow({ scriptShow, containerShow } = {}) {
  const raw = scriptShow !== undefined ? scriptShow : containerShow;
  if (raw == null) return { ask: true, talk: true };
  const tokens = String(raw).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!tokens.length || tokens.some((t) => t !== "ask" && t !== "talk")) {
    return { ask: true, talk: true };
  }
  return { ask: tokens.includes("ask"), talk: tokens.includes("talk") };
}
