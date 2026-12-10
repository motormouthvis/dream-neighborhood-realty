// Ask Dream Neighborhood — embeddable prototype.
//
//   <script src="https://dreamneighborhoodrealty.com/embed/ask.js" async></script>
//
// Finds the listing address on the host page with Dream Neighborhood's own
// address detector (vendored verbatim, v7), then renders an "ask about this
// home" box inside a Shadow DOM so host-page CSS can't leak in or out.
// Questions go to /api/ask on the script's own origin; the API key never
// leaves the server.
import { detectPageAddress } from "../vendor/address-detector/detect-address.js";

(function () {
  "use strict";
  if (window.__dnAskEmbedLoaded) return;
  window.__dnAskEmbedLoaded = true;

  const script =
    document.currentScript ||
    Array.from(document.scripts).find((s) => /\/embed\/ask\.js(\?|$)/.test(s.src || ""));
  const apiBase = (script && script.src ? new URL(script.src).origin : "https://dreamneighborhoodrealty.com");
  const ENDPOINT = apiBase + "/api/ask";

  // ---------- styles (scoped to the shadow root) ----------
  const CSS = `
:host { all: initial; display: block; contain: content; }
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
.speak { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 500; color: #6b7a72; cursor: pointer; user-select: none; }
.speak input { width: 16px; height: 16px; accent-color: #3b5550; margin: 0; }
.body { padding: 16px 20px 18px; }
.row { display: flex; align-items: flex-start; gap: 12px; }
form { flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px; background: #f1ece1; border: 1px solid rgba(20,32,29,.12); border-radius: 999px; padding: 6px 6px 6px 18px; transition: border-color .15s; }
form:focus-within { border-color: #3b5550; }
input[type=text] { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font-size: 16px; color: #14201d; padding: 9px 0; }
input[type=text]::placeholder { color: #6b7a72; opacity: 1; }
.send { flex: none; width: 40px; height: 40px; border-radius: 999px; border: 0; background: #3b5550; color: #fff; display: grid; place-items: center; cursor: pointer; transition: background .15s; }
.send:hover { background: #2a3e3a; }
.send:disabled { opacity: .5; cursor: default; }
.talk { flex: none; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.mic { position: relative; width: 56px; height: 56px; border-radius: 999px; border: 0; background: #14201d; color: #fff; display: grid; place-items: center; cursor: pointer; box-shadow: 0 10px 30px -18px rgba(20,32,29,.6); transition: transform .15s, background .15s; padding: 0; }
.mic:hover { transform: scale(1.05); }
.mic:focus-visible, .send:focus-visible, .chip:focus-visible { outline: 2px solid #5c7a72; outline-offset: 3px; }
.mic svg { position: relative; }
.mic.listening { background: #c0574b; transform: scale(1.04); }
.mic.listening::after { content: ""; position: absolute; inset: 0; border-radius: 999px; animation: ring 1.4s ease-out infinite; }
.mic:disabled { opacity: .4; cursor: not-allowed; transform: none; }
@keyframes ring { 0% { box-shadow: 0 0 0 0 rgba(208,103,92,.55); } 100% { box-shadow: 0 0 0 16px rgba(208,103,92,0); } }
.talk-label { font-size: 11px; font-weight: 600; letter-spacing: .02em; color: #38463f; }
.hint { margin: 8px 0 0 18px; font-size: 11px; color: #6b7a72; }
.hint strong { font-weight: 600; }
.listen { color: #c0574b; font-weight: 600; display: flex; align-items: center; gap: 6px; }
.dot { width: 8px; height: 8px; border-radius: 999px; background: #d0675c; animation: pulse 1s ease-in-out infinite; flex: none; }
@keyframes pulse { 50% { opacity: .35; } }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.chip { border: 1px solid rgba(20,32,29,.14); background: #fff; border-radius: 999px; padding: 7px 12px; font-size: 12px; font-weight: 500; color: #38463f; cursor: pointer; }
.chip:hover { border-color: #3b5550; color: #3b5550; }
.status { margin: 14px 0 0; font-size: 13px; color: #6b7a72; }
.status.err { color: #a2453b; }
.log { display: flex; flex-direction: column; gap: 14px; margin-top: 16px; }
.log:empty { display: none; }
.q { align-self: flex-end; max-width: 88%; background: #3b5550; color: #fff; border-radius: 18px 18px 4px 18px; padding: 10px 14px; font-size: 14px; overflow-wrap: anywhere; }
.a { background: #f6f2e9; border-radius: 4px 18px 18px 18px; padding: 12px 14px; font-size: 14px; line-height: 1.5; color: #38463f; min-width: 0; }
.a + .a { margin-top: 8px; }
.tool { display: inline-block; max-width: 100%; margin: 0 0 8px; padding: 3px 8px; border-radius: 6px; background: rgba(59,85,80,.1); color: #3b5550; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: top; }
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
@media (max-width: 520px) { .head, .body { padding-left: 16px; padding-right: 16px; } h2 { font-size: 20px; } .row { gap: 10px; } .mic { width: 52px; height: 52px; } .foot { padding: 10px 16px; } }
@media (prefers-reduced-motion: reduce) { .mic.listening::after, .dot, .pending i { animation: none; } }
`;

  const ICON_MIC = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/></svg>';
  const ICON_SEND = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const ICON_SPARK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/></svg>';

  const h = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // ---------- mount point ----------
  // Manual override + placement: <div data-dn-ask data-address="…"></div>,
  // or data-address="…" on the script tag. With neither, we render right
  // after the script tag and auto-detect.
  const container = document.querySelector("[data-dn-ask]");
  let host;
  if (container) {
    host = container;
  } else {
    host = document.createElement("div");
    if (script && script.parentNode) script.parentNode.insertBefore(host, script.nextSibling);
    else document.body.appendChild(host);
  }
  const manual = ((container && container.getAttribute("data-address")) || (script && script.getAttribute("data-address")) || "").trim();

  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const wrap = h("div", "dn");
  root.append(style, wrap);

  wrap.innerHTML = `
  <section class="card" aria-labelledby="t">
    <div class="head">
      <div>
        <span class="eyebrow">${ICON_SPARK} Dream Neighborhood Data</span>
        <h2 id="t">Ask about this home or neighborhood</h2>
        <p class="addr" data-addr>Looking for the address on this page…</p>
      </div>
      <label class="speak"><input type="checkbox" data-speak /> Read answers aloud</label>
    </div>
    <div class="body">
      <div class="row">
        <form data-form>
          <label class="sr" for="q" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Your question</label>
          <input id="q" type="text" data-input maxlength="300" autocomplete="off" placeholder="Ask about this home or neighborhood…" />
          <button class="send" type="submit" aria-label="Send question" title="Send" data-send>${ICON_SEND}</button>
        </form>
        <div class="talk">
          <button class="mic" type="button" data-mic aria-pressed="false" aria-label="Talk: ask your question out loud" title="Talk: tap and ask out loud">${ICON_MIC}</button>
          <span class="talk-label" data-mic-label>Talk</span>
        </div>
      </div>
      <p class="hint" aria-live="polite">
        <span data-hint-idle>Type or talk. Tap <strong>Talk</strong> to ask out loud, and the answer appears right below.</span>
        <span class="listen" data-listening hidden role="status"><span class="dot"></span>Listening… ask your question, then pause. Tap again to stop.</span>
      </p>
      <div class="chips" data-chips hidden></div>
      <p class="status" data-status hidden></p>
      <div class="log" data-log aria-live="polite"></div>
    </div>
    <div class="foot">Live data from <a href="https://dreamneighborhood.com/pricing/" target="_blank" rel="noopener">Dream Neighborhood Data</a>, an MCP server and API. Prototype.</div>
  </section>`;

  const $ = (sel) => root.querySelector(sel);
  const addrEl = $("[data-addr]"), form = $("[data-form]"), input = $("[data-input]"), send = $("[data-send]");
  const mic = $("[data-mic]"), micLabel = $("[data-mic-label]"), hintIdle = $("[data-hint-idle]"), listenEl = $("[data-listening]");
  const speak = $("[data-speak]"), chips = $("[data-chips]"), statusEl = $("[data-status]"), log = $("[data-log]");
  if (window.matchMedia && window.matchMedia("(max-width: 480px)").matches) input.placeholder = "Ask about this home…";
  const idlePlaceholder = input.placeholder;

  let address = "";
  let busy = false;
  let ready = false;

  function setStatus(msg, err) {
    statusEl.hidden = !msg;
    statusEl.textContent = msg || "";
    statusEl.className = "status" + (err ? " err" : "");
  }

  // ---------- address: manual override first, else the DN detector ----------
  function setAddress(a, how) {
    address = a;
    ready = true;
    addrEl.textContent = "";
    const b = h("b", "", a);
    addrEl.append("Asking about ", b, how === "manual" ? " (set by the site)" : "");
    input.disabled = false;
    const street = a.split(",")[0];
    [
      ["How are the schools?", `How are the schools near ${street}?`],
      ["Flood risk & commute", `What's the flood risk at ${street}, and what are commute times like?`],
      ["Catholic schools nearby", `What are the three best Catholic schools near ${street}? Show them side by side.`],
    ].forEach(([label, q]) => {
      const c = h("button", "chip", label);
      c.type = "button";
      c.addEventListener("click", () => ask(q));
      chips.appendChild(c);
    });
    chips.hidden = false;
  }
  input.disabled = true;
  if (manual) {
    setAddress(manual, "manual");
  } else {
    detectPageAddress().then((r) => {
      window.__dnAskDetected = { address: r.address, source: r.source, found: r.found, waitedMs: r.waitedMs };
      if (r.found && r.address && !r.guessed) {
        setAddress(r.address, "detected");
      } else {
        addrEl.textContent = "No address found on this page.";
        setStatus("We couldn't find a listing address here. A developer can set one with data-address=\"123 Main St, City, ST 12345\" on the script tag.", true);
      }
    });
  }

  // ---------- rendering (same answer card as the live tab) ----------
  function renderAnswer(col, a, addr) {
    const card = h("div", "a");
    if (a.tool) {
      const call = h("span", "tool", `⚙ ${a.tool}(address: "${String(addr || "").split(",")[0]}…"${a.args ? ", " + a.args : ""})`);
      card.appendChild(call);
    }
    card.appendChild(h("p", "t", a.title));
    card.appendChild(h("p", "x", a.text));
    if (a.facts && a.facts.length) {
      const grid = h("div", "facts");
      for (const f of a.facts) {
        const fc = h("div", "fact");
        fc.appendChild(h("div", "l", f.label));
        fc.appendChild(h("div", "v", f.value));
        if (f.sub) fc.appendChild(h("div", "s", f.sub));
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
        a.table.cols.forEach((c) => tr.appendChild(h("td", "", c.cells[i] == null ? "" : c.cells[i])));
        tb.appendChild(tr);
      });
      t.appendChild(tb);
      sc.appendChild(t);
      card.appendChild(sc);
    }
    if (a.source) card.appendChild(h("p", "src", "Source: " + a.source));
    col.appendChild(card);
  }

  function say(text) {
    if (!speak.checked || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.slice(0, 900));
    u.rate = 1.02;
    window.speechSynthesis.speak(u);
  }
  if (!("speechSynthesis" in window)) speak.closest("label").style.display = "none";

  async function ask(q) {
    q = (q || "").trim();
    if (!q || busy || !ready) return;
    busy = true;
    send.disabled = true;
    input.value = "";
    setStatus("");
    const pair = h("div");
    pair.style.cssText = "display:flex;flex-direction:column;gap:8px";
    pair.appendChild(h("div", "q", q));
    const col = h("div");
    const pending = h("div", "a");
    const pe = h("span", "pending");
    pe.innerHTML = "<span>calling dream-neighborhood</span><i>●</i><i>●</i><i>●</i>";
    pending.appendChild(pe);
    col.appendChild(pending);
    pair.appendChild(col);
    log.prepend(pair); // newest on top, directly under the box
    try {
      const r = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, address }),
      });
      const j = await r.json().catch(() => ({}));
      pending.remove();
      if (!r.ok || !j.answers) {
        renderAnswer(col, { tool: null, title: "Hmm", text: j.message || "Live neighborhood data is unavailable right now. Please try again in a moment.", facts: [] }, "");
      } else {
        j.answers.forEach((a) => renderAnswer(col, a, j.address));
        say(j.answers.map((a) => a.text).join(" "));
      }
    } catch (e) {
      pending.remove();
      renderAnswer(col, { tool: null, title: "Hmm", text: "Couldn't reach the neighborhood data service. Check your connection and try again.", facts: [] }, "");
    } finally {
      busy = false;
      send.disabled = false;
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); ask(input.value); });

  // ---------- voice input (Web Speech API; no service, no keys) ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    mic.disabled = true;
    mic.title = "Voice isn't supported in this browser. Type your question instead.";
    mic.setAttribute("aria-label", "Voice isn't supported in this browser");
    micLabel.style.opacity = ".5";
    hintIdle.textContent = "Type your question. Voice works in browsers with speech support, such as Chrome, Edge and Safari.";
  } else {
    let rec = null;
    mic.addEventListener("click", () => {
      if (!ready) return;
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = "en-US";
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      mic.classList.add("listening");
      mic.setAttribute("aria-pressed", "true");
      input.placeholder = "Listening…";
      micLabel.textContent = "Listening…";
      hintIdle.hidden = true;
      listenEl.hidden = false;
      let finalText = "";
      rec.onresult = (ev) => {
        let t = "";
        for (let i = 0; i < ev.results.length; i++) {
          t += ev.results[i][0].transcript;
          if (ev.results[i].isFinal) finalText = t;
        }
        input.value = t;
      };
      rec.onerror = () => {};
      rec.onend = () => {
        mic.classList.remove("listening");
        mic.setAttribute("aria-pressed", "false");
        listenEl.hidden = true;
        hintIdle.hidden = false;
        micLabel.textContent = "Talk";
        input.placeholder = idlePlaceholder;
        rec = null;
        if (finalText || input.value) ask(finalText || input.value);
      };
      rec.start();
    });
  }
})();
