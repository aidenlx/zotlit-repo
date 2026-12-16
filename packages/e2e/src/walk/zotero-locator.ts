import type { Loc, LocFacts, SnapshotRow } from "./locator.ts";
import { installSharedLocator } from "./locator.ts";

interface ZoteroWindowLike extends Window {
  mozInnerScreenX?: number;
  mozInnerScreenY?: number;
  docShell?: { treeOwner?: unknown };
}

interface ZoteroWmEnumerator {
  hasMoreElements(): boolean;
  getNext(): ZoteroWindowLike;
}

interface ZoteroHost {
  Zotero?: { getMainWindow?: () => ZoteroWindowLike | null };
  Services: {
    wm: { getEnumerator(type: string | null): ZoteroWmEnumerator };
    appinfo: { processID: number };
  };
  Ci: {
    nsIWebBrowserChrome: { CHROME_MODAL: number };
    nsIInterfaceRequestor: unknown;
    nsIAppWindow: unknown;
  };
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ZoteroWindowInfo {
  title: string;
  href: string;
  screenX: number;
  screenY: number;
  outerWidth: number;
  outerHeight: number;
  pid: number;
}

export interface ZoteroTarget {
  element: string;
  x: number;
  y: number;
  covering: string | null;
  window: ZoteroWindowInfo;
}

export interface ZoteroLocFacts extends LocFacts {
  target?: ZoteroTarget;
}

export interface ZoteroLocator {
  probe(loc: Loc): ZoteroLocFacts;
  snapshot(within?: string): { window: string; rows: SnapshotRow[] }[];
}

export function screenPoint(origin: Point, rect: Rect, dpr = 1): Point {
  return {
    x: Math.round((origin.x + rect.left + rect.width / 2) * dpr),
    y: Math.round((origin.y + rect.top + rect.height / 2) * dpr),
  };
}

export function installZoteroLocator(
  shared: typeof installSharedLocator,
  computePoint: (origin: Point, rect: Rect, dpr: number) => Point,
  host: ZoteroHost,
): ZoteroLocator {
  const LISTED =
    "button,toolbarbutton,menuitem,menuitemcheckbox,menuitemradio,tab,option,checkbox,radio,switch,combobox,textbox,textarea,input,select,a,summary,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=checkbox],[role=switch],[role=radio],[role=combobox],[role=textbox],[role=searchbox],[role=link],[role=treeitem],[role=row],[role=heading],[role=dialog],[contenteditable=true],h1,h2,h3,h4,.btn";
  const extraRoles = {
    toolbarbutton: "button",
    textbox: "textbox",
    "search-textbox": "textbox",
    menuitem: "menuitem",
    menuitemcheckbox: "menuitemcheckbox",
    menuitemradio: "menuitemradio",
    tab: "tab",
    checkbox: "checkbox",
    radio: "radio",
    richlistitem: "option",
    listitem: "option",
    treeitem: "option",
  };
  interface FramePart {
    element: Element;
    doc: Document;
    view: Window;
    origin: Point;
  }
  interface Context {
    win: ZoteroWindowLike;
    doc: Document;
    view: ZoteroWindowLike;
    path: string;
    frameChain: FramePart[];
    origin: Point;
    dpr: number;
    clip: { left: number; top: number; right: number; bottom: number };
    frameHidden: string | null;
    isMain: boolean;
    modal: boolean;
    title: string;
  }
  interface AddContextInput {
    win: ZoteroWindowLike;
    doc: Document;
    path: string;
    frameChain: FramePart[];
    clip: Context["clip"];
    frameHidden: string | null;
    isMain: boolean;
    modal: boolean;
    title: string;
  }
  const intersect = (
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number },
  ) => ({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  });
  const styleHidden = (view: Window, e: Element): string | null => {
    let style: CSSStyleDeclaration;
    try {
      style = view.getComputedStyle(e);
    } catch {
      return "hidden";
    }
    if (style.display === "none") return "display: none";
    if (style.visibility === "hidden" || style.visibility === "collapse")
      return `visibility: ${style.visibility}`;
    if (style.opacity === "0") return "opacity: 0";
    return null;
  };
  const isModalWindow = (win: ZoteroWindowLike): boolean => {
    try {
      const treeOwner = win.docShell?.treeOwner;
      if (!treeOwner) return false;
      const app = (
        treeOwner as {
          QueryInterface(type: unknown): {
            getInterface(type: unknown): { chromeFlags?: number };
          };
        }
      )
        .QueryInterface(host.Ci.nsIInterfaceRequestor)
        .getInterface(host.Ci.nsIAppWindow);
      return (
        ((app.chromeFlags ?? 0) & host.Ci.nsIWebBrowserChrome.CHROME_MODAL) !==
        0
      );
    } catch {
      return false;
    }
  };
  const contexts = (): Context[] => {
    const out: Context[] = [];
    const mainWin = host.Zotero?.getMainWindow?.() ?? null;
    const add = (input: AddContextInput) => {
      const {
        win,
        doc,
        path,
        frameChain,
        clip,
        frameHidden,
        isMain,
        modal,
        title,
      } = input;
      const view = (doc.defaultView ?? win) as ZoteroWindowLike;
      const ox =
        typeof view.mozInnerScreenX === "number"
          ? view.mozInnerScreenX
          : view.screenX;
      const oy =
        typeof view.mozInnerScreenY === "number"
          ? view.mozInnerScreenY
          : view.screenY;
      const origin = { x: ox, y: oy };
      const ctx: Context = {
        win,
        doc,
        view,
        path,
        frameChain,
        origin,
        dpr: view.devicePixelRatio > 0 ? view.devicePixelRatio : 1,
        clip,
        frameHidden,
        isMain,
        modal,
        title,
      };
      out.push(ctx);
      const frames = [...doc.querySelectorAll("browser,iframe,frame")];
      for (const frame of frames) {
        let childDoc: Document | null = null;
        let childWin: ZoteroWindowLike | null = null;
        try {
          const adapter = frame as Element & {
            contentDocument?: Document | null;
            contentWindow?: ZoteroWindowLike | null;
          };
          childDoc = adapter.contentDocument ?? null;
          childWin = adapter.contentWindow ?? null;
        } catch {
          continue;
        }
        if (!childDoc || !childWin) continue;
        const styleReason = styleHidden(view, frame);
        const r = frame.getBoundingClientRect();
        const frameClip = {
          left: origin.x + r.left,
          top: origin.y + r.top,
          right: origin.x + r.left + r.width,
          bottom: origin.y + r.top + r.height,
        };
        const nextClip = intersect(clip, frameClip);
        const hidden =
          frameHidden ??
          styleReason ??
          (r.width <= 0 || r.height <= 0
            ? `size ${r.width}x${r.height}`
            : null);
        const className =
          typeof frame.className === "string" ? frame.className.trim() : "";
        const name =
          frame.tagName.toLowerCase() +
          (frame.id ? `#${frame.id}` : "") +
          (className ? `.${className.split(/\s+/)[0]}` : "");
        add({
          win,
          doc: childDoc,
          path: path ? `${path} > ${name}` : name,
          frameChain: [...frameChain, { element: frame, doc, view, origin }],
          clip: nextClip,
          frameHidden: hidden,
          isMain,
          modal,
          title,
        });
      }
    };
    const e = host.Services.wm.getEnumerator(null);
    while (e.hasMoreElements()) {
      const win = e.getNext();
      const winDoc = win.document;
      if (winDoc.documentElement === null) continue;
      const href = win.location?.href ?? "";
      if (href === "") continue;
      const title = winDoc.title || href;
      const isMain = win === mainWin;
      const width = win.innerWidth;
      const height = win.innerHeight;
      const ox =
        typeof win.mozInnerScreenX === "number"
          ? win.mozInnerScreenX
          : win.screenX;
      const oy =
        typeof win.mozInnerScreenY === "number"
          ? win.mozInnerScreenY
          : win.screenY;
      add({
        win,
        doc: winDoc,
        path: "",
        frameChain: [],
        clip: { left: ox, top: oy, right: ox + width, bottom: oy + height },
        frameHidden: null,
        isMain,
        modal: !isMain && isModalWindow(win),
        title,
      });
    }
    return out;
  };
  const hiddenReason = (e: Element, ctx: Context): string | null => {
    if (ctx.frameHidden) return ctx.frameHidden;
    for (let n: Element | null = e; n; n = n.parentElement) {
      const reason = styleHidden(ctx.view, n);
      if (reason) return reason;
    }
    if (
      "checkVisibility" in e &&
      !(
        e as Element & {
          checkVisibility(options?: {
            checkOpacity?: boolean;
            checkVisibilityCSS?: boolean;
          }): boolean;
        }
      ).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return "an ancestor hides it";
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return `size ${r.width}x${r.height}`;
    const screenRect = {
      left: ctx.origin.x + r.left,
      top: ctx.origin.y + r.top,
      right: ctx.origin.x + r.left + r.width,
      bottom: ctx.origin.y + r.top + r.height,
    };
    if (
      screenRect.right <= ctx.clip.left ||
      screenRect.bottom <= ctx.clip.top ||
      screenRect.left >= ctx.clip.right ||
      screenRect.top >= ctx.clip.bottom
    )
      return "outside the visible window or frame";
    return null;
  };
  const isVisible = (e: Element, ctx: Context) => hiddenReason(e, ctx) === null;
  const shadowOf = (node: Element): ShadowRoot | null => {
    const shadow = node as Element & {
      openOrClosedShadowRoot?: ShadowRoot | null;
      shadowRoot?: ShadowRoot | null;
    };
    return shadow.openOrClosedShadowRoot ?? shadow.shadowRoot ?? null;
  };
  const rootsOf = (doc: Document): ParentNode[] => {
    const roots: ParentNode[] = [doc];
    const queue: ParentNode[] = [doc];
    while (queue.length > 0) {
      const root = queue.shift()!;
      for (const node of root.querySelectorAll("*")) {
        const shadow = shadowOf(node);
        if (shadow && !roots.includes(shadow)) {
          roots.push(shadow);
          queue.push(shadow);
        }
      }
    }
    return roots;
  };
  const shadowHost = (node: Node): Element | null => {
    const root = node.getRootNode();
    if (root.nodeType !== 11) return null;
    const fragment = root as ShadowRoot;
    return fragment.host ?? null;
  };
  const deepContains = (ancestor: Element, node: Element): boolean => {
    let current: Node | null = node;
    while (current) {
      if (current === ancestor) return true;
      current = current.parentNode ?? shadowHost(current);
    }
    return false;
  };
  const composedClosest = (e: Element, within: string): boolean => {
    let current: Element | null = e;
    while (current) {
      if (current.closest(within)) return true;
      current = shadowHost(current);
    }
    return false;
  };
  const withinMatches = (e: Element, ctx: Context, within: string) => {
    if (composedClosest(e, within)) return true;
    return ctx.frameChain.some((part) => composedClosest(part.element, within));
  };
  const windowInfo = (ctx: Context): ZoteroWindowInfo => ({
    title: ctx.win.document.title || ctx.win.location?.href || ctx.title,
    href: ctx.win.location?.href ?? "",
    screenX: ctx.win.screenX,
    screenY: ctx.win.screenY,
    outerWidth: ctx.win.outerWidth,
    outerHeight: ctx.win.outerHeight,
    pid: host.Services.appinfo.processID,
  });
  const windowOverlap = (input: {
    ctx: Context;
    cssX: number;
    cssY: number;
    allContexts: Context[];
  }): string | null => {
    const { ctx, cssX, cssY, allContexts } = input;
    const seen = new Set<Window>();
    for (const other of allContexts) {
      if (other.win === ctx.win || seen.has(other.win)) continue;
      seen.add(other.win);
      if (other.isMain || !other.modal) continue;
      const w = other.win;
      if (w.innerWidth <= 0 || w.innerHeight <= 0) continue;
      if (ctx.isMain) return `<window role="dialog" name="${other.title}">`;
      const x = w.screenX;
      const y = w.screenY;
      if (
        cssX >= x &&
        cssX <= x + w.outerWidth &&
        cssY >= y &&
        cssY <= y + w.outerHeight
      )
        return `<window role="dialog" name="${other.title}">`;
    }
    return null;
  };
  const frameCovering = (input: {
    ctx: Context;
    cssX: number;
    cssY: number;
    describeElement: (element: Element | null) => string;
  }): string | null => {
    const { ctx, cssX, cssY, describeElement } = input;
    for (const part of ctx.frameChain) {
      const localX = cssX - part.origin.x;
      const localY = cssY - part.origin.y;
      let hit: Element | null = null;
      try {
        hit = part.doc.elementFromPoint(localX, localY);
      } catch {
        hit = null;
      }
      if (
        hit &&
        !(
          hit === part.element ||
          deepContains(hit, part.element) ||
          deepContains(part.element, hit)
        )
      )
        return describeElement(hit);
    }
    return null;
  };
  const locator = shared<Context>({
    listed: LISTED,
    extraRoles,
    xulLabels: true,
    roots() {
      return contexts().flatMap((context) =>
        rootsOf(context.doc).map((root) => ({ root, context })),
      );
    },
    withinMatches: (element, context, within) =>
      withinMatches(element, context, within),
    isVisible: (element, context) => isVisible(element, context),
    hiddenReason: (element, context) => hiddenReason(element, context),
    target(element, ctx, { describe }) {
      const r = element.getBoundingClientRect();
      const rawX = ctx.origin.x + r.left + r.width / 2;
      const rawY = ctx.origin.y + r.top + r.height / 2;
      const point = computePoint(ctx.origin, r, ctx.dpr);
      let covering: string | null = null;
      let hit: Element | null = null;
      try {
        hit = ctx.doc.elementFromPoint(
          r.left + r.width / 2,
          r.top + r.height / 2,
        );
      } catch {
        hit = null;
      }
      if (!(
        hit &&
        (hit === element ||
          deepContains(element, hit) ||
          deepContains(hit, element))
      ))
        covering = describe(hit);
      if (covering === null)
        covering = frameCovering({
          ctx,
          cssX: rawX,
          cssY: rawY,
          describeElement: describe,
        });
      if (covering === null)
        covering = windowOverlap({
          ctx,
          cssX: rawX,
          cssY: rawY,
          allContexts: contexts(),
        });
      return {
        x: point.x,
        y: point.y,
        covering,
        window: windowInfo(ctx),
      };
    },
  });
  return {
    probe(loc) {
      return locator.probe(loc) as ZoteroLocFacts;
    },
    snapshot(within) {
      const grouped = new Map<
        string,
        { window: string; rows: SnapshotRow[] }
      >();
      for (const { element, context: ctx } of locator.collect(
        locator.listed,
        within,
      )) {
        const key = `${ctx.win.location?.href ?? ""}\u0000${ctx.title}`;
        let group = grouped.get(key);
        if (!group) {
          group = {
            window: `${ctx.isMain ? "main" : "dialog"} "${ctx.title}"`,
            rows: [],
          };
          grouped.set(key, group);
        }
        if (group.rows.length >= 300) continue;
        if (!isVisible(element, ctx)) continue;
        const name = locator.nameOf(element).slice(0, 80);
        if (name === "") continue;
        group.rows.push({
          role: locator.roleOf(element) ?? element.tagName.toLowerCase(),
          name,
          element: locator.describe(element),
          leaf: ctx.path === "" ? null : ctx.path,
        });
      }
      return [...grouped.values()];
    },
  };
}

export const ZOTERO_LOCATOR_SOURCE = `globalThis.__walkZoteroLocator ??= (() => {
  const screenPoint = ${screenPoint.toString()};
  const shared = ${installSharedLocator.toString()};
  const install = ${installZoteroLocator.toString()};
  return install(shared, screenPoint, { Zotero, Services, Ci });
})();`;
