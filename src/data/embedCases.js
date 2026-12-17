// The partner-snippet test cases shown on /embed-test/flags/.
// attrs are exactly what a partner would put on the script tag.
export const cases = [
  { slug: "default", title: "Inline: everything on", attrs: {}, note: "Pinned to inline so the box stays in the page. The Summary/Clear chip, topic chips and Settings chip are all showing, and the address is found on the page." },
  { slug: "chips-off", title: "Chips off", attrs: { "data-chips": "false" }, note: "No topic chips and no Settings chip (nothing to switch). The Clear chip, typed questions and auto-detect still work." },
  { slug: "auto-detect-off", title: "Auto-detect off", attrs: { "data-auto-detect": "false" }, note: "This page shows an address, but the box ignores it. The buyer types the address first." },
  { slug: "controls-off", title: "Controls off", attrs: { "data-controls": "false" }, note: "No chip bar at all: no Summary/Clear, no topic chips, no Settings chip. Just the address and the question box." },
  { slug: "auto-detect-off-address", title: "Auto-detect off + address set by the site", attrs: { "data-auto-detect": "false", "data-address": "233 Peachtree Street NE, Atlanta, GA 30303" }, note: "An address set with data-address is always honoured, even with auto-detect off." },
  { slug: "all-off", title: "Everything off", attrs: { "data-chips": "false", "data-auto-detect": "false", "data-controls": "false" }, note: "The plainest box: the buyer types an address, then a question." },
];
export const snippet = (attrs, src) => '<script src="' + src + '" async' + Object.entries(attrs).map(([k, v]) => " " + k + '="' + v + '"').join("") + "><\/script>";
