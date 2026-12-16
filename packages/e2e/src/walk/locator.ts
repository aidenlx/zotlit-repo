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
  target?: {
    element: string;
    x: number;
    y: number;
    covering: string | null;
    outsideScreen?: string;
  };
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

export interface SharedRoot<Context> {
  root: ParentNode;
  context: Context;
}

export interface FieldLike {
  localName?: string | null;
  tagName?: string | null;
  type?: string | null;
  readOnly?: boolean;
  disabled?: boolean;
  isContentEditable?: boolean;
  getAttribute?(name: string): string | null;
}

export function elementKind(element: FieldLike | null | undefined): string {
  if (!element) return "";
  return (element.localName || element.tagName || "").toLowerCase();
}

export function isPasswordField(
  element: FieldLike | null | undefined,
): boolean {
  if (!element) return false;
  const kind = (element.localName || element.tagName || "").toLowerCase();
  const type = (
    element.getAttribute?.("type") ??
    element.type ??
    ""
  ).toLowerCase();
  return (
    kind === "password" ||
    ((kind === "input" || kind === "textbox") && type === "password")
  );
}

export function takesText(element: FieldLike | null | undefined): boolean {
  if (!element) return false;
  const attr = (name: string) => element.getAttribute?.(name) ?? null;
  if (element.disabled === true || element.readOnly === true) return false;
  if (attr("disabled") !== null || attr("readonly") !== null) return false;
  const kind = (element.localName || element.tagName || "").toLowerCase();
  const type = (attr("type") ?? element.type ?? "").toLowerCase();
  if (kind === "input")
    return ![
      "button",
      "checkbox",
      "radio",
      "submit",
      "reset",
      "image",
      "file",
      "range",
      "color",
      "hidden",
    ].includes(type);
  if (kind === "textarea") return true;
  if (element.isContentEditable === true) return true;
  const editable = attr("contenteditable");
  return editable !== null && editable.toLowerCase() !== "false";
}

export interface NameNodeLike {
  nodeType?: number;
  localName?: string | null;
  tagName?: string | null;
  childNodes?: ArrayLike<NameNodeLike>;
  textContent?: string | null;
}

export function nameText(node: NameNodeLike): string {
  const inline = new Set([
    "a",
    "abbr",
    "b",
    "code",
    "em",
    "i",
    "kbd",
    "mark",
    "s",
    "small",
    "strong",
    "sub",
    "sup",
    "u",
  ]);
  const kindOf = (item: NameNodeLike) =>
    (item.localName || item.tagName || "").toLowerCase();
  const spaced = (item: NameNodeLike): string => {
    if (item.nodeType !== 1) return item.textContent ?? "";
    const kind = kindOf(item);
    if (kind === "menupopup" || kind === "panel") return "";
    return Array.from(item.childNodes ?? [], (child) =>
      child.nodeType === 1 && !inline.has(kindOf(child))
        ? ` ${spaced(child)} `
        : spaced(child),
    ).join("");
  };
  return spaced(node).replaceAll(/\s+/g, " ").trim();
}

export function menuAncestorsOpen(
  states: readonly (string | null | undefined)[],
): boolean {
  return states.every((state) => state === "open");
}

export interface SharedHelpers {
  elementKind: typeof elementKind;
  isPasswordField: typeof isPasswordField;
  takesText: typeof takesText;
  nameText: typeof nameText;
  menuAncestorsOpen: typeof menuAncestorsOpen;
}

export interface SharedAdapter<Context> {
  listed: string;
  extraRoles?: Readonly<Record<string, string>>;
  xulLabels?: boolean;
  roots(loc: Loc): SharedRoot<Context>[];
  withinMatches?(element: Element, context: Context, within: string): boolean;
  isVisible(element: Element, context: Context): boolean;
  hiddenReason(element: Element, context: Context): string | null;
  target(
    element: Element,
    context: Context,
    helpers: { describe: (element: Element | null) => string },
  ): { x: number; y: number; covering: string | null } & Record<
    string,
    unknown
  >;
}

