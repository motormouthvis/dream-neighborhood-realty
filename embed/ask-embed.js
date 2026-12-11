// Ask Dream Neighborhood — embeddable prototype.
//
//   <script src="https://dreamneighborhoodrealty.com/embed/ask.js" async></script>
//
// Finds the listing address on the host page with Dream Neighborhood's own
// address detector (vendored verbatim, v7), then renders an "ask about this
// home" box inside a Shadow DOM so host-page CSS can't leak in or out.
// Under the box sit question chips that remember which topics this buyer asks
// about, in a small first-party cookie on the host site (dn_ask_topics).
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
.chip { border: 1px solid rgba(20,32,29,.14); background: #fff; border-radius: 999px; padding: 7px 12px; font-size: 12px; font-weight: 500; color: #38463f; cursor: pointer; }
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
@media (max-width: 520px) { .head, .body { padding-left: 16px; padding-right: 16px; } h2 { font-size: 20px; } .view { padding: 12px; } .foot { padding: 10px 16px; } }
@media (prefers-reduced-motion: reduce) { .pending i { animation: none; } }
`;

  const ICON_SEND = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const ICON_SPARK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/></svg>';
  const ICON_PREV = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
  const ICON_NEXT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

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
  // Chip priority follows the Dream Neighborhood widget's own tab strip:
  // Map and Summary, Demographics (Education & Employment, Crime, City
  // Information), Schools, Housing & Market Trends, Commutes, Walk & Bike,
  // What's Nearby. Widget screens with no Dream Neighborhood Data behind them
  // (Population & Age, Politics, Commutes, Walk & Bike) have no chip. Topics
  // the widget doesn't have (hazard risk, similar, compare) come after it.
  const TOPIC_IDS = ["summary", "people", "safety", "history", "schools", "market", "amenities", "risk", "similar", "compare"];
  const CHIPS_SHOWN = 6; // the rest sit behind "More"
  // Same keyword categories as /api/ask, used only when the server doesn't say.
  const TOPIC_RE = {
    summary: /\bsummar(y|ies|ize|ise)\b|\boverview\b|snapshot|at a glance|big picture/i,
    people: /income|earn|educat|degree|college|employ|jobs?\b/i,
    schools: /school|elementary|kindergarten|education|teacher|district/i,
    safety: /crime|safe|safety|danger|violent|theft|burglar|police/i,
    risk: /flood|fire|wildfire|climate|risk|hazard|heat|storm|wind|insurance|natural disaster/i,
    market: /price|market|sell|sold|value|worth|days on market|inventory|bidding|over asking|list price/i,
    amenities: /grocery|groceries|coffee|restaurant|food|eat|park|gym|fitness|pharmacy|hospital|daycare|preschool|shop|errand|nearby|close to|walkab/i,
    history: /history|historic|founded|famous|notable|fun fact|story|past/i,
    similar: /similar|neighbou?rhoods? like|areas? like|places? like|like this (one|neighbou?rhood|area|place)|comparable/i,
    compare: /compar|side[- ]by[- ]side|versus|\bvs\.?\b/i,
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
    </div>
    <div class="body">
      <form data-form>
        <label class="sr" for="q" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Your question</label>
        <input id="q" type="text" data-input maxlength="300" autocomplete="off" placeholder="Ask about this home or neighborhood…" />
        <button class="send" type="submit" aria-label="Send question" title="Send" data-send>${ICON_SEND}</button>
      </form>
      <p class="hint">Ask anything about this home or neighborhood.</p>
      <div class="chips" data-chips hidden></div>
      <p class="status" data-status hidden></p>
      <div class="panel" data-panel hidden>
        <div class="nav">
          <button type="button" data-prev aria-label="Earlier answer" title="Earlier answer">${ICON_PREV}</button>
          <span class="count" data-count aria-live="polite"></span>
          <button type="button" data-next aria-label="Newer answer" title="Newer answer">${ICON_NEXT}</button>
        </div>
        <div class="view" data-view aria-live="polite" tabindex="0"></div>
      </div>
    </div>
    <div class="foot">Live data from <a href="https://dreamneighborhood.com/pricing/" target="_blank" rel="noopener">Dream Neighborhood Data</a>, an MCP server and API. Prototype.</div>
  </section>`;

  const $ = (sel) => root.querySelector(sel);
  const addrEl = $("[data-addr]"), form = $("[data-form]"), input = $("[data-input]"), send = $("[data-send]");
  const chips = $("[data-chips]"), statusEl = $("[data-status]");
  const panel = $("[data-panel]"), view = $("[data-view]"), prevBtn = $("[data-prev]"), nextBtn = $("[data-next]"), countEl = $("[data-count]");
  if (window.matchMedia && window.matchMedia("(max-width: 480px)").matches) input.placeholder = "Ask about this home…";

  let address = "";
  let busy = false;
  let ready = false;

  function setStatus(msg, err) {
    statusEl.hidden = !msg;
    statusEl.textContent = msg || "";
    statusEl.className = "status" + (err ? " err" : "");
  }

  // ---------- question chips: same words on every listing, no address ----------
  // [label, question]. Each chip asks /api/ask for its briefing by name, so a
  // buyer gets the same standard set of facts for every home they look at.
  const CHIP = {
    summary: ["Summary", "Give me a summary of this neighborhood."],
    people: ["Education & employment", "What are education and jobs like here?"],
    safety: ["Crime", "What's crime like here?"],
    history: ["City information", "Tell me about this city."],
    schools: ["Schools", "What are the schools like?"],
    market: ["Housing & market", "What's the housing market like?"],
    amenities: ["What's nearby", "What's nearby?"],
    risk: ["Flood & fire risk", "What's the flood and fire risk?"],
    similar: ["Similar neighborhoods", "Which neighborhoods are similar to this one?"],
    compare: ["Compare neighborhoods", "Compare this neighborhood side by side with similar ones."],
  };
  let showAll = false;
  function chipOrder() {
    const { t } = readTopics();
    const rank = (k) => TOPIC_IDS.indexOf(k);
    const asked = Object.keys(t).sort((a, b) => t[b] - t[a] || rank(a) - rank(b));
    return { asked, order: asked.concat(TOPIC_IDS.filter((k) => !asked.includes(k))) };
  }
  function renderChips() {
    chips.textContent = "";
    const { asked, order } = chipOrder();
    const shown = showAll ? order : order.slice(0, CHIPS_SHOWN);
    chips.setAttribute("data-order", order.join(","));
    for (const id of shown) {
      const [label, q] = CHIP[id];
      const c = h("button", "chip", label);
      c.type = "button";
      c.setAttribute("data-topic", id);
      c.disabled = busy;
      c.addEventListener("click", () => ask(q, id));
      chips.appendChild(c);
    }
    if (order.length > CHIPS_SHOWN) {
      const more = h("button", "clear", showAll ? "fewer" : "more");
      more.type = "button";
      more.setAttribute("data-more", "");
      more.setAttribute("aria-expanded", String(showAll));
      more.addEventListener("click", () => { showAll = !showAll; renderChips(); });
      chips.appendChild(more);
    }
    if (asked.length) {
      const clr = h("button", "clear", "clear");
      clr.type = "button";
      clr.title = "Forget the topics you've asked about on this site";
      clr.setAttribute("aria-label", "Clear remembered questions");
      clr.addEventListener("click", () => { clearTopics(); renderChips(); });
      chips.appendChild(clr);
    }
    chips.hidden = false;
  }

  // ---------- address: manual override first, else the DN detector ----------
  function setAddress(a, how) {
    address = a;
    ready = true;
    addrEl.textContent = "";
    const b = h("b", "", a);
    addrEl.append("Asking about ", b, how === "manual" ? " (set by the site)" : "");
    input.disabled = false;
    renderChips();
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

  // ---------- rendering (same answer card as the live tab, minus tool labels) ----------
  function renderAnswer(col, a) {
    const card = h("div", "a");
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

  // ---------- one answer at a time, with arrows ----------
  const entries = []; // [{ el }], oldest first
  let current = -1;
  function show(i) {
    if (!entries.length) return;
    current = Math.max(0, Math.min(entries.length - 1, i));
    view.textContent = "";
    view.appendChild(entries[current].el);
    view.scrollTop = 0;
    countEl.textContent = `${current + 1} of ${entries.length}`;
    prevBtn.disabled = current === 0;
    nextBtn.disabled = current === entries.length - 1;
    panel.hidden = false;
  }
  prevBtn.addEventListener("click", () => show(current - 1));
  nextBtn.addEventListener("click", () => show(current + 1));
  view.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); show(current - 1); }
    if (e.key === "ArrowRight") { e.preventDefault(); show(current + 1); }
  });

  function setBusy(b) {
    busy = b;
    send.disabled = b;
    chips.querySelectorAll(".chip").forEach((c) => { c.disabled = b; });
  }

  async function ask(q, topic) {
    q = (q || "").trim();
    if (!q || busy || !ready) return;
    setBusy(true);
    input.value = "";
    setStatus("");
    const el = h("div");
    el.style.cssText = "display:flex;flex-direction:column;gap:8px";
    el.appendChild(h("div", "q", q));
    const col = h("div");
    col.style.cssText = "display:flex;flex-direction:column;gap:8px";
    const pending = h("div", "a");
    const pe = h("span", "pending");
    pe.innerHTML = "<span>Looking that up</span><i>●</i><i>●</i><i>●</i>";
    pending.appendChild(pe);
    col.appendChild(pending);
    el.appendChild(col);
    entries.push({ el });
    show(entries.length - 1);
    try {
      const r = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(topic ? { question: q, address, topic } : { question: q, address }),
      });
      const j = await r.json().catch(() => ({}));
      pending.remove();
      if (!r.ok || !j.answers) {
        renderAnswer(col, { title: "Hmm", text: j.message || "Live neighborhood data is unavailable right now. Please try again in a moment.", facts: [] });
      } else {
        j.answers.forEach((a) => renderAnswer(col, a));
        if (!j.compliant) {
          const topics = topic ? [topic] : Array.isArray(j.topics)
            ? j.topics.filter((t) => TOPIC_IDS.includes(t))
            : TOPIC_IDS.filter((t) => TOPIC_RE[t].test(q));
          remember(q, topics);
        }
      }
    } catch (e) {
      pending.remove();
      renderAnswer(col, { title: "Hmm", text: "Couldn't reach the neighborhood data service. Check your connection and try again.", facts: [] });
    } finally {
      setBusy(false);
      if (entries[current] && entries[current].el === el) view.scrollTop = 0;
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); ask(input.value); });
})();
