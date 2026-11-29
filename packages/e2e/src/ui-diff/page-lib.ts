export const PAGE_LIB = String.raw`
(() => {
  if (window.__u) return;
  const PROPS = [
    "font-family","font-size","font-weight","font-style","line-height","letter-spacing","text-transform","text-decoration-line","text-align","text-overflow","white-space",
    "color","background-color","background-image",
    "border-top-width","border-right-width","border-bottom-width","border-left-width",
    "border-top-style","border-right-style","border-bottom-style","border-left-style",
    "border-top-color","border-right-color","border-bottom-color","border-left-color",
    "border-top-left-radius","border-top-right-radius","border-bottom-right-radius","border-bottom-left-radius",
    "box-shadow","outline-style","outline-width","outline-color","outline-offset","padding-top","padding-right","padding-bottom","padding-left",
    "margin-top","margin-right","margin-bottom","margin-left","row-gap","column-gap",
    "width","height","opacity","transition","display","position","flex-direction","align-items","justify-content","overflow-x","overflow-y","cursor","visibility"
  ];
  const ATTRS = ["role","type","disabled","placeholder","aria-label","aria-expanded","aria-pressed","aria-selected","aria-checked","aria-disabled","aria-orientation","aria-haspopup","aria-current","contenteditable","draggable","tabindex","href","open","popover"];
  const VOLATILE = /^(data-radix|data-reactid|data-id$|data-key$|data-tooltip-delay|data-testid-run)/;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  const norm = (t) => (t || "").replace(/\s+/g, " ").trim();
  const isVisible = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(e);
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  };
  const INTERACTIVE = 'button,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=checkbox],[role=switch],[role=radio],[role=combobox],[role=treeitem],[role=row],a,input,textarea,select,summary,.menu-item,.clickable-icon,.suggestion-item,.tree-item-self,.nav-file-title,.workspace-tab-header,[aria-label],[tabindex]';
  function find(loc) {
    if (typeof loc === "string") loc = { sel: loc };
    const scope = loc.within ? [...document.querySelectorAll(loc.within)].filter(isVisible) : [document];
    let els = [];
    for (const s of scope) els.push(...s.querySelectorAll(loc.sel || (loc.any ? "*" : INTERACTIVE)));
    if (loc.label != null) els = els.filter((e) => e.getAttribute("aria-label") === loc.label);
    if (loc.labelIncludes != null) els = els.filter((e) => (e.getAttribute("aria-label") || "").includes(loc.labelIncludes));
    if (loc.role != null) els = els.filter((e) => e.getAttribute("role") === loc.role);
    if (loc.text != null) {
      els = els.filter((e) => norm(e.textContent) === loc.text);
      if (loc.any) els = els.filter((e) => ![...e.children].some((c) => norm(c.textContent) === loc.text));
    }
    if (loc.textIncludes != null) els = els.filter((e) => norm(e.textContent).includes(loc.textIncludes));
    if (loc.placeholder != null) els = els.filter((e) => e.getAttribute("placeholder") === loc.placeholder);
    if (!loc.hidden) els = els.filter(isVisible);
    if (loc.last) return els[els.length - 1];
    return els[loc.nth || 0];
  }
  function center(loc) {
    const el = find(loc);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height };
  }
  async function settle(ms) {
    for (let i = 0; i < 60; i++) {
      if (document.getAnimations().length === 0) break;
      await sleep(50);
    }
    document.getAnimations().forEach((a) => { try { a.finish(); } catch { try { a.cancel(); } catch {} } });
    await raf(); await raf();
    await sleep(ms == null ? 150 : ms);
    await raf();
  }
  const segment = (e, noIndex) => {
    const tag = e.tagName.toLowerCase();
    let idx = 0;
    if (!noIndex) for (let p = e.previousElementSibling; p; p = p.previousElementSibling) if (p.tagName === e.tagName) idx++;
    const role = e.getAttribute("role");
    const data = [...e.attributes].map((a) => a.name).filter((n) => n.startsWith("data-") && !VOLATILE.test(n)).sort();
    return { loose: tag + "[" + idx + "]", strict: tag + "[" + idx + "]" + (role ? "@" + role : "") + (data.length ? "{" + data.join(",") + "}" : "") };
  };
  const ownText = (e) => {
    if (e.tagName === "INPUT" || e.tagName === "TEXTAREA") return norm(e.value || e.getAttribute("placeholder") || "").slice(0, 40);
    let t = "";
    for (const n of e.childNodes) if (n.nodeType === 3) t += n.nodeValue;
    return norm(t).slice(0, 40);
  };
  const attrsOf = (e) => {
    const o = {};
    for (const a of e.attributes) {
      const n = a.name;
      if (ATTRS.includes(n) || (n.startsWith("data-") && !VOLATILE.test(n))) o[n] = String(a.value).slice(0, 60);
    }
    return o;
  };
  function dumpTree(rootEl, rootId, styles, styleIndex, out) {
    const walk = (e, strictPath, loosePath, isRoot) => {
      const seg = segment(e, isRoot);
      const sp = strictPath + " > " + seg.strict;
      const lp = loosePath + " > " + seg.loose;
      const cs = getComputedStyle(e);
      const vals = PROPS.map((p) => cs.getPropertyValue(p));
      const k = JSON.stringify(vals);
      let id = styleIndex.get(k);
      if (id === undefined) { id = styles.length; styles.push(vals); styleIndex.set(k, id); }
      const r = e.getBoundingClientRect();
      out.push({ key: sp, loose: lp, style: id, text: ownText(e), rect: [Math.round(r.left * 2) / 2, Math.round(r.top * 2) / 2, Math.round(r.width * 2) / 2, Math.round(r.height * 2) / 2], attrs: attrsOf(e) });
      if (e.tagName.toLowerCase() === "svg") return;
      for (const c of e.children) {
        if (c.tagName === "SCRIPT" || c.tagName === "STYLE") continue;
        walk(c, sp, lp, false);
      }
    };
    walk(rootEl, rootId, rootId, true);
  }
  const rootLabel = (el) => {
    const leaf = el.closest("[data-type]");
    if (leaf && leaf.contains(el)) return "leaf:" + leaf.getAttribute("data-type");
    const seg = segment(el, true);
    return "body:" + seg.strict;
  };
  function dump(known) {
    const styles = [], styleIndex = new Map(), roots = [], seen = new Set();
    const counters = new Map();
    const addRoot = (el, kind) => {
      if (seen.has(el)) return;
      seen.add(el);
      let label = kind + "=" + rootLabel(el);
      const n = counters.get(label) || 0; counters.set(label, n + 1);
      if (n) label += "#" + n;
      const elements = [];
      dumpTree(el, label, styles, styleIndex, elements);
      roots.push({ label, elements });
    };
    const kn = new Set(known || []);
    for (const el of document.body.children) {
      if (kn.has(el.__uid)) continue;
      if (el.matches("script,style,link")) continue;
      addRoot(el, "overlay");
    }
    for (const el of document.querySelectorAll(".notice")) addRoot(el, "overlay");
    for (const el of document.querySelectorAll(".zt-root")) {
      if (el.parentElement && el.parentElement.closest(".zt-root")) continue;
      if ([...seen].some((s) => s.contains(el))) continue;
      if (!isVisible(el) && el.getClientRects().length === 0) continue;
      addRoot(el, "zt-root");
    }
    return { styles, roots, app: { body: [...document.body.classList].sort().join(" "), activeLeaf: (document.querySelector(".workspace-leaf.mod-active .workspace-leaf-content") || document.body).getAttribute("data-type") || "" } };
  }
  let uid = 0;
  function markBody() {
    const ids = [];
    for (const el of document.body.children) { if (el.__uid == null) el.__uid = ++uid; ids.push(el.__uid); }
    return ids;
  }
  const pinFocus = () => { if (!document.body.classList.contains("is-focused")) document.body.classList.add("is-focused"); };
  new MutationObserver(pinFocus).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  pinFocus();
  window.__u = { PROPS, find, center, settle, dump, markBody, isVisible, norm, sleep, raf };
})();
`;