export function installSharedLocator<Context>(
  adapter: SharedAdapter<Context>,
  helpers: SharedHelpers,
) {
  const LISTED = adapter.listed;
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
    const tag = helpers.elementKind(e);
    const extra = adapter.extraRoles?.[tag];
    if (extra !== undefined) return extra;
    switch (tag) {
      case "button":
      case "summary":
        return "button";
      case "a":
        return e.hasAttribute("href") ? "link" : null;
      case "select":
        return "combobox";
      case "textarea":
        return "textbox";
      case "option":
        return "option";
      case "input":
        return inputRole(e as HTMLInputElement);
      default:
        return null;
    }
  };
  const rawLabel = (e: Element): string | null =>
    adapter.xulLabels
      ? (e.getAttribute("aria-label") ??
        e.getAttribute("label") ??
        e.getAttribute("tooltiptext") ??
        e.getAttribute("title"))
      : e.getAttribute("aria-label");
  const labelAttr = (e: Element): string | null =>
    adapter.xulLabels
      ? (e.getAttribute("aria-label") ?? e.getAttribute("label"))
      : e.getAttribute("aria-label");
  const textOf = (e: Element): string => {
    const editable = "isContentEditable" in e && e.isContentEditable === true;
    if (editable) return adapter.xulLabels ? "" : norm(e.textContent);
    return adapter.xulLabels
      ? norm(e.textContent) || norm(rawLabel(e))
      : norm(e.textContent);
  };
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
    const tag = helpers.elementKind(e);
    if (adapter.xulLabels) {
      const id = e.getAttribute("id");
      if (id) {
        const root = (e.getRootNode?.() ?? e.ownerDocument) as ParentNode;
        const controlLabel = [...root.querySelectorAll("label")].find(
          (label) => label.getAttribute("control") === id,
        );
        const controlText =
          controlLabel?.getAttribute("value") ?? controlLabel?.textContent;
        if (norm(controlText)) return norm(controlText);
      }
    }
    const fieldTags = adapter.xulLabels
      ? ["input", "textarea", "select", "textbox", "search-textbox"]
      : ["input", "textarea", "select"];
    if (fieldTags.includes(tag)) {
      const field = e as HTMLInputElement;
      const owned = field.labels?.[0]?.textContent;
      if (norm(owned)) return norm(owned);
      const fallback = e.getAttribute("placeholder") ?? e.getAttribute("title");
      if (!adapter.xulLabels) return norm(fallback);
      if (norm(fallback)) return norm(fallback);
    }
    if (adapter.xulLabels) {
      const ownLabel = e.getAttribute("label");
      if (ownLabel) return norm(ownLabel);
      const labelValues = [...e.querySelectorAll("label")]
        .filter((label) => {
          let parent = label.parentElement;
          while (parent && parent !== e) {
            const kind = helpers.elementKind(parent);
            if (kind === "menupopup" || kind === "panel") return false;
            parent = parent.parentElement;
          }
          return true;
        })
        .map((label) => label.getAttribute("value") ?? label.textContent)
        .join(" ");
      if (norm(labelValues)) return norm(labelValues);
      const editable = "isContentEditable" in e && e.isContentEditable === true;
      if (editable)
        return norm(
          e.getAttribute("placeholder") ??
            e.getAttribute("title") ??
            e.getAttribute("tooltiptext"),
        );
    }
    const text = norm(helpers.nameText(e));
    if (text) return text;
    return norm(
      adapter.xulLabels
        ? (e.getAttribute("tooltiptext") ??
            e.getAttribute("title") ??
            e.getAttribute("placeholder"))
        : e.getAttribute("title"),
    );
  };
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
    return `<${helpers.elementKind(e)}${roleText}${nameText}${hookText}>`;
  };
  const collect = (
    selector: string,
    within?: string,
  ): { element: Element; context: Context }[] => {
    const found: { element: Element; context: Context }[] = [];
    for (const { root, context } of adapter.roots({
      sel: selector,
      ...(within === undefined ? {} : { within }),
    })) {
      for (const element of root.querySelectorAll(selector)) {
        if (
          within !== undefined &&
          adapter.withinMatches &&
          !adapter.withinMatches(element, context, within)
        )
          continue;
        found.push({ element, context });
      }
    }
    return found;
  };
  const candidates = (loc: Loc): { element: Element; context: Context }[] => {
    const l = typeof loc === "string" ? { sel: loc } : loc;
    let found = collect(l.sel ?? (l.any ? "*" : LISTED), l.within);
    if (l.label != null)
      found = found.filter(({ element }) => labelAttr(element) === l.label);
    if (l.labelIncludes != null)
      found = found.filter(({ element }) =>
        (labelAttr(element) ?? "").includes(l.labelIncludes!),
      );
    if (l.role != null)
      found = found.filter(({ element }) => roleOf(element) === l.role);
    if (l.name != null)
      found = found.filter(({ element }) => nameOf(element) === l.name);
    if (l.text != null) {
      found = found.filter(({ element }) => textOf(element) === l.text);
      if (l.any)
        found = found.filter(
          ({ element }) =>
            ![...element.children].some((child) => textOf(child) === l.text),
        );
    }
    if (l.textIncludes != null) {
      found = found.filter(({ element }) =>
        textOf(element).includes(l.textIncludes!),
      );
      found = found.filter(
        ({ element }) =>
          !found.some(
            ({ element: other }) =>
              other !== element && element.contains(other),
          ),
      );
    }
    if (l.placeholder != null)
      found = found.filter(
        ({ element }) => element.getAttribute("placeholder") === l.placeholder,
      );
    return found;
  };
  const pick = (loc: Loc, els: { element: Element; context: Context }[]) => {
    const l = typeof loc === "string" ? {} : loc;
    return l.last ? els.at(-1) : els[l.nth ?? 0];
  };
  const shown = (loc: Loc, els: { element: Element; context: Context }[]) => {
    if (typeof loc !== "string" && loc.hidden) return els;
    return els.filter(({ element, context }) =>
      adapter.isVisible(element, context),
    );
  };
  return {
    listed: LISTED,
    kind: helpers.elementKind,
    roleOf,
    nameOf,
    describe,
    collect,
    isVisible: (element: Element, context: Context) =>
      adapter.isVisible(element, context),
    hiddenReason: (element: Element, context: Context) =>
      adapter.hiddenReason(element, context),
    pick,
    shown,
    find(loc: Loc): Element | undefined {
      const chosen = pick(loc, shown(loc, candidates(loc)));
      return chosen?.element;
    },
    probe(loc: Loc): LocFacts {
      const all = candidates(loc);
      if (all.length === 0) {
        if (typeof loc === "string" || loc.name == null)
          return { matched: 0, visible: 0 };
        const squash = (text: string) => text.replaceAll(/\s+/g, "");
        const near = candidates({ ...loc, name: undefined }).find(
          ({ element }) => squash(nameOf(element)) === squash(loc.name!),
        );
        return near
          ? { matched: 0, visible: 0, near: nameOf(near.element) }
          : { matched: 0, visible: 0 };
      }
      const visible = shown(loc, all);
      if (visible.length === 0) {
        const first = all[0]!;
        return {
          matched: all.length,
          visible: 0,
          hidden: {
            element: describe(first.element),
            reason:
              adapter.hiddenReason(first.element, first.context) ?? "hidden",
          },
        };
      }
      const chosen = pick(loc, visible);
      if (!chosen) return { matched: all.length, visible: visible.length };
      const { element, context } = chosen;
      try {
        if (typeof element.scrollIntoView === "function")
          element.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: "instant",
          });
      } catch {
        // A XUL element may not support scrolling.
      }
      const target = adapter.target(element, context, { describe });
      return {
        matched: all.length,
        visible: visible.length,
        target: {
          ...target,
          element: describe(element),
        },
      };
    },
  };
}

