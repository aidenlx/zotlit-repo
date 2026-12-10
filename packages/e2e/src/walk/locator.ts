export type Loc =
  | string
  | {
      sel?: string;
      within?: string;
      label?: string;
      labelIncludes?: string;
      role?: string;
      name?: string;
      text?: string;
      textIncludes?: string;
      placeholder?: string;
      any?: boolean;
      hidden?: boolean;
      nth?: number;
      last?: boolean;
    };

export interface LocFacts {
  matched: number;
  visible: number;
  near?: string;
  hidden?: { element: string; reason: string };
  target?: { element: string; x: number; y: number; covering: string | null };
}

export interface SnapshotRow {
  role: string;
  name: string;
  element: string;
  leaf: string | null;
}

export interface Locator {
  find(loc: Loc): Element | undefined;
  probe(loc: Loc): LocFacts;
  snapshot(within?: string): SnapshotRow[];
}

export function installLocator(): Locator {
  const INTERACTIVE =
    // oxlint-disable-next-line zotlit-tests/no-raw-menu-item -- A walk step can name a menu item among the controls.
    "button,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=checkbox],[role=switch],[role=radio],[role=combobox],[role=treeitem],[role=row],a,input,textarea,select,summary,.menu-item,.clickable-icon,.suggestion-item,.tree-item-self,.nav-file-title,.workspace-tab-header,[aria-label],[tabindex]";
  const LISTED = `${INTERACTIVE},[role=heading],h1,h2,h3,h4,[role=dialog],.modal,.menu,.notice`;
  const norm = (text: string | null | undefined) =>
    (text ?? "").replaceAll(/\s+/g, " ").trim();
  const inputRole = (input: HTMLInputElement) => {
    const type = (input.getAttribute("type") ?? "text").toLowerCase();
    if (type === "checkbox" || type === "radio") return type;
    if (["button", "submit", "reset", "image"].includes(type)) return "button";
    if (type === "range") return "slider";
    if (type === "number") return "spinbutton";
    if (type === "hidden") return null;
    return type === "search" ? "searchbox" : "textbox";
  };
  const roleOf = (e: Element): string | null => {
    const explicit = e.getAttribute("role");
    if (explicit) return explicit;
    switch (e.tagName) {
      case "BUTTON":
      case "SUMMARY":
        return "button";
      case "A":
        return e.hasAttribute("href") ? "link" : null;
      case "SELECT":
        return "combobox";
      case "TEXTAREA":
        return "textbox";
      case "OPTION":
        return "option";
      case "INPUT":
        return inputRole(e as HTMLInputElement);
      default:
        return null;
    }
  };
  const INLINE_TAGS = new Set([
    "A",
    "ABBR",
    "B",
    "CODE",
    "EM",
    "I",
    "KBD",
    "MARK",
    "S",
    "SMALL",
    "STRONG",
    "SUB",
    "SUP",
    "U",
  ]);
  const spaced = (node: Node): string =>
    node.nodeType === Node.ELEMENT_NODE
      ? [...node.childNodes]
          .map((child) =>
            child.nodeType === Node.ELEMENT_NODE &&
            !INLINE_TAGS.has((child as Element).tagName)
              ? ` ${spaced(child)} `
              : spaced(child),
          )
          .join("")
      : (node.textContent ?? "");
  const nameOf = (e: Element): string => {
    const label = e.getAttribute("aria-label");
    if (label) return norm(label);
    const labelledBy = e.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => e.ownerDocument.getElementById(id)?.textContent)
        .join(" ");
      if (norm(text)) return norm(text);
    }
    if (
      e.tagName === "INPUT" ||
      e.tagName === "TEXTAREA" ||
      e.tagName === "SELECT"
    ) {
      const field = e as HTMLInputElement;
      const owned = field.labels?.[0]?.textContent;
      if (norm(owned)) return norm(owned);
      return norm(e.getAttribute("placeholder") ?? e.getAttribute("title"));
    }
    return norm(spaced(e)) || norm(e.getAttribute("title"));
  };
  const hiddenReason = (e: Element): string | null => {
    const style = e.ownerDocument.defaultView!.getComputedStyle(e);
    if (style.display === "none") return "display: none";
    if (style.visibility === "hidden") return "visibility: hidden";
    if (style.opacity === "0") return "opacity: 0";
    if ("checkVisibility" in e && !e.checkVisibility())
      return "an ancestor hides it";
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return `size ${r.width}x${r.height}`;
    return null;
  };
  const isVisible = (e: Element) => hiddenReason(e) === null;
  const describe = (e: Element | null): string => {
    if (!e) return "nothing";
    const role = roleOf(e);
    const name = nameOf(e).slice(0, 40);
    const hooks = [...e.attributes]
      .map((a) => a.name)
      .filter((n) => n.startsWith("data-"))
      .slice(0, 3);
    const roleText = role ? ` role="${role}"` : "";
    const nameText = name ? ` name="${name}"` : "";
    const hookText = hooks.map((h) => ` ${h}`).join("");
    return `<${e.tagName.toLowerCase()}${roleText}${nameText}${hookText}>`;
  };
  const candidates = (loc: Loc): Element[] => {
    const l = typeof loc === "string" ? { sel: loc } : loc;
    const scopes: ParentNode[] = l.within
      ? [...document.querySelectorAll(l.within)].filter(isVisible)
      : [document];
    let els: Element[] = [];
    for (const scope of scopes)
      els.push(...scope.querySelectorAll(l.sel ?? (l.any ? "*" : LISTED)));
    if (l.label != null)
      els = els.filter((e) => e.getAttribute("aria-label") === l.label);
    if (l.labelIncludes != null)
      els = els.filter((e) =>
        (e.getAttribute("aria-label") ?? "").includes(l.labelIncludes!),
      );
    if (l.role != null) els = els.filter((e) => roleOf(e) === l.role);
    if (l.name != null) els = els.filter((e) => nameOf(e) === l.name);
    if (l.text != null) {
      els = els.filter((e) => norm(e.textContent) === l.text);
      if (l.any)
        els = els.filter(
          (e) => ![...e.children].some((c) => norm(c.textContent) === l.text),
        );
    }
    if (l.textIncludes != null) {
      els = els.filter((e) => norm(e.textContent).includes(l.textIncludes!));
      els = els.filter((e) => !els.some((o) => o !== e && e.contains(o)));
    }
    if (l.placeholder != null)
      els = els.filter((e) => e.getAttribute("placeholder") === l.placeholder);
    return els;
  };
  const pick = (loc: Loc, els: Element[]) => {
    const l = typeof loc === "string" ? {} : loc;
    return l.last ? els.at(-1) : els[l.nth ?? 0];
  };
  const shown = (loc: Loc, els: Element[]) =>
    typeof loc !== "string" && loc.hidden ? els : els.filter(isVisible);
  return {
    find: (loc) => pick(loc, shown(loc, candidates(loc))),
    probe(loc) {
      const all = candidates(loc);
      if (all.length === 0) {
        if (typeof loc === "string" || loc.name == null)
          return { matched: 0, visible: 0 };
        const squash = (text: string) => text.replaceAll(/\s+/g, "");
        const near = candidates({ ...loc, name: undefined }).find(
          (e) => squash(nameOf(e)) === squash(loc.name!),
        );
        return near
          ? { matched: 0, visible: 0, near: nameOf(near) }
          : { matched: 0, visible: 0 };
      }
      const visible = shown(loc, all);
      if (visible.length === 0)
        return {
          matched: all.length,
          visible: 0,
          hidden: {
            element: describe(all[0]!),
            reason: hiddenReason(all[0]!) ?? "hidden",
          },
        };
      const el = pick(loc, visible);
      if (!el) return { matched: all.length, visible: visible.length };
      el.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2);
      const y = Math.round(r.top + r.height / 2);
      const hit = el.ownerDocument.elementFromPoint(x, y);
      return {
        matched: all.length,
        visible: visible.length,
        target: {
          element: describe(el),
          x,
          y,
          covering:
            hit && (hit === el || el.contains(hit)) ? null : describe(hit),
        },
      };
    },
    snapshot(within) {
      const scope = within ? document.querySelector(within) : document;
      if (!scope) return [];
      return [...scope.querySelectorAll(LISTED)]
        .filter(isVisible)
        .slice(0, 300)
        .map((e) => ({
          role: roleOf(e) ?? e.tagName.toLowerCase(),
          name: nameOf(e).slice(0, 80),
          element: describe(e),
          leaf: e.closest("[data-type]")?.getAttribute("data-type") ?? null,
        }));
    },
  };
}

