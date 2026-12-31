export const DUMP_LIB = String.raw`
(() => {
  if (window.__dump) return;
  const PROPS = [
    "font-family","font-size","font-weight","font-style","line-height","letter-spacing","text-transform","text-decoration-line","text-decoration-style","text-decoration-color","text-decoration-thickness","text-underline-offset","text-align","text-overflow","white-space",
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
      const computed = e.computedStyleMap?.();
      const vals = PROPS.map((p) => (p.startsWith("margin-") && computed?.get(p)?.toString()) || cs.getPropertyValue(p));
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
  window.__dump = { PROPS, dumpTree, isVisible, norm, raf, segment, settle, sleep };
})();
`;
