import { DUMP_LIB } from "./dump-lib.ts";

import { LOCATOR_SOURCE } from "#walk/locator.ts";

export const PAGE_LIB =
  LOCATOR_SOURCE +
  DUMP_LIB +
  String.raw`
(() => {
  if (window.__u) return;
  const { PROPS, dumpTree, isVisible, norm, raf, segment, settle, sleep } = window.__dump;
  const find = (loc) => globalThis.__walkLocator.find(loc);
  function center(loc) {
    const el = find(loc);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height };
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
    for (const el of document.querySelectorAll(".zt-root, .zpr-root")) {
      if (el.parentElement && el.parentElement.closest(".zt-root, .zpr-root")) continue;
      if ([...seen].some((s) => s.contains(el))) continue;
      if (!isVisible(el) && el.getClientRects().length === 0) continue;
      addRoot(el, el.matches(".zt-root") ? "zt-root" : "zpr-root");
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