export const LOCATOR_SOURCE = `globalThis.__walkLocator ??= (${installLocator.toString()})();`;

export type WalkErrorKind = "missing" | "hidden" | "covered";

export class WalkError extends Error {
  override name = "WalkError";
  readonly kind: WalkErrorKind;
  constructor(kind: WalkErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export function showLoc(loc: Loc): string {
  return typeof loc === "string" ? loc : JSON.stringify(loc);
}

export function locate(loc: Loc, facts: LocFacts): { x: number; y: number } {
  const shown = showLoc(loc);
  if (facts.matched === 0)
    throw new WalkError(
      "missing",
      facts.near === undefined
        ? `Missing: ${shown} (no element matches)`
        : `Missing: ${shown} (no element matches; one is named "${facts.near}": an accessible name has a space between the texts of its child elements)`,
    );
  if (facts.hidden)
    throw new WalkError(
      "hidden",
      `Not visible: ${shown} (${facts.hidden.element}: ${facts.hidden.reason})`,
    );
  if (!facts.target)
    throw new WalkError(
      "missing",
      `Missing: ${shown} (${
        facts.visible
      } visible matches, the index asks for more)`,
    );
  if (facts.target.covering !== null)
    throw new WalkError(
      "covered",
      `Covered: ${shown} (${facts.target.element} is under ${
        facts.target.covering
      })`,
    );
  return { x: facts.target.x, y: facts.target.y };
}
