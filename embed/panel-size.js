// Desktop pop-up size. MIT, like the rest of this repository.
//
// The panel is anchored to the bottom-right, above the launcher. A saved size
// is clamped into the viewport. Phones use a full-screen panel instead.

export const PANEL_SIZE_KEY = "dn_ask_panel_size";
export const PANEL_MIN_W = 320;
export const PANEL_MIN_H = 420;
export const PANEL_DEFAULT_W = 640;
export const PANEL_DEFAULT_H = 800;
export const PHONE_MAX_W = 640;

// Room for the launcher and the screen edges.
const MARGIN_X = 32;
const MARGIN_Y = 96;

export function isPhone(viewportWidth) {
  return Number(viewportWidth) <= PHONE_MAX_W;
}

export function maxSize(viewportWidth, viewportHeight) {
  return {
    width: Math.max(160, Math.round(Number(viewportWidth) - MARGIN_X)),
    height: Math.max(160, Math.round(Number(viewportHeight) - MARGIN_Y)),
  };
}

export function clampSize(width, height, viewportWidth, viewportHeight) {
  const max = maxSize(viewportWidth, viewportHeight);
  const minW = Math.min(PANEL_MIN_W, max.width);
  const minH = Math.min(PANEL_MIN_H, max.height);
  const w = Number(width);
  const h = Number(height);
  return {
    width: Math.round(Math.min(max.width, Math.max(minW, Number.isFinite(w) ? w : PANEL_DEFAULT_W))),
    height: Math.round(Math.min(max.height, Math.max(minH, Number.isFinite(h) ? h : PANEL_DEFAULT_H))),
  };
}

export function defaultSize(viewportWidth, viewportHeight) {
  return clampSize(PANEL_DEFAULT_W, PANEL_DEFAULT_H, viewportWidth, viewportHeight);
}

export function expandedSize(viewportWidth, viewportHeight) {
  return maxSize(viewportWidth, viewportHeight);
}

export function parseStored(raw) {
  if (raw == null || raw === "") return null;
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== "object") return null;
    const userWidth = Number(o.userWidth != null ? o.userWidth : o.width);
    const userHeight = Number(o.userHeight != null ? o.userHeight : o.height);
    if (!Number.isFinite(userWidth) || !Number.isFinite(userHeight)) return null;
    return { userWidth, userHeight, expanded: !!o.expanded };
  } catch {
    return null;
  }
}

export function serializeSize(state) {
  return JSON.stringify({
    userWidth: state.userWidth,
    userHeight: state.userHeight,
    expanded: !!state.expanded,
  });
}