export function installLocator(
  shared: typeof installSharedLocator,
  helpers: SharedHelpers,
): Locator {
  const INTERACTIVE =
    "button,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=checkbox],[role=switch],[role=radio],[role=combobox],[role=treeitem],[role=row],a,input,textarea,select,summary,.menu-item,.clickable-icon,.suggestion-item,.tree-item-self,.nav-file-title,.workspace-tab-header,[aria-label],[tabindex]";
  const LISTED = `${INTERACTIVE},[role=heading],h1,h2,h3,h4,[role=dialog],.modal,.menu,.notice`;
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
  const locator = shared<Element>(
    {
      listed: LISTED,
      roots(loc) {
        const l = typeof loc === "string" ? { sel: loc } : loc;
        if (!l.within)
          return [{ root: document, context: document.documentElement }];
        return [...document.querySelectorAll(l.within)]
          .filter(isVisible)
          .map((root) => ({ root, context: document.documentElement }));
      },
      isVisible: (element) => isVisible(element),
      hiddenReason: (element) => hiddenReason(element),
      target(element, _context, { describe }) {
        const r = element.getBoundingClientRect();
        const x = Math.round(r.left + r.width / 2);
        const y = Math.round(r.top + r.height / 2);
        const hit = element.ownerDocument.elementFromPoint(x, y);
        return {
          x,
          y,
          covering:
            hit && (hit === element || element.contains(hit))
              ? null
              : describe(hit),
        };
      },
    },
    helpers,
  );
  return {
    find: (loc) => locator.find(loc),
    probe: (loc) => locator.probe(loc),
    snapshot(within) {
      const scope = within ? document.querySelector(within) : document;
      if (!scope) return [];
      return [...scope.querySelectorAll(LISTED)]
        .filter(isVisible)
        .slice(0, 300)
        .map((e) => ({
          role: locator.roleOf(e) ?? locator.kind(e),
          name: locator.nameOf(e).slice(0, 80),
          element: locator.describe(e),
          leaf: e.closest("[data-type]")?.getAttribute("data-type") ?? null,
        }));
    },
  };
}

export const LOCATOR_SOURCE = `globalThis.__walkLocator ??= (() => {
  const elementKind = ${elementKind.toString()};
  const isPasswordField = ${isPasswordField.toString()};
  const takesText = ${takesText.toString()};
  const nameText = ${nameText.toString()};
  const menuAncestorsOpen = ${menuAncestorsOpen.toString()};
  const helpers = { elementKind, isPasswordField, takesText, nameText, menuAncestorsOpen };
  const shared = ${installSharedLocator.toString()};
  const install = ${installLocator.toString()};
  return install(shared, helpers);
})();`;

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
  if (facts.target.outsideScreen)
    throw new WalkError(
      "hidden",
      `Not visible: ${shown} (${facts.target.element}: ${facts.target.outsideScreen})`,
    );
  return { x: facts.target.x, y: facts.target.y };
}
