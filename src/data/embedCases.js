// The partner-snippet test cases shown on /embed-test/flags/.
// attrs are exactly what a partner would put on the script tag.
export const cases = [
  { slug: "default", title: "Default: everything on", attrs: {}, note: "No settings. Chips, settings gear and Clear are all showing, and the address is found on the page." },
  { slug: "chips-off", title: "Chips off", attrs: { "data-chips": "false" }, note: "No topic chips and no settings gear (nothing to switch). Typed questions, Clear and auto-detect still work." },
  { slug: "auto-detect-off", title: "Auto-detect off", attrs: { "data-auto-detect": "false" }, note: "This page shows an address, but the box ignores it. The buyer types the address first." },
  { slug: "controls-off", title: "Controls off", attrs: { "data-controls": "false" }, note: "No chips, no settings gear, no Clear button. Just the address and the question box." },
  { slug: "auto-detect-off-address", title: "Auto-detect off + address set by the site", attrs: { "data-auto-detect": "false", "data-address": "233 Peachtree Street NE, Atlanta, GA 30303" }, note: "An address set with data-address is always honoured, even with auto-detect off." },
  { slug: "all-off", title: "Everything off", attrs: { "data-chips": "false", "data-auto-detect": "false", "data-controls": "false" }, note: "The plainest box: the buyer types an address, then a question." },
];
export const snippet = (attrs, src) => '<script src="' + src + '" async' + Object.entries(attrs).map(([k, v]) => " " + k + '="' + v + '"').join("") + "><\/script>";
