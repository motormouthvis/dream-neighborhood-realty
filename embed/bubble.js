// Launcher speech bubble. MIT, like the rest of this repository.
//
// The street is the address up to the first comma. {{address}} in a custom
// data-tooltip is replaced with that street. "false" turns the bubble off.

export const LAUNCHER_LABEL = "Ask about the neighborhood";
export const LAUNCHER_LABEL_SHORT = "Ask";
export const BUBBLE_DISMISS_KEY = "dn_ask_bubble_dismissed";
export const BUBBLE_ASK = "Ask about the neighborhood around {{address}}";
export const BUBBLE_TALK = "Talk to Grok about the neighborhood around {{address}}";

export function streetOf(address) {
  return String(address || "").split(",")[0].trim();
}

// undefined attribute -> default copy. "false" / "0" / "no" / "off" -> hidden.
export function resolveTooltip(raw) {
  if (raw == null) return { enabled: true, template: "" };
  const v = String(raw).trim();
  if (/^(false|0|no|off)$/i.test(v)) return { enabled: false, template: "" };
  return { enabled: true, template: v };
}

export function bubbleText({ address, talkOnly, template, enabled }) {
  if (!enabled) return "";
  const street = streetOf(address);
  const tpl = template || (talkOnly ? BUBBLE_TALK : BUBBLE_ASK);
  if (tpl.includes("{{address}}") && !street) return "";
  return tpl.split("{{address}}").join(street);
}
