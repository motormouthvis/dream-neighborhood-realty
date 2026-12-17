// Ask Dream Neighborhood — embeddable card.
//
// Pop-up (default). One tag, a floating button, a panel with the ask box
// and Talk to Grok:
//
//   <script src="https://dreamneighborhoodrealty.com/embed/ask.js" async></script>
//
// Inline, in place, for anyone who already embeds the box in the page:
//
//   <script src="https://dreamneighborhoodrealty.com/embed/ask.js" async data-mode="inline"></script>
//
// Or drop a container where it should sit (this stays inline even without
// data-mode, so existing installs keep their layout):
//
//   <div data-dn-ask></div>
//   <script src="https://dreamneighborhoodrealty.com/embed/ask.js" async></script>
//
// data-mode on the script tag wins: "popup" or "inline" ("pop-up" is popup).
// data-show="ask", "talk", or "ask,talk" (default both) on the script tag or
// the container. The script tag wins. Unknown values show both.
// The launcher reads "Ask about the neighborhood" ("Ask" on a narrow phone),
// in every mode. A speech bubble names the street and can be dismissed for
// the session. On a desktop the panel opens at 640×800 (never taller than the
// viewport minus 96px), can be resized from the top and left, and remembers
// that size.
// data-address="123 Main St, City, ST 12345" overrides auto-detect.
//
// Optional settings, set on the script tag or the container (all default to
// on; "false", "0", "no" or "off", in any case, turn one off):
//   data-chips="false"        hide the topic chips
//   data-auto-detect="false"  don't read the address from the host page
//                             (a data-address on the tag is still honoured;
//                             otherwise the buyer types the address)
//   data-controls="false"     hide the whole chip bar: Summary/Clear, the topic
//                             chips and the settings chip (data-show-controls
//                             works too)
//
// Finds the listing address on the host page with Dream Neighborhood's own
// address detector (vendored verbatim, v7), then renders an "ask about this
// home" box inside a Shadow DOM so host-page CSS can't leak in or out.
// Under the box sit question chips that remember which topics this buyer asks
// about, in a small first-party cookie on the host site (dn_ask_topics).
// Questions go to /api/ask on the script's own origin, and address suggestions
// go to /api/suggest. The API key never leaves the server.
import { detectPageAddress } from "../vendor/address-detector/detect-address.js";
import { buildGrokPrompt, grokHref } from "./grok-prompt.js";
import { resolveMode, resolveShow } from "./mode.js";
const AI_NAMES = ["Grok", "ChatGPT", "Claude", "Gemini"];
const AI_MARK = { Grok: "Gr", ChatGPT: "GPT", Claude: "Cl", Gemini: "Ge" };
const STARTERS = ["Is this a good area for kids?", "What's the commute like?", "How safe is it at night?", "What's nearby to walk to?"];
// ChatGPT (?q=) and Claude (claude.ai/new?q=) put the prompt in the composer.
// Checked against reports that retested those URLs in November 2026.
// Gemini ignores ?q= and ?prompt_text=, so that tile copies the prompt instead.
const AI_PREFILL = {
  ChatGPT: (prompt) => "https://chatgpt.com/?q=" + encodeURIComponent(prompt),
  Claude: (prompt) => "https://claude.ai/new?q=" + encodeURIComponent(prompt),
};
import { bubbleText, resolveTooltip, LAUNCHER_LABEL, LAUNCHER_LABEL_SHORT, BUBBLE_DISMISS_KEY } from "./bubble.js";
import {
  PANEL_SIZE_KEY, PANEL_DEFAULT_W, PANEL_DEFAULT_H, isPhone, clampSize, expandedSize, parseStored, serializeSize,
} from "./panel-size.js";

(function () {
  "use strict";
  if (window.__dnAskEmbedLoaded) return;
  window.__dnAskEmbedLoaded = true;

  const script =
    document.currentScript ||
    Array.from(document.scripts).find((s) => /\/embed\/ask\.js(\?|$)/.test(s.src || ""));
  const apiBase = (script && script.src ? new URL(script.src).origin : "https://dreamneighborhoodrealty.com");
  const ENDPOINT = apiBase + "/api/ask";
  const SUGGEST = apiBase + "/api/suggest";

  // ---------- styles (scoped to the shadow root) ----------
  const CSS = `
:host { all: initial; display: block; contain: content; }
:host([data-dn-mode="popup"]) { contain: none; position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: transparent; overflow: visible; pointer-events: none; z-index: 2147483000; }
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
.dn { letter-spacing: normal; word-spacing: normal; text-transform: none; text-indent: 0; text-shadow: none; text-decoration: none; font-style: normal; font-weight: 400; font-variant: normal; white-space: normal; direction: ltr; visibility: visible; font-family: "Urbanist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #14201d; line-height: 1.45; -webkit-font-smoothing: antialiased; text-align: left; font-size: 16px; }
.dn button, .dn input { font-family: inherit; }
.card { background: #fff; border: 1px solid rgba(20,32,29,.1); border-radius: 24px; box-shadow: 0 18px 40px -24px rgba(20,32,29,.45); overflow: hidden; max-width: 100%; }
.head { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; justify-content: space-between; padding: 20px 20px 0; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 700; letter-spacing: .2em; text-transform: uppercase; color: #3b5550; }
h2 { margin: 6px 0 0; font-family: "Fraunces", ui-serif, Georgia, serif; font-weight: 500; font-size: 22px; letter-spacing: -.01em; color: #14201d; }
.addr { margin: 4px 0 0; font-size: 13px; color: #6b7a72; }
.addr b { color: #38463f; font-weight: 600; }
.body { padding: 16px 20px 18px; }
.row { display: flex; align-items: flex-start; gap: 12px; }
form { flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px; background: #f1ece1; border: 1px solid rgba(20,32,29,.12); border-radius: 999px; padding: 6px 6px 6px 18px; transition: border-color .15s; }
form:focus-within { border-color: #3b5550; }
input[type=text] { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font-size: 16px; color: #14201d; padding: 9px 0; }
input[type=text]::placeholder { color: #6b7a72; opacity: 1; }
.send { flex: none; width: 40px; height: 40px; border-radius: 999px; border: 0; background: #3b5550; color: #fff; display: grid; place-items: center; cursor: pointer; transition: background .15s; }
.send:hover { background: #2a3e3a; }
.send:disabled { opacity: .5; cursor: default; }
.send:focus-visible, .chip:focus-visible, .nav button:focus-visible, .clear:focus-visible { outline: 2px solid #5c7a72; outline-offset: 3px; }
.hint { margin: 8px 0 0 18px; font-size: 12px; color: #6b7a72; }
.hint strong { font-weight: 600; }
@keyframes pulse { 50% { opacity: .35; } }
.chips { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; }
.chip { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 34px; line-height: 1; border: 1px solid rgba(20,32,29,.14); background: #fff; border-radius: 999px; padding: 0 12px; font-size: 12px; font-weight: 500; color: #38463f; cursor: pointer; }
/* Toggle chips: the label and "Clear" share one grid cell, so a chip never changes size. */
.chip.tg { display: inline-grid; place-items: center; }
.chip.tg > span { grid-area: 1 / 1; white-space: nowrap; }
.chip.tg > .cx, .chip.tg.act > .cl { visibility: hidden; }
.chip.tg.act > .cx { visibility: visible; }
.chip.tg > .cl.gl { display: inline-flex; align-items: center; gap: 6px; }
.chip.tg.act { border-color: #3b5550; color: #3b5550; }
.chipwrap { position: relative; }
.chip:hover { border-color: #3b5550; color: #3b5550; }
.chip:disabled { opacity: .55; cursor: default; }
.clear { border: 0; background: none; padding: 4px 2px; font-size: 11px; color: #6b7a72; text-decoration: underline; cursor: pointer; }
.clear:hover { color: #3b5550; }
.panel { margin-top: 16px; border: 1px solid rgba(20,32,29,.1); border-radius: 18px; background: #fbf9f4; }
.nav { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border-bottom: 1px solid rgba(20,32,29,.08); }
.nav button { flex: none; width: 34px; height: 34px; border-radius: 999px; border: 1px solid rgba(20,32,29,.14); background: #fff; color: #3b5550; display: grid; place-items: center; cursor: pointer; padding: 0; }
.nav button:hover:not(:disabled) { border-color: #3b5550; }
.nav button:disabled { opacity: .35; cursor: default; }
.count { font-size: 12px; font-weight: 600; color: #38463f; font-variant-numeric: tabular-nums; }
.view { max-height: min(460px, 62vh); overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.status { margin: 14px 0 0; font-size: 13px; color: #6b7a72; }
.status.err { color: #a2453b; }
.q { align-self: flex-end; flex: none; max-width: 88%; background: #3b5550; color: #fff; border-radius: 18px 18px 4px 18px; padding: 10px 14px; font-size: 14px; overflow-wrap: anywhere; }
.a { flex: none; background: #f6f2e9; border-radius: 4px 18px 18px 18px; padding: 12px 14px; font-size: 14px; line-height: 1.5; color: #38463f; min-width: 0; }
.a .t { margin: 0; font-weight: 600; color: #14201d; }
.a .x { margin: 4px 0 0; }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin-top: 12px; }
.fact { background: #fff; border-radius: 12px; padding: 8px 12px; min-width: 0; }
.fact .l { font-size: 11px; color: #6b7a72; } .fact .v { font-size: 13px; font-weight: 600; color: #14201d; overflow-wrap: anywhere; } .fact .s { font-size: 11px; color: #6b7a72; }
.scroll { margin-top: 12px; overflow-x: auto; -webkit-overflow-scrolling: touch; }
table { width: 100%; min-width: 30rem; border-collapse: separate; border-spacing: 0; text-align: left; font-size: 12px; }
th, td { padding: 8px; vertical-align: top; border-top: 1px solid rgba(20,32,29,.1); }
thead th { border-top: 0; vertical-align: bottom; font-weight: 600; color: #14201d; }
tbody th { font-weight: 500; color: #6b7a72; white-space: nowrap; }
.src { margin: 10px 0 0; font-size: 11px; line-height: 1.4; color: #6b7a72; }
.pending { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #6b7a72; }
.pending i { font-style: normal; animation: pulse 1.2s infinite; }
.pending i:nth-of-type(2) { animation-delay: .15s; } .pending i:nth-of-type(3) { animation-delay: .3s; }
.foot { border-top: 1px solid rgba(20,32,29,.08); padding: 10px 20px; font-size: 11px; color: #6b7a72; }
.foot a { color: #3b5550; }
.dn { container-type: inline-size; }
.head { position: relative; }
.hl { flex: 1 1 220px; min-width: 0; }
.sw:focus-visible, .plus:focus-visible, .xb:focus-visible, .forget:focus-visible, .link:focus-visible { outline: 2px solid #5c7a72; outline-offset: 3px; }
/* Preferences opens inline under the chip bar, in the same spot answers show. */
.pop { margin-top: 16px; border: 1px solid rgba(20,32,29,.1); border-radius: 18px; background: #fbf9f4; padding: 14px 16px; }
.poph { margin: 0 0 10px; font-size: 13px; font-weight: 700; color: #14201d; }
.pref { background: #fff; border-radius: 12px; padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 14px; color: #38463f; }
.sw { position: relative; flex: none; width: 44px; height: 26px; border-radius: 999px; border: 0; padding: 0; background: #3b5550; cursor: pointer; transition: background .15s; }
.sw[aria-checked=false] { background: rgba(20,32,29,.25); }
.sw i { position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.3); transition: transform .15s; }
.sw[aria-checked=true] i { transform: translateX(18px); }
.forget { margin-top: 12px; border: 0; background: none; padding: 0; font-size: 12px; color: #6b7a72; text-decoration: underline; cursor: pointer; }
.forget:hover { color: #3b5550; }
.addrline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.link { border: 0; background: none; padding: 0; font-size: 12px; color: #6b7a72; text-decoration: underline; cursor: pointer; margin-top: 4px; }
.link:hover { color: #3b5550; }
.plus { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; margin: 2px 0 -6px -4px; border: 0; background: none; color: #6b7a72; border-radius: 6px; padding: 0 4px; font-size: 12px; font-weight: 400; cursor: pointer; }
.plus:hover { color: #3b5550; text-decoration: underline; text-underline-offset: 3px; }
.xb { flex: none; width: 24px; height: 24px; border-radius: 999px; border: 1px solid rgba(20,32,29,.14); background: #fff; color: #6b7a72; font-size: 16px; line-height: 1; padding: 0; cursor: pointer; display: inline-grid; place-items: center; }
.xb:hover { border-color: #3b5550; color: #3b5550; }
.cmpform { margin-top: 8px; padding: 3px 4px 3px 14px; gap: 6px; }
.cmpform input[type=text] { font-size: 14px; padding: 6px 0; }
.cmpform .send { width: 30px; height: 30px; }
.cols { display: grid; grid-template-columns: 1fr; gap: 14px; }
.colw { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.tag { margin: 0; font-size: 13px; font-weight: 600; color: #3b5550; }
@container (min-width: 600px) { .cols { grid-template-columns: 1fr 1fr; } }
@media (max-width: 520px) { .head, .body { padding-left: 16px; padding-right: 16px; } h2 { font-size: 20px; } .view { padding: 12px; } .foot { padding: 10px 16px; } }
.grok { display: flex; align-items: center; justify-content: center; margin-top: 12px; min-height: 44px; padding: 0 16px; border-radius: 999px; border: 1px solid #3b5550; background: #fff; color: #3b5550; font-size: 14px; font-weight: 600; text-decoration: none; cursor: pointer; }
.grok:hover { background: #f6f2e9; }
.grok:focus-visible { outline: 2px solid #5c7a72; outline-offset: 3px; }
.dock { pointer-events: auto; position: fixed; z-index: 4; right: max(16px, env(safe-area-inset-right)); bottom: max(16px, env(safe-area-inset-bottom)); display: flex; align-items: flex-end; gap: 10px; max-width: calc(100vw - 24px); }
.bubble { position: relative; max-width: 240px; margin: 0; background: #fff; color: #14201d; border-radius: 16px 16px 4px 16px; padding: 10px 28px 10px 12px; box-shadow: 0 12px 28px -14px rgba(20,32,29,.7); border: 1px solid rgba(20,32,29,.08); font: 500 13px/1.35 "Urbanist", ui-sans-serif, system-ui, sans-serif; }
.bubble p { margin: 0; }
.bubble-x { position: absolute; top: 2px; right: 2px; width: 22px; height: 22px; border: 0; border-radius: 999px; background: transparent; color: #6b7a72; font-size: 16px; line-height: 1; padding: 0; cursor: pointer; }
.bubble-x:hover { color: #14201d; }
.bubble-x:focus-visible { outline: 2px solid #5c7a72; outline-offset: 2px; }
.launcher { pointer-events: auto; position: relative; z-index: 1; display: inline-flex; align-items: center; gap: 8px; min-height: 48px; padding: 0 18px 0 14px; border: 0; border-radius: 999px; background: #3b5550; color: #fff; font: 600 15px/1 "Urbanist", ui-sans-serif, system-ui, sans-serif; cursor: pointer; box-shadow: 0 12px 28px -14px rgba(20,32,29,.75); }
.launcher:hover { background: #2a3e3a; }
.launcher:focus-visible { outline: 2px solid #14201d; outline-offset: 3px; }
.launcher svg { display: block; }
.launcher .lab-short { display: none; }
.scrim { pointer-events: auto; position: fixed; inset: 0; z-index: 1; background: rgba(20,32,29,.38); }
.dialog { pointer-events: auto; position: fixed; z-index: 2; right: max(16px, env(safe-area-inset-right)); bottom: calc(max(16px, env(safe-area-inset-bottom)) + 64px); width: min(640px, calc(100vw - 32px)); height: min(800px, calc(100dvh - 96px)); max-width: calc(100vw - 32px); max-height: calc(100dvh - 96px); display: flex; flex-direction: column; overflow: hidden; overscroll-behavior: contain; border-radius: 24px; outline: none; background: #fff; }
.dialog .card { margin: 0; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; border: 0; box-shadow: none; border-radius: 0 0 24px 24px; background: transparent; }
.popbar { pointer-events: auto; display: flex; flex: none; align-items: center; justify-content: flex-end; gap: 8px; padding: 8px 10px 0; position: relative; z-index: 6; }
.dialog .head { flex-wrap: nowrap; }
.dialog h2 { overflow-wrap: anywhere; }
.head-actions { display: flex; flex: none; align-items: center; gap: 8px; position: relative; z-index: 5; }
.expand, .xclose { flex: none; width: 44px; height: 44px; border-radius: 999px; border: 1px solid rgba(20,32,29,.14); background: #fff; color: #38463f; padding: 0; cursor: pointer; display: inline-grid; place-items: center; box-shadow: 0 1px 2px rgba(20,32,29,.08); }
.xclose { font-size: 22px; line-height: 1; }
.expand:hover, .xclose:hover { border-color: #3b5550; color: #3b5550; }
.expand:focus-visible, .xclose:focus-visible { outline: 2px solid #5c7a72; outline-offset: 3px; }
/* Above .popbar (z-index 6). That bar is full width, so a lower handle never receives the drag. */
.rz { position: absolute; z-index: 20; touch-action: none; background: transparent; }
.rz-top { top: 0; left: 24px; right: 112px; height: 12px; cursor: ns-resize; }
.rz-left { top: 24px; left: 0; bottom: 0; width: 12px; cursor: ew-resize; }
.rz-corner { top: 0; left: 0; z-index: 21; width: 28px; height: 28px; cursor: nwse-resize; }
.rz-corner::after { content: ""; position: absolute; top: 7px; left: 7px; width: 12px; height: 12px; border-top: 2px solid rgba(20,32,29,.55); border-left: 2px solid rgba(20,32,29,.55); border-top-left-radius: 5px; pointer-events: none; }
.rz:focus-visible { outline: 2px solid #5c7a72; outline-offset: -2px; }
@media (max-width: 640px) {
  .dock { flex-direction: column; align-items: flex-end; }
  .launcher .lab-long { display: none; }
  .launcher .lab-short { display: inline; }
  .dialog { inset: 0 !important; width: auto !important; height: auto !important; max-width: none !important; max-height: none !important; right: 0 !important; bottom: 0 !important; border-radius: 0; }
  .rz, .expand { display: none !important; }
}
.dnbox { background: #fbf9f4; border: 1px solid #e3dccd; border-radius: 24px; padding: 22px 22px 18px; }
.dialog .dnbox { border: 0; background: transparent; padding-top: 4px; }
.dn-title { font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: 24px; margin: 0 0 14px; line-height: 1.2; color: #14201d; }
.dn-tabs { display: flex; gap: 6px; background: #f6f2e9; border-radius: 999px; padding: 4px; margin: 0 0 14px; }
.dn-tab { flex: 1; border: 0; background: transparent; border-radius: 999px; padding: 9px 12px; font: 600 14px/1.2 "Urbanist", ui-sans-serif, system-ui, sans-serif; color: #6b7a72; cursor: pointer; }
.dn-tab[aria-selected=true] { background: #3b5550; color: #fff; }
.dn-addr { position: relative; display: flex; gap: 6px; align-items: center; margin-bottom: 8px; overflow: visible; }
.dn-acwrap { position: relative; flex: 1 1 0%; min-width: 0; }
.dn-acwrap.open { z-index: 40; }
.dn-addr input { display: block; width: 100%; border: 1px solid #e3dccd; background: #fff; border-radius: 12px; padding: 11px 12px; font: 15px/1.3 "Urbanist", ui-sans-serif, system-ui, sans-serif; color: #14201d; }
.dn-addr input:focus { outline: 2px solid #3b5550; outline-offset: 0; border-color: #3b5550; }
.dn-btn { border: 1px solid #3b5550; background: #fff; color: #3b5550; border-radius: 999px; padding: 9px 14px; font: 600 13px/1 "Urbanist", ui-sans-serif, system-ui, sans-serif; cursor: pointer; white-space: nowrap; }
.dn-btn:hover, .dn-btn[aria-pressed=true] { background: #3b5550; color: #fff; }
.dn-btn:focus-visible, .dn-tab:focus-visible, .dn-chip:focus-visible, .dn-tile:focus-visible, .dn-x:focus-visible { outline: 2px solid #5c7a72; outline-offset: 2px; }
.dn-x { border: 0; background: transparent; color: #6b7a72; font-size: 20px; cursor: pointer; width: 32px; height: 32px; border-radius: 50%; }
.dn-x:hover { background: #f6f2e9; color: #14201d; }
.dn-vs { font-size: 12px; color: #6b7a72; margin: 2px 0 4px 4px; }
.dn-ac { position: absolute; left: 0; right: 0; top: calc(100% + 4px); background: #fff; border: 1px solid #e3dccd; border-radius: 12px; box-shadow: 0 10px 30px rgba(20,32,29,.18); z-index: 2; list-style: none; margin: 0; padding: 4px; max-height: 240px; overflow: auto; touch-action: manipulation; }
.dn-ac li { padding: 11px 10px; border-radius: 8px; cursor: pointer; font-size: 14px; touch-action: manipulation; }
.dn-ac li.act, .dn-ac li:hover { background: #f6f2e9; }
.dn-ac li.empty { color: #6b7a72; cursor: default; }
.dn-pane { margin-top: 4px; }
.dn-q { display: flex; align-items: center; background: #fff; border: 1px solid #e3dccd; border-radius: 999px; padding: 4px 4px 4px 16px; }
.dn-q input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font: 15px/1.3 "Urbanist", ui-sans-serif, system-ui, sans-serif; color: #14201d; padding: 8px 0; }
.dn-q input::placeholder { color: #6b7a72; opacity: 1; }
.dn-q:focus-within { border-color: #3b5550; }
.dn-send { width: 38px; height: 38px; border: 0; border-radius: 50%; background: #3b5550; color: #fff; cursor: pointer; display: grid; place-items: center; }
.dn-send:disabled { opacity: .5; cursor: default; }
.dn-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.dn-chip { border: 1px solid #e3dccd; background: #fff; border-radius: 999px; padding: 7px 13px; font: 13.5px/1.2 "Urbanist", ui-sans-serif, system-ui, sans-serif; color: #14201d; cursor: pointer; }
.dn-chip:hover, .dn-chip.on { background: #3b5550; border-color: #3b5550; color: #fff; }
.dn-chip.dn-set { color: #3b5550; border-style: dashed; }
.dn-chip.dn-set.on, .dn-chip.dn-set:hover { color: #fff; }
.dn-settings { margin-top: 14px; background: #fff; border: 1px solid #e3dccd; border-radius: 18px; padding: 14px 16px; }
.dn-settings h4 { margin: 0 0 10px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: 18px; display: flex; justify-content: space-between; align-items: center; }
.dn-srow { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-top: 1px solid #f6f2e9; flex-wrap: wrap; }
.dn-srow .lab { font-size: 13.5px; color: #38463f; }
.dn-seg { display: inline-flex; background: #f6f2e9; border-radius: 999px; padding: 3px; gap: 2px; flex-wrap: wrap; }
.dn-seg button { border: 0; background: transparent; border-radius: 999px; padding: 6px 11px; font: 600 12.5px/1 "Urbanist", ui-sans-serif, system-ui, sans-serif; color: #6b7a72; cursor: pointer; }
.dn-seg button[aria-pressed=true] { background: #3b5550; color: #fff; }
.dn-saved, .dn-hint, .dn-copy { font-size: 12.5px; color: #6b7a72; margin-top: 8px; }
.dn-copy { margin: 14px 0 0; }
.dn-font { display: inline-flex; align-items: center; gap: 8px; }
.dn-font button { width: 32px; height: 32px; border-radius: 999px; border: 1px solid #3b5550; background: #fff; color: #3b5550; font: 700 16px/1 "Urbanist", ui-sans-serif, system-ui, sans-serif; cursor: pointer; padding: 0; }
.dn-font button:disabled { opacity: .35; cursor: default; }
.dn-font button:focus-visible { outline: 2px solid #5c7a72; outline-offset: 2px; }
.dn-font [data-font-val] { min-width: 3.4em; text-align: center; font-weight: 600; font-size: 13.5px; font-variant-numeric: tabular-nums; color: #14201d; }
.dnbox { --dn-fs: 1; }
.dnbox .dn-title { font-size: calc(24px * var(--dn-fs)); }
.dnbox .dn-tab { font-size: calc(14px * var(--dn-fs)); }
.dnbox .dn-addr input, .dnbox .dn-q input, .dnbox .dn-ac li { font-size: calc(15px * var(--dn-fs)); }
.dnbox .dn-ac li { font-size: calc(14px * var(--dn-fs)); }
.dnbox .dn-btn, .dnbox .tag, .dnbox .status { font-size: calc(13px * var(--dn-fs)); }
.dnbox .dn-chip, .dnbox .dn-srow .lab, .dnbox .dn-tile, .dnbox .dn-talknote, .dnbox .dn-font [data-font-val] { font-size: calc(13.5px * var(--dn-fs)); }
.dnbox .dn-settings h4 { font-size: calc(18px * var(--dn-fs)); }
.dnbox .dn-seg button, .dnbox .dn-saved, .dnbox .dn-hint, .dnbox .dn-copy { font-size: calc(12.5px * var(--dn-fs)); }
.dnbox .dn-tlead, .dnbox .dn-tile .mk, .dnbox .a { font-size: calc(14px * var(--dn-fs)); }
.dnbox .dn-tile .dtag { font-size: calc(10px * var(--dn-fs)); }
.dnbox .dn-starters .lbl, .dnbox .dn-vs, .dnbox .pending, .dnbox table { font-size: calc(12px * var(--dn-fs)); }
.dnbox .fact .l, .dnbox .fact .s, .dnbox .src, .dnbox .foot { font-size: calc(11px * var(--dn-fs)); }
.dnbox .fact .v { font-size: calc(13px * var(--dn-fs)); }
.dn-tlead { font-size: 14px; color: #38463f; margin: 2px 2px 10px; }
.dn-tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
.dn-tile { position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px; border: 1px solid #e3dccd; background: #fff; border-radius: 16px; padding: 14px 6px 10px; cursor: pointer; font: 600 13.5px/1.2 "Urbanist", ui-sans-serif, system-ui, sans-serif; color: #14201d; }
.dn-tile:hover { border-color: #3b5550; }
.dn-tile .mk { width: 38px; height: 38px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font: 700 14px/1 "Urbanist", ui-sans-serif, system-ui, sans-serif; letter-spacing: -.02em; color: #fff; background: #38463f; }
.dn-tile[data-ai=ChatGPT] .mk { background: #5c7a72; } .dn-tile[data-ai=Claude] .mk { background: #a2653b; } .dn-tile[data-ai=Gemini] .mk { background: #4f6a8a; } .dn-tile[data-ai=Grok] .mk { background: #14201d; }
.dn-tile.def { border: 2px solid #3b5550; background: #f3f6f1; padding: 13px 5px 9px; }
.dn-tile .dtag { position: absolute; top: -8px; left: 50%; transform: translateX(-50%); background: #3b5550; color: #fff; font-size: 10px; font-weight: 700; letter-spacing: .05em; padding: 2px 7px; border-radius: 999px; display: none; white-space: nowrap; }
.dn-tile.def .dtag { display: block; }
.dn-starters { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.dn-starters .lbl { width: 100%; font-size: 12px; color: #6b7a72; text-transform: uppercase; letter-spacing: .07em; }
.dn-talknote { margin-top: 12px; font-size: 13.5px; color: #38463f; background: #fff; border: 1px dashed #e3dccd; border-radius: 12px; padding: 10px 12px; }
.answers { margin-top: 14px; border: 1px solid #e3dccd; border-radius: 18px; background: #fff; }
@media (max-width: 600px) { .dn-addr { flex-wrap: wrap; } .dn-acwrap { flex: 1 1 100%; } }
@media (max-width: 480px) { .dn-tiles { grid-template-columns: repeat(2, 1fr); } }
@media (prefers-reduced-motion: reduce) { .pending i, .dialog, .scrim, .launcher { animation: none; transition: none; } }
@media print { .launcher, .scrim, .dialog, .dock { display: none !important; } }
`;

  const ICON_SEND = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const ICON_SPARK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/></svg>';

  const h = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // ---------- remembered topics (first-party cookie on the host page) ----------
  // Stores only a count per topic and the last few question texts. Nothing
  // demographic, and nothing the Ask function redirected for Fair Housing.
  const COOKIE = "dn_ask_topics";
  const COOKIE_MAX = 1000; // bytes, encoded
  // Same chips, in the same order, as the on-page Ask card (commit 0cd91ca).
  // Summary first, then the rest, with Similar neighborhoods last. This order
  // never changes: not by what was asked, the last click, the address, or mode.
  const TOPIC_IDS = ["summary", "demographics", "people", "safety", "history", "schools", "market", "amenities", "walkbike", "risk", "similar"];
  const TOPIC_ORDER = TOPIC_IDS.filter((k) => k !== "summary");
  // Same keyword categories as /api/ask, used only when the server doesn't say.
  const TOPIC_RE = {
    summary: /\bsummar(y|ies|ize|ise)\b|\boverview\b|snapshot|at a glance|big picture/i,
    demographics: /population|how many people|people live|density|crowded/i,
    walkbike: /walk|bike|biking|bicycl|cycl|on foot/i,
    people: /income|earn|educat|degree|college|employ|jobs?\b/i,
    schools: /school|elementary|kindergarten|education|teacher|district/i,
    safety: /crime|safe|safety|danger|violent|theft|burglar|police/i,
    risk: /flood|fire|wildfire|climate|risk|hazard|heat|storm|wind|insurance|natural disaster/i,
    market: /price|market|sell|sold|value|worth|days on market|inventory|bidding|over asking|list price/i,
    amenities: /grocery|groceries|coffee|restaurant|food|eat|park|gym|fitness|pharmacy|hospital|daycare|preschool|shop|errand|nearby|close to|walkab/i,
    history: /history|historic|founded|famous|notable|fun fact|story|past/i,
    similar: /similar|neighbou?rhoods? like|areas? like|places? like|like this (one|neighbou?rhood|area|place)|comparable/i,
  };
  const SENSITIVE = /\b(race|racial|ethnic\w*|white|black|african|asian|hispanic|latin[oax]|jewish|muslim|religio\w*|church|mosque|synagogue|immigra\w*|national origin|nationality|language|gender|male|female|men|women|gay|lgbt\w*|elderly|retirees|families|kids|children|disab\w*|demograph\w*|who lives|diversity|diverse|people)\b/i;

  function readTopics() {
    try {
      const m = document.cookie.match(/(?:^|;\s*)dn_ask_topics=([^;]*)/);
      if (!m) return { t: {}, q: [] };
      const o = JSON.parse(decodeURIComponent(m[1]));
      const t = {};
      // "overview" was the Summary chip's old name; carry its count over.
      if (o && o.t && Number.isFinite(o.t.overview) && !Number.isFinite(o.t.summary)) o.t.summary = o.t.overview;
      for (const k of TOPIC_IDS) if (o && o.t && Number.isFinite(o.t[k]) && o.t[k] > 0) t[k] = Math.min(999, Math.floor(o.t[k]));
      const q = Array.isArray(o && o.q) ? o.q.filter((x) => typeof x === "string").slice(-3) : [];
      return { t, q };
    } catch (e) {
      return { t: {}, q: [] };
    }
  }
  function writeTopics(data) {
    const attrs = "; Max-Age=" + 180 * 24 * 3600 + "; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
    const o = { v: 1, t: data.t, q: data.q.slice(-3) };
    let val = encodeURIComponent(JSON.stringify(o));
    while (val.length > COOKIE_MAX && o.q.length) { o.q.shift(); val = encodeURIComponent(JSON.stringify(o)); }
    if (val.length > COOKIE_MAX) return;
    try { document.cookie = COOKIE + "=" + val + attrs; } catch (e) {}
  }
  function clearTopics() {
    const attrs = "; Max-Age=0; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
    try { document.cookie = COOKIE + "=" + attrs; } catch (e) {}
  }
  function remember(question, topics) {
    if (!topics.length || SENSITIVE.test(question)) return;
    const data = readTopics();
    topics.forEach((k) => { data.t[k] = (data.t[k] || 0) + 1; });
    const qq = question.replace(/\s+/g, " ").trim().slice(0, 80);
    data.q = data.q.filter((x) => x !== qq).concat(qq).slice(-3);
    writeTopics(data);
  }

  // ---------- settings (set on the script tag or the [data-dn-ask] element) ----------
  // Each defaults to on. "false", "0", "no" or "off" (any case) turn one off.
  const OFF_RE = /^(false|0|no|off)$/i;

  // ---------- mount point ----------
  // Pop-up is the default for a plain script tag. Inline when data-mode="inline"
  // or when a [data-dn-ask] container is on the page (existing installs).
  // data-address on the container or the script tag still overrides detection.
  const container = document.querySelector("[data-dn-ask]");
  const mode = resolveMode({
    scriptMode: script && script.getAttribute("data-mode"),
    containerMode: container && container.getAttribute("data-mode"),
    hasContainer: !!container,
  });
  const popup = mode === "popup";
  const attrIfSet = (el, name) => (el && el.hasAttribute(name) ? el.getAttribute(name) : undefined);
  const experiences = resolveShow({
    scriptShow: attrIfSet(script, "data-show"),
    containerShow: attrIfSet(container, "data-show"),
  });
  const SHOW_ASK = experiences.ask;
  const SHOW_TALK = experiences.talk;
  function flag(names) {
    for (const holder of [container, script]) {
      if (!holder) continue;
      for (const n of names) {
        if (holder.hasAttribute(n)) return !OFF_RE.test((holder.getAttribute(n) || "").trim());
      }
    }
    return true;
  }
  const FLAG_CHIPS = flag(["data-chips"]);
  const FLAG_AUTO = flag(["data-auto-detect"]);
  const FLAG_CONTROLS = flag(["data-controls", "data-show-controls"]);

  const showValue = SHOW_ASK && SHOW_TALK ? "ask,talk" : SHOW_ASK ? "ask" : "talk";
  let host;
  if (popup) {
    host = document.createElement("div");
    host.setAttribute("data-dn-ask-popup", "");
    host.setAttribute("data-dn-mode", "popup");
    host.setAttribute("data-dn-show", showValue);
    // Inline !important so an IDX stylesheet can't restyle the host element
    // itself (shadow DOM already isolates everything inside it). `all` is
    // omitted: as a shorthand it would reset the longhands below.
    host.style.cssText = [
      "position: fixed",
      "inset: 0",
      "z-index: 2147483000",
      "pointer-events: none",
      "display: block",
      "width: 100vw",
      "height: 100vh",
      "max-width: none",
      "max-height: none",
      "min-width: 100vw",
      "min-height: 100vh",
      "margin: 0",
      "padding: 0",
      "border: none",
      "background: transparent",
      "overflow: visible",
      "contain: none",
      "transform: none",
    ].join(" !important; ") + " !important;";
    const attachPopup = () => {
      const parent = document.body || document.documentElement;
      if (!host.isConnected) parent.appendChild(host);
      host.setAttribute("popover", "manual");
      try { if (!host.matches(":popover-open")) host.showPopover(); } catch (e) {}
    };
    if (document.body) attachPopup();
    else document.addEventListener("DOMContentLoaded", attachPopup, { once: true });
  } else if (container) {
    host = container;
    host.setAttribute("data-dn-mode", "inline");
    host.setAttribute("data-dn-show", showValue);
  } else {
    host = document.createElement("div");
    host.setAttribute("data-dn-mode", "inline");
    host.setAttribute("data-dn-show", showValue);
    if (script && script.parentNode) script.parentNode.insertBefore(host, script.nextSibling);
    else (document.body || document.documentElement).appendChild(host);
  }
  const manual = ((container && container.getAttribute("data-address")) || (script && script.getAttribute("data-address")) || "").trim();

  // Buyer preferences, kept in this browser only. Add new ones here later.
  const PREFS_KEY = "dn_ask_prefs";
  // Topic chips always show. Drop the old saved "Show topic chips" setting so it can't hide them.
  (function dropOldChipsPref() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (raw == null) return;
      const o = JSON.parse(raw);
      if (!o || typeof o !== "object") { localStorage.removeItem(PREFS_KEY); return; }
      delete o.chips;
      const rest = Object.keys(o).filter((k) => k !== "v");
      if (rest.length) localStorage.setItem(PREFS_KEY, JSON.stringify(o)); else localStorage.removeItem(PREFS_KEY);
    } catch (e) { try { localStorage.removeItem(PREFS_KEY); } catch (e2) {} }
  })();
  // Topic chips always show whenever the site allows them and controls are on.
  const chipsOn = () => SHOW_ASK && FLAG_CHIPS && FLAG_CONTROLS;
  const hasGear = SHOW_ASK && FLAG_CONTROLS && FLAG_CHIPS;

  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const wrap = h("div", "dn");
  root.append(style, wrap);

  const ICON_EXPAND = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6"/></svg>';
  const both = SHOW_ASK && SHOW_TALK;
  const tilesHtml = AI_NAMES.map((n) =>
    '<button type="button" class="dn-tile" role="radio" data-ai="' + n + '" aria-checked="false"><span class="dtag">Default</span><span class="mk">' + AI_MARK[n] + '</span>' + n + '</button>'
  ).join("");
  const startersHtml = STARTERS.map((s) => '<button type="button" class="dn-chip dn-start">' + s.replace(/&/g, "&amp;").replace(/</g, "&lt;") + '</button>').join("");
  const cardHtml =
    '<section class="card dnbox" aria-labelledby="t">' +
    '<h2 class="dn-title" id="t">Explore any Address or Neighborhood</h2>' +
    '<div class="dn-addr" data-addr-row><div class="dn-acwrap"><input type="text" data-addr-input aria-label="Address" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" maxlength="200" placeholder="Enter an address or neighborhood"></div>' +
    '<button type="button" class="dn-btn" data-change>Change</button>' +
    '<button type="button" class="dn-btn" data-compare aria-pressed="false">Compare</button></div>' +
    '<div data-cmp-wrap></div>' +
    (both
      ? '<div class="dn-tabs" role="tablist" data-tabs>' +
        '<button type="button" class="dn-tab" role="tab" data-tab="ask" aria-selected="true">Type a Question or Select</button>' +
        '<button type="button" class="dn-tab" role="tab" data-tab="talk" aria-selected="false">Talk to your AI</button></div>'
      : '') +
    '<div class="dn-pane" data-pane="ask"' + (SHOW_ASK ? '' : ' hidden') + '>' +
    '<form class="dn-q" data-form><label class="sr" for="q" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Your question</label>' +
    '<input id="q" type="text" data-input maxlength="300" autocomplete="off" placeholder="Ask about this home or neighborhood..." />' +
    '<button class="dn-send" type="submit" aria-label="Send question" title="Send" data-send>' + ICON_SEND + '</button></form>' +
    '<div class="dn-chips" data-chips></div>' +
    '<div class="dn-settings" data-settings hidden></div>' +
    '<p class="status" data-status hidden></p>' +
    '<div class="answers" data-answers hidden><div class="view" data-view aria-live="polite" tabindex="0"></div></div></div>' +
    '<div class="dn-pane" data-pane="talk"' + (SHOW_ASK ? ' hidden' : '') + '>' +
    '<div class="dn-tlead">Open this address in your AI</div>' +
    '<div class="dn-tiles" role="radiogroup" aria-label="AI">' + tilesHtml + '</div>' +
    '<div class="dn-starters"><span class="lbl">Or start with a question</span>' + startersHtml + '</div>' +
    '<div class="dn-talknote" data-talk-note hidden></div>' +
    '<p class="dn-hint">Click an AI to open it and make it your default. Your choice is remembered.</p></div>' +
    '<div class="foot">Powered by <a href="https://dreamneighborhood.com" target="_blank" rel="noopener">Dream Neighborhood</a>®</div>' +
    '</section>';
  const popbar = popup
    ? '<div class="popbar"><button type="button" class="expand" data-expand aria-label="Expand" aria-pressed="false" title="Expand">' + ICON_EXPAND + '</button>' +
      '<button type="button" class="xclose" data-close aria-label="Close">&times;</button></div>'
    : "";
  if (popup) {
    wrap.innerHTML =
      '<div class="dock" data-dock>' +
      '<div class="bubble" data-bubble id="dn-ask-tip" role="tooltip" hidden><p data-bubble-text></p>' +
      '<button type="button" class="bubble-x" data-bubble-dismiss aria-label="Dismiss">&times;</button></div>' +
      '<button type="button" class="launcher" data-launcher hidden aria-haspopup="dialog" aria-expanded="false" aria-controls="dn-ask-dialog" aria-label="' + LAUNCHER_LABEL + '">' +
      ICON_SPARK + '<span class="lab-long" data-label-long>' + LAUNCHER_LABEL + '</span><span class="lab-short" data-label-short>' + LAUNCHER_LABEL_SHORT + '</span></button></div>' +
      '<div class="scrim" data-scrim hidden></div>' +
      '<div class="dialog" id="dn-ask-dialog" role="dialog" aria-modal="true" aria-labelledby="t" tabindex="-1" data-dialog hidden>' +
      '<div class="rz rz-top" data-resize="top" role="separator" aria-orientation="horizontal" aria-label="Resize from the top edge" tabindex="0"></div>' +
      '<div class="rz rz-left" data-resize="left" role="separator" aria-orientation="vertical" aria-label="Resize from the left edge" tabindex="0"></div>' +
      '<div class="rz rz-corner" data-resize="corner" role="separator" aria-label="Resize from the top left corner" tabindex="0"></div>' +
      popbar + cardHtml + '</div>';
  } else {
    wrap.innerHTML = cardHtml;
  }

  const $ = (sel) => root.querySelector(sel);
  const addrInput = $("[data-addr-input]"), addrRow = $("[data-addr-row]"), form = $("[data-form]"), input = $("[data-input]"), send = $("[data-send]");
  const chips = $("[data-chips]"), statusEl = $("[data-status]"), settingsEl = $("[data-settings]");
  const answersEl = $("[data-answers]"), view = $("[data-view]");
  const changeBtn = $("[data-change]"), compareBtn = $("[data-compare]"), cmpWrap = $("[data-cmp-wrap]");
  const talkNote = $("[data-talk-note]");
  const launcher = popup ? $("[data-launcher]") : null;
  const scrim = popup ? $("[data-scrim]") : null;
  const dialog = popup ? $("[data-dialog]") : null;
  const closeBtn = popup ? $("[data-close]") : null;
  const dock = popup ? $("[data-dock]") : null;
  const bubble = popup ? $("[data-bubble]") : null;
  const bubbleTextEl = popup ? $("[data-bubble-text]") : null;
  const bubbleDismiss = popup ? $("[data-bubble-dismiss]") : null;
  const expandBtn = popup ? $("[data-expand]") : null;
  const tooltipOpt = resolveTooltip(attrIfSet(script, "data-tooltip") !== undefined ? attrIfSet(script, "data-tooltip") : attrIfSet(container, "data-tooltip"));
  input.placeholder = "Ask about this home or neighborhood...";

  let address = "";
  let address2 = "";
  let busy = false;
  let ready = false;
  let needAddress = false;
  let dialogOpen = false;
  let savedOverflow = null;
  const entries = []; // [{ el, topic, q }], oldest first
  let current = -1;

  function syncGrok() { /* Talk tiles open the AI on click; there is no standing Grok link. */ }
  function showLauncher() {
    if (launcher) launcher.hidden = false;
    syncBubble();
  }
  let bubbleHover = false;
  let bubbleDismissed = false;
  try { bubbleDismissed = sessionStorage.getItem(BUBBLE_DISMISS_KEY) === "1"; } catch (e) {}
  function syncBubble() {
    if (!bubble) return;
    const text = bubbleText({
      address,
      talkOnly: SHOW_TALK && !SHOW_ASK,
      template: tooltipOpt.template,
      enabled: tooltipOpt.enabled,
    });
    const show = !!text && !dialogOpen && (!bubbleDismissed || bubbleHover);
    bubbleTextEl.textContent = text;
    bubble.hidden = !show;
    if (show) launcher.setAttribute("aria-describedby", "dn-ask-tip");
    else launcher.removeAttribute("aria-describedby");
  }
  if (popup && tooltipOpt.enabled) {
    dock.addEventListener("mouseenter", () => { bubbleHover = true; syncBubble(); });
    dock.addEventListener("mouseleave", () => { bubbleHover = false; syncBubble(); });
    launcher.addEventListener("focus", () => { bubbleHover = true; syncBubble(); });
    launcher.addEventListener("blur", () => { bubbleHover = false; syncBubble(); });
    bubbleDismiss.addEventListener("click", (e) => {
      e.stopPropagation();
      bubbleDismissed = true;
      bubbleHover = false;
      try { sessionStorage.setItem(BUBBLE_DISMISS_KEY, "1"); } catch (err) {}
      syncBubble();
    });
  }
  let panelState = { userWidth: PANEL_DEFAULT_W, userHeight: PANEL_DEFAULT_H, expanded: false };
  try {
    const saved = parseStored(localStorage.getItem(PANEL_SIZE_KEY));
    if (saved) panelState = saved;
  } catch (e) {}
  function writePanelSize() {
    try { localStorage.setItem(PANEL_SIZE_KEY, serializeSize(panelState)); } catch (e) {}
  }
  function applyPanelSize() {
    if (!dialog) return;
    const phone = isPhone(window.innerWidth);
    dialog.classList.toggle("is-phone", phone);
    root.querySelectorAll("[data-resize]").forEach((el) => { el.tabIndex = phone ? -1 : 0; });
    if (phone) {
      dialog.style.width = "";
      dialog.style.height = "";
      if (expandBtn) expandBtn.hidden = true;
      return;
    }
    if (expandBtn) expandBtn.hidden = false;
    const box = panelState.expanded
      ? expandedSize(window.innerWidth, window.innerHeight)
      : clampSize(panelState.userWidth, panelState.userHeight, window.innerWidth, window.innerHeight);
    dialog.style.width = box.width + "px";
    dialog.style.height = box.height + "px";
    if (expandBtn) {
      const on = !!panelState.expanded;
      expandBtn.setAttribute("aria-pressed", on ? "true" : "false");
      expandBtn.setAttribute("aria-label", on ? "Restore size" : "Expand");
      expandBtn.title = on ? "Restore size" : "Expand";
    }
  }
  function nudgeSize(dw, dh) {
    const box = clampSize(panelState.userWidth + dw, panelState.userHeight + dh, window.innerWidth, window.innerHeight);
    panelState.expanded = false;
    panelState.userWidth = box.width;
    panelState.userHeight = box.height;
    applyPanelSize();
    writePanelSize();
  }
  if (popup) {
    applyPanelSize();
    window.addEventListener("resize", applyPanelSize);
    window.addEventListener("load", applyPanelSize);
    requestAnimationFrame(() => requestAnimationFrame(applyPanelSize));
    expandBtn.addEventListener("click", () => {
      panelState.expanded = !panelState.expanded;
      applyPanelSize();
      writePanelSize();
    });
    root.querySelectorAll("[data-resize]").forEach((handle) => {
      handle.addEventListener("pointerdown", (e) => {
        if (isPhone(window.innerWidth) || e.button > 0) return;
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const mode = handle.getAttribute("data-resize");
        const startX = e.clientX, startY = e.clientY;
        const startW = dialog.offsetWidth, startH = dialog.offsetHeight;
        function move(ev) {
          let w = startW, h = startH;
          if (mode === "left" || mode === "corner") w = startW + (startX - ev.clientX);
          if (mode === "top" || mode === "corner") h = startH + (startY - ev.clientY);
          const box = clampSize(w, h, window.innerWidth, window.innerHeight);
          panelState.expanded = false;
          panelState.userWidth = box.width;
          panelState.userHeight = box.height;
          applyPanelSize();
        }
        function up(ev) {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", up);
          handle.removeEventListener("pointercancel", up);
          writePanelSize();
          try { handle.releasePointerCapture(ev.pointerId); } catch (err) {}
        }
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up);
        handle.addEventListener("pointercancel", up);
      });
      handle.addEventListener("keydown", (e) => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === "ArrowLeft") { e.preventDefault(); nudgeSize(step, 0); }
        else if (e.key === "ArrowRight") { e.preventDefault(); nudgeSize(-step, 0); }
        else if (e.key === "ArrowUp") { e.preventDefault(); nudgeSize(0, step); }
        else if (e.key === "ArrowDown") { e.preventDefault(); nudgeSize(0, -step); }
      });
    });
  }
  function applyExperience() {
    const askPane = $("[data-pane='ask']");
    const talkPane = $("[data-pane='talk']");
    if (SHOW_ASK && SHOW_TALK) {
      const selected = root.querySelector(".dn-tab[aria-selected='true']");
      showTab(selected ? selected.getAttribute("data-tab") : getTab());
    } else {
      if (askPane) askPane.hidden = !SHOW_ASK;
      if (talkPane) talkPane.hidden = !SHOW_TALK;
    }
    if (!SHOW_ASK && chips) chips.hidden = true;
  }
  function lockPage(on) {
    const doc = document.documentElement;
    if (!doc) return;
    if (on) {
      if (savedOverflow !== null) return;
      savedOverflow = doc.style.overflow;
      doc.style.overflow = "hidden";
    } else if (savedOverflow !== null) {
      doc.style.overflow = savedOverflow;
      savedOverflow = null;
    }
  }
  function focusables(scope) {
    const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(scope.querySelectorAll(sel)).filter((el) => !el.closest("[hidden]") && el.getClientRects().length > 0);
  }
  function openPopup() {
    if (!popup || dialogOpen) return;
    dialogOpen = true;
    scrim.hidden = false;
    dialog.hidden = false;
    launcher.setAttribute("aria-expanded", "true");
    lockPage(true);
    syncBubble();
    dialog.focus();
  }
  function closePopup() {
    if (!popup || !dialogOpen) return;
    dialogOpen = false;
    scrim.hidden = true;
    dialog.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
    lockPage(false);
    syncBubble();
    if (!launcher.hidden) launcher.focus();
  }
  if (popup) {
    launcher.addEventListener("click", () => { if (dialogOpen) closePopup(); else openPopup(); });
    closeBtn.addEventListener("click", closePopup);
    scrim.addEventListener("click", closePopup);
    root.addEventListener("keydown", (e) => {
      if (!dialogOpen) return;
      if (e.key === "Escape") {
        if (settingsOpen) {
          setPop(false);
          const g = chips.querySelector('[data-chip="settings"]');
          if (g) g.focus();
        } else closePopup();
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables(dialog);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      const active = root.activeElement;
      if (e.shiftKey && (active === first || !active || !dialog.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  function setStatus(msg, err) {
    statusEl.hidden = !msg;
    statusEl.textContent = msg || "";
    statusEl.className = "status" + (err ? " err" : "");
  }
  const looksLikeAddress = (v) => v.length >= 6 && /\d/.test(v);
  const ADDR_HELP = "Please enter a street address, for example 123 Main St, City, ST 12345.";

  // ---------- question chips: same words on every listing, no address ----------
  // [label, question]. Each chip asks /api/ask for its briefing by name, so a
  // buyer gets the same standard set of facts for every home they look at.
  const CHIP = {
    summary: ["Summary", "Give me a summary of this neighborhood."],
    demographics: ["Demographics", "How many people live here?"],
    people: ["Education & employment", "What are education and jobs like here?"],
    safety: ["Crime", "What's crime like here?"],
    history: ["City information", "Tell me about this city."],
    schools: ["Schools", "What are the schools like?"],
    market: ["Housing & market", "What's the housing market like?"],
    amenities: ["What's nearby", "What's nearby?"],
    walkbike: ["Walk & bike", "How easy is it to walk or bike to everyday places?"],
    risk: ["Flood & fire risk", "What's the flood and fire risk?"],
    similar: ["Similar neighborhoods", "Which neighborhoods are similar to this one?"],
  };
  function chipOrder() {
    return { order: TOPIC_ORDER };
  }

  let settingsOpen = false;
  let skipSelect = false;
  function readPrefs() {
    try {
      const o = JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
      return o && typeof o === "object" ? o : {};
    } catch (e) { return {}; }
  }
  function writePref(key, value) {
    try {
      const o = readPrefs();
      o.v = 1;
      o[key] = value;
      localStorage.setItem(PREFS_KEY, JSON.stringify(o));
    } catch (e) {}
  }
  const FONT_STEPS = [85, 95, 100, 110, 120, 130];
  function getAI() { const v = readPrefs().ai; return AI_NAMES.indexOf(v) >= 0 ? v : "Grok"; }
  function getTab() { return readPrefs().tab === "talk" ? "talk" : "ask"; }
  function getUnits() { return readPrefs().units === "km" ? "km" : "mi"; }
  function getFont() {
    const n = Number(readPrefs().font);
    return FONT_STEPS.indexOf(n) >= 0 ? n : 100;
  }
  function applyFont() {
    const box = root.querySelector(".dnbox");
    if (box) box.style.setProperty("--dn-fs", String(getFont() / 100));
  }
  function stepFont(dir) {
    const i = FONT_STEPS.indexOf(getFont());
    const next = FONT_STEPS[Math.max(0, Math.min(FONT_STEPS.length - 1, i + dir))];
    writePref("font", next);
    applyFont();
    paintSettings();
  }
  function displayText(s) {
    const raw = s == null ? "" : String(s);
    if (getUnits() !== "km") return raw;
    return raw
      .replace(/(\d+(?:\.\d+)?)\s*mi\b/g, (_, n) => (Number(n) * 1.60934).toFixed(1) + " km")
      .replace(/(\d+(?:\.\d+)?)-mile\b/g, (_, n) => (Number(n) * 1.60934).toFixed(1) + "-km")
      .replace(/\bmiles\b/g, "kilometers");
  }
  function reapplyUnits(scope) {
    (scope || root).querySelectorAll("[data-raw]").forEach((n) => { n.textContent = displayText(n.dataset.raw); });
  }
  function closePopQuiet() { settingsOpen = false; if (settingsEl) settingsEl.hidden = true; }
  function renderChips() {
    if (!chips) return;
    const ae = root.activeElement || document.activeElement;
    const focusedKey = ae && chips.contains(ae) ? ae.getAttribute("data-chip") : null;
    chips.textContent = "";
    if (!SHOW_ASK || !FLAG_CONTROLS) { chips.hidden = true; closePopQuiet(); return; }
    const showTopics = chipsOn();
    const { order } = chipOrder();
    const shown = showTopics ? order : [];
    const active = settingsOpen ? "settings" : (entries[current] && entries[current].topic) || "";
    const ids = ["summary"].concat(shown);
    chips.setAttribute("data-order", ids.concat(hasGear ? ["settings"] : []).join(","));
    const add = (id, label, q) => {
      const c = h("button", "dn-chip" + (active === id ? " on" : ""), label);
      c.type = "button";
      c.setAttribute("data-chip", id);
      if (id !== "summary") c.setAttribute("data-topic", id);
      c.setAttribute("aria-label", label);
      c.disabled = busy;
      c.addEventListener("click", () => {
        if (!address) { setStatus("Enter an address first.", true); addrInput.focus(); return; }
        closePopQuiet();
        ask(q, id);
      });
      chips.appendChild(c);
    };
    add("summary", CHIP.summary[0], CHIP.summary[1]);
    for (const id of shown) add(id, CHIP[id][0], CHIP[id][1]);
    if (hasGear) {
      const c = h("button", "dn-chip dn-set" + (settingsOpen ? " on" : ""), "⚙ Settings");
      c.type = "button";
      c.setAttribute("data-chip", "settings");
      c.setAttribute("data-gear", "");
      c.setAttribute("aria-label", "Settings");
      c.setAttribute("aria-expanded", String(settingsOpen));
      c.addEventListener("click", () => setPop(!settingsOpen));
      chips.appendChild(c);
    }
    chips.hidden = false;
    if (focusedKey) { const f = chips.querySelector('[data-chip="' + focusedKey + '"]'); if (f) f.focus(); }
  }
  function seg(key, opts, cur) {
    return '<span class="dn-seg">' + opts.map((o) => '<button type="button" data-key="' + key + '" data-pref="' + o[0] + '" aria-pressed="' + (o[0] === cur ? "true" : "false") + '">' + o[1] + "</button>").join("") + "</span>";
  }
  function paintSettings() {
    const font = getFont();
    settingsEl.innerHTML =
      '<h4>Settings <button type="button" class="dn-x" data-settings-close aria-label="Close settings">✕</button></h4>' +
      '<div class="dn-srow"><span class="lab">Default tab</span>' + seg("tab", [["ask", "Type a Question"], ["talk", "Talk to your AI"]], getTab()) + "</div>" +
      '<div class="dn-srow"><span class="lab">Default AI</span>' + seg("ai", AI_NAMES.map((a) => [a, a]), getAI()) + "</div>" +
      '<div class="dn-srow"><span class="lab">Units</span>' + seg("units", [["mi", "Miles"], ["km", "Kilometers"]], getUnits()) + "</div>" +
      '<div class="dn-srow"><span class="lab">Font size</span><span class="dn-font">' +
      '<button type="button" data-font="-1" aria-label="Smaller text"' + (font === FONT_STEPS[0] ? " disabled" : "") + '>-</button>' +
      '<span data-font-val>' + font + '%</span>' +
      '<button type="button" data-font="1" aria-label="Larger text"' + (font === FONT_STEPS[FONT_STEPS.length - 1] ? " disabled" : "") + '>+</button>' +
      "</span></div>" +
      '<div class="dn-saved">Saved automatically on this device.</div>' +
      '<p class="dn-copy">Copyright MotorMouth Corp. 2026</p>';
    settingsEl.querySelector("[data-settings-close]").addEventListener("click", () => setPop(false));
    settingsEl.querySelectorAll("[data-font]").forEach((b) => {
      b.addEventListener("click", () => stepFont(Number(b.getAttribute("data-font"))));
    });
    settingsEl.querySelectorAll(".dn-seg button").forEach((b) => {
      b.addEventListener("click", () => {
        writePref(b.getAttribute("data-key"), b.getAttribute("data-pref"));
        syncTiles();
        if (b.getAttribute("data-key") === "units") reapplyUnits(view);
        if (b.getAttribute("data-key") === "tab") showTab(getTab());
        paintSettings();
      });
    });
  }
  function setPop(open) {
    if (!hasGear || !settingsEl) return;
    settingsOpen = open;
    settingsEl.hidden = !open;
    if (open) paintSettings();
    if (answersEl) answersEl.hidden = open || !entries.length;
    renderChips();
  }
  function showTab(name) {
    if (!(SHOW_ASK && SHOW_TALK)) return;
    root.querySelectorAll(".dn-tab").forEach((t) => t.setAttribute("aria-selected", t.getAttribute("data-tab") === name ? "true" : "false"));
    const askPane = $("[data-pane='ask']");
    const talkPane = $("[data-pane='talk']");
    if (askPane) askPane.hidden = name !== "ask";
    if (talkPane) talkPane.hidden = name !== "talk";
  }
  function syncTiles() {
    const cur = getAI();
    root.querySelectorAll(".dn-tile").forEach((t) => {
      const on = t.getAttribute("data-ai") === cur;
      t.classList.toggle("def", on);
      t.setAttribute("aria-checked", on ? "true" : "false");
    });
  }
  function setTalkNote(msg) {
    if (!talkNote) return;
    talkNote.hidden = !msg;
    talkNote.textContent = msg || "";
  }
  async function copyPrompt(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("aria-hidden", "true");
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return !!ok;
      } catch (e2) { return false; }
    }
  }
  async function openAI(name, extra, makeDefault) {
    if (!String(address || "").trim()) {
      setTalkNote("Enter an address first.");
      if (addrInput) addrInput.focus();
      return;
    }
    if (makeDefault) { writePref("ai", name); syncTiles(); }
    const prompt = buildGrokPrompt(address, extra);
    if (name === "Grok") {
      setTalkNote("");
      window.open(grokHref(address, extra), "_blank", "noopener,noreferrer");
      return;
    }
    if (AI_PREFILL[name]) {
      setTalkNote("");
      window.open(AI_PREFILL[name](prompt), "_blank", "noopener,noreferrer");
      return;
    }
    const copied = await copyPrompt(prompt);
    setTalkNote(copied ? "Prompt copied, paste it in" : "Couldn’t copy the prompt. Copy it and paste it in.");
    window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
  }
  const EMPTY_SUGGEST = "No matching addresses yet — keep typing";
  function attachAutocomplete(field, anchor, onValue) {
    let list = null, items = [], act = -1, timer = 0, seq = 0, ctrl = null, hold = false, poll = 0, seen = field.value;
    function close() {
      if (list) { list.remove(); list = null; }
      anchor.classList.remove("open");
      act = -1;
      items = [];
    }
    function reveal() {
      if (!list) return;
      const vv = window.visualViewport;
      const top = vv ? vv.offsetTop : 0;
      const bottom = top + (vv ? vv.height : window.innerHeight);
      const lr = list.getBoundingClientRect();
      if (lr.top < top + 4 || bottom - lr.top < 72) field.scrollIntoView({ block: "start", inline: "nearest" });
      const room = bottom - list.getBoundingClientRect().top - 8;
      if (room > 72) list.style.maxHeight = Math.min(240, room) + "px";
    }
    function showList() {
      if (!list) {
        list = h("ul", "dn-ac");
        list.setAttribute("role", "listbox");
        // The row's buttons sit under this list on a phone. Swallow the click
        // so it can't fall through onto Change after a suggestion is chosen.
        list.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); });
        anchor.appendChild(list);
      }
      anchor.classList.add("open");
      list.textContent = "";
      if (!items.length) { list.appendChild(h("li", "empty", EMPTY_SUGGEST)); requestAnimationFrame(reveal); return; }
      items.forEach((item, i) => {
        const li = h("li", i === act ? "act" : "", item.label);
        li.setAttribute("role", "option");
        li.addEventListener("pointerdown", (ev) => {
          if (ev.button > 0) return;
          hold = true;
          ev.preventDefault();
          choose(item);
        });
        list.appendChild(li);
      });
      requestAnimationFrame(reveal);
    }
    function choose(item) {
      const value = item.query;
      seen = value;
      field.value = value;
      seq++;
      if (ctrl) ctrl.abort();
      clearTimeout(timer);
      if (onValue) onValue(value, true);
      // Leave the list covering the buttons until the tap's click has landed.
      setTimeout(() => { hold = false; close(); }, 400);
    }
    async function load(q) {
      if (ctrl) ctrl.abort();
      const ac = new AbortController();
      ctrl = ac;
      const my = ++seq;
      try {
        const r = await fetch(SUGGEST, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ q, limit: 6 }),
          signal: ac.signal,
        });
        const j = await r.json().catch(() => ({}));
        if (my !== seq || ac.signal.aborted || field.value.trim() !== q) return;
        const rows = Array.isArray(j.results) ? j.results : [];
        items = rows.map((item) => ({
          label: String(item && item.label || "").trim(),
          query: String(item && (item.query || item.label) || "").trim(),
        })).filter((item) => item.label && item.query).slice(0, 6);
        act = -1;
        showList();
      } catch (e) {
        if (ac.signal.aborted || my !== seq || field.value.trim() !== q) return;
        items = [];
        act = -1;
        showList();
      }
    }
    function schedule() {
      const q = field.value.trim();
      seen = field.value;
      act = -1;
      if (ctrl) ctrl.abort();
      clearTimeout(timer);
      if (q.length < 2) { close(); return; }
      close();
      timer = setTimeout(() => load(q), 180);
    }
    function typed(committed) {
      seen = field.value;
      schedule();
      if (onValue) onValue(field.value.trim(), !!committed);
    }
    // Gboard updates the value through composition and, inside a shadow root,
    // sometimes without an input event. Poll while focused so that still opens the list.
    function watch() { if (field.value !== seen) typed(false); }
    field.addEventListener("input", () => typed(false));
    field.addEventListener("compositionupdate", watch);
    field.addEventListener("compositionend", () => typed(false));
    field.addEventListener("focus", () => { seen = field.value; clearInterval(poll); poll = setInterval(watch, 200); });
    field.addEventListener("blur", () => {
      clearInterval(poll);
      poll = 0;
      setTimeout(() => {
        if (hold) return;
        if (root.activeElement !== field) close();
      }, 300);
    });
    if (window.visualViewport) window.visualViewport.addEventListener("resize", () => { if (list) reveal(); });
    field.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && list) {
        e.stopPropagation();
        seq++;
        if (ctrl) ctrl.abort();
        clearTimeout(timer);
        close();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (list && act >= 0 && items[act]) choose(items[act]);
        else { close(); if (onValue) onValue(field.value.trim(), true); }
        return;
      }
      if (!list || !items.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); act = act < 0 ? 0 : (act + 1) % items.length; showList(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); act = act < 0 ? items.length - 1 : (act - 1 + items.length) % items.length; showList(); }
    });
  }
  function refreshOpenAnswer() {
    if (busy || !ready || current < 0 || !entries[current] || !entries[current].q) return;
    const cur = entries[current];
    ask(cur.q, cur.topic, true);
  }
  function selectOnClick(field) {
    let just = false;
    field.addEventListener("focus", () => { if (skipSelect) { skipSelect = false; return; } just = true; field.select(); });
    field.addEventListener("mouseup", (e) => { if (just) { e.preventDefault(); field.select(); just = false; } });
  }
  function setAddress(a) {
    address = String(a || "").trim();
    ready = !!address;
    needAddress = !address;
    if (addrInput && root.activeElement !== addrInput) addrInput.value = address;
    if (input) input.disabled = false;
    setStatus("");
    syncGrok();
    showLauncher();
    renderChips();
    applyExperience();
    syncTiles();
  }
  function wantAddress() {
    address = "";
    ready = false;
    needAddress = true;
    if (addrInput && root.activeElement !== addrInput) addrInput.value = "";
    if (input) input.disabled = false;
    showLauncher();
    renderChips();
    applyExperience();
  }
  function closeCompare() {
    address2 = "";
    if (cmpWrap) cmpWrap.innerHTML = "";
    if (compareBtn) compareBtn.setAttribute("aria-pressed", "false");
  }
  function openCompare() {
    cmpWrap.innerHTML = '<div class="dn-vs">Compare with</div><div class="dn-addr" data-addr="2"><div class="dn-acwrap"><input type="text" data-cmp-input aria-label="Compare address" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" maxlength="200" placeholder="Enter a second address or neighborhood"></div><button type="button" class="dn-x" data-cmp-remove aria-label="Remove comparison" title="Remove">✕</button></div>';
    const row = cmpWrap.querySelector(".dn-acwrap");
    const field = cmpWrap.querySelector("[data-cmp-input]");
    compareBtn.setAttribute("aria-pressed", "true");
    attachAutocomplete(field, row, (v, committed) => {
      address2 = v;
      if (committed && address) refreshOpenAnswer();
    });
    selectOnClick(field);
    cmpWrap.querySelector("[data-cmp-remove]").addEventListener("click", () => { closeCompare(); compareBtn.focus(); });
    skipSelect = true;
    field.focus();
    field.setSelectionRange(0, 0);
  }
  attachAutocomplete(addrInput, addrRow.querySelector(".dn-acwrap"), (v, committed) => {
    address = v;
    ready = !!v;
    needAddress = !v;
    syncGrok();
    syncBubble();
    if (committed) {
      if (talkNote && talkNote.textContent === "Enter an address first.") setTalkNote("");
      refreshOpenAnswer();
    }
  });
  selectOnClick(addrInput);
  changeBtn.addEventListener("click", () => {
    skipSelect = true;
    addrInput.value = "";
    address = "";
    ready = false;
    needAddress = true;
    addrInput.dispatchEvent(new Event("input", { bubbles: true }));
    addrInput.focus();
    addrInput.setSelectionRange(0, 0);
    syncGrok();
    syncBubble();
  });
  compareBtn.addEventListener("click", () => {
    if (compareBtn.getAttribute("aria-pressed") === "true") closeCompare();
    else openCompare();
  });
  root.querySelectorAll(".dn-tab").forEach((t) => t.addEventListener("click", () => showTab(t.getAttribute("data-tab"))));
  root.querySelectorAll(".dn-tile").forEach((t) => t.addEventListener("click", () => { openAI(t.getAttribute("data-ai"), "", true); }));
  root.querySelectorAll(".dn-start").forEach((c) => c.addEventListener("click", () => { openAI(getAI(), (c.textContent || "").trim(), false); }));
  syncTiles();
  if (SHOW_ASK && SHOW_TALK) showTab(getTab());
  if (manual) setAddress(manual);
  else if (!FLAG_AUTO) wantAddress();
  else {
    detectPageAddress().then((r) => {
      window.__dnAskDetected = { address: r.address, source: r.source, found: r.found, waitedMs: r.waitedMs };
      if (r.found && r.address && !r.guessed) setAddress(r.address);
      else wantAddress();
    }).catch(() => wantAddress());
  }
  renderChips();
  applyExperience();

  // ---------- rendering (same answer card as the live tab, minus tool labels) ----------
  const ERR_TITLE = {
    not_configured: "Not connected yet",
    invalid_key: "Check the data key",
    limit_reached: "Monthly limit reached",
    plan_not_configured: "Plan not ready",
    outside_coverage: "No data for that place",
    address_rejected: "Check the address",
    bad_address: "Check the address",
    origin_not_allowed: "This site isn't allowed",
    rate_limited: "One moment",
  };
  function errorCard(j) {
    const code = j && j.error;
    return {
      title: ERR_TITLE[code] || "Hmm",
      text: (j && j.message) || "Live neighborhood data is unavailable right now. Please try again in a moment.",
      facts: [],
    };
  }

  function renderAnswer(col, a) {
    const card = h("div", "a");
    const shown = (raw) => {
      const n = h("span");
      const value = raw == null ? "" : String(raw);
      n.dataset.raw = value;
      n.textContent = displayText(value);
      return n;
    };
    card.appendChild(h("p", "t", a.title));
    const body = h("p", "x");
    body.appendChild(shown(a.text));
    card.appendChild(body);
    if (a.facts && a.facts.length) {
      const grid = h("div", "facts");
      for (const f of a.facts) {
        const fc = h("div", "fact");
        fc.appendChild(h("div", "l", f.label));
        const fv = h("div", "v"); fv.appendChild(shown(f.value)); fc.appendChild(fv);
        if (f.sub) { const fs = h("div", "s"); fs.appendChild(shown(f.sub)); fc.appendChild(fs); }
        grid.appendChild(fc);
      }
      card.appendChild(grid);
    }
    if (a.table && a.table.cols && a.table.cols.length) {
      const sc = h("div", "scroll");
      const t = h("table");
      const thead = h("thead"), hr = h("tr");
      hr.appendChild(h("th"));
      a.table.cols.forEach((c) => hr.appendChild(h("th", "", c.head)));
      thead.appendChild(hr);
      t.appendChild(thead);
      const tb = h("tbody");
      a.table.rows.forEach((r, i) => {
        const tr = h("tr");
        tr.appendChild(h("th", "", r));
        a.table.cols.forEach((c) => { const td = h("td"); td.appendChild(shown(c.cells[i] == null ? "" : c.cells[i])); tr.appendChild(td); });
        tb.appendChild(tr);
      });
      t.appendChild(tb);
      sc.appendChild(t);
      card.appendChild(sc);
    }
    if (a.source) { const src = h("p", "src"); src.appendChild(shown("Source: " + a.source)); card.appendChild(src); }
    col.appendChild(card);
  }

  // The latest answer only. No history bar and no question bubble.
  function syncClear() { /* chips show their own Clear state; see renderChips */ }
  function show(i) {
    if (!entries.length) return;
    current = Math.max(0, Math.min(entries.length - 1, i));
    view.textContent = "";
    view.appendChild(entries[current].el);
    view.scrollTop = 0;
    closePopQuiet();
    answersEl.hidden = false;
    renderChips();
    syncClear();
  }
  function clearAll() {
    entries.length = 0;
    current = -1;
    view.textContent = "";
    answersEl.hidden = true;
    input.value = "";
    setStatus("");
    renderChips();
  }

  function setBusy(b) {
    busy = b;
    send.disabled = b;
    renderChips();
  }

  async function ask(q, topic, rerun) {
    q = (q || "").trim();
    if (!q || busy || !ready) return;
    // "Compare neighborhoods" with one address: open the second address box right there.
    if (topic === "compare" && !address2 && !rerun) { openCompare(true); return; }
    const addrs = address2 ? [address, address2] : [address];
    const two = addrs.length === 2;
    // The Compare chip lines up both homes' summaries.
    const reqTopic = topic === "compare" ? "summary" : topic;
    const reqQ = reqTopic !== topic ? CHIP.summary[1] : q;
    setBusy(true);
    input.value = "";
    setStatus("");
    const el = h("div");
    el.style.cssText = "display:flex;flex-direction:column;gap:8px";
    const cols = [];
    const mkPending = () => {
      const col = h("div");
      col.style.cssText = "display:flex;flex-direction:column;gap:8px";
      const pending = h("div", "a");
      const pe = h("span", "pending");
      pe.innerHTML = "<span>Looking that up</span><i>●</i><i>●</i><i>●</i>";
      pending.appendChild(pe);
      col.appendChild(pending);
      return { col, pending };
    };
    if (two) {
      const grid = h("div", "cols");
      grid.setAttribute("data-compare", "");
      for (const a of addrs) {
        const cw = h("div", "colw");
        cw.appendChild(h("p", "tag", a));
        const p = mkPending();
        cw.appendChild(p.col);
        grid.appendChild(cw);
        cols.push({ a, col: p.col, pending: p.pending });
      }
      el.appendChild(grid);
    } else {
      const p = mkPending();
      el.appendChild(p.col);
      cols.push({ a: addrs[0], col: p.col, pending: p.pending });
    }
    entries.length = 0;
    entries.push({ el, topic: topic || null, q });
    show(0);
    try {
      const results = await Promise.all(cols.map(async (c) => {
        try {
          const r = await fetch(ENDPOINT, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(reqTopic ? { question: reqQ, address: c.a, topic: reqTopic } : { question: reqQ, address: c.a }),
          });
          const j = await r.json().catch(() => ({}));
          return { r, j };
        } catch (e) { return null; }
      }));
      let remembered = false;
      results.forEach((res, i) => {
        const { col, pending } = cols[i];
        pending.remove();
        if (!res) {
          renderAnswer(col, { title: "Hmm", text: "Couldn't reach the neighborhood data service. Check your connection and try again.", facts: [] });
        } else if (!res.r.ok || !res.j.answers) {
          renderAnswer(col, errorCard(res.j));
        } else {
          res.j.answers.forEach((a) => renderAnswer(col, a));
          // Only sites that show chips keep the remembered-topics cookie.
          if (!res.j.compliant && !remembered && FLAG_CHIPS && FLAG_CONTROLS) {
            remembered = true;
            const topics = topic ? [topic].filter((t) => TOPIC_IDS.includes(t)) : Array.isArray(res.j.topics)
              ? res.j.topics.filter((t) => TOPIC_IDS.includes(t))
              : TOPIC_IDS.filter((t) => TOPIC_RE[t].test(q));
            remember(q, topics);
          }
        }
      });
    } finally {
      setBusy(false);
      renderChips();
      if (entries[current] && entries[current].el === el) view.scrollTop = 0;
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!SHOW_ASK) return;
    if (!address) { setStatus("Enter an address first.", true); addrInput.focus(); return; }
    ask(input.value);
  });
  applyFont();
  applyExperience();
})();
