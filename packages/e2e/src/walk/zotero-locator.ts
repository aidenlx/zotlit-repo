import type { Loc, LocFacts, SharedHelpers, SnapshotRow } from "./locator.ts";
import {
  elementKind,
  installSharedLocator,
  isPasswordField,
  menuAncestorsOpen,
  nameText,
  takesText,
} from "./locator.ts";

interface ZoteroWindowLike extends Window {
  mozInnerScreenX?: number;
  mozInnerScreenY?: number;
  docShell?: { treeOwner?: unknown; outerWindowID?: number };
}

interface ZoteroWmEnumerator {
  hasMoreElements(): boolean;
  getNext(): ZoteroWindowLike;
}

interface ZoteroHost {
  computePoint: (origin: Point, rect: Rect, dpr: number) => Point;
  pointOnScreen: typeof pointOnScreen;
  windowKey: typeof windowKey;
  chooseWindowEntry: typeof chooseWindowEntry;
  screen: { width: number; height: number };
  Zotero?: { getMainWindow?: () => ZoteroWindowLike | null };
  Services: {
    wm: { getEnumerator(type: string | null): ZoteroWmEnumerator };
    appinfo: { processID: number };
    focus?: { activeWindow?: ZoteroWindowLike | null };
  };
  Ci: {
    nsIWebBrowserChrome: { CHROME_MODAL: number };
    nsIInterfaceRequestor: unknown;
    nsIAppWindow: unknown;
  };
  Components: {
    classes: Record<string, { createInstance(type: unknown): unknown }>;
    interfaces: Record<string, unknown>;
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
  windowId?: number;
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
  windows?: string[];
}

export interface ZoteroFieldState {
  readable: boolean;
  kind: string;
  password: boolean;
  takesText: boolean;
  element: string;
}

export interface ZoteroFocus {
  window: ZoteroWindowInfo;
  field: ZoteroFieldState;
  committed?: boolean;
  contains?: boolean;
  windows?: string[];
}

export interface ZoteroLocator {
  probe(loc: Loc): ZoteroLocFacts;
  snapshot(within?: string): { window: string; rows: SnapshotRow[] }[];
  focus(
    preferred?: Partial<ZoteroWindowInfo> | null,
    known?: readonly string[] | null,
  ): ZoteroFocus;
  inputText(
    preferred: Partial<ZoteroWindowInfo> | null,
    text: string,
    known?: readonly string[] | null,
  ): ZoteroFocus;
}

export function screenPoint(origin: Point, rect: Rect, dpr = 1): Point {
  return {
    x: Math.round((origin.x + rect.left + rect.width / 2) * dpr),
    y: Math.round((origin.y + rect.top + rect.height / 2) * dpr),
  };
}

export function pointOnScreen(
  point: Point,
  screen: { width: number; height: number },
): boolean {
  return (
    point.x >= 0 &&
    point.y >= 0 &&
    point.x < screen.width &&
    point.y < screen.height
  );
}

export interface WindowChoiceEntry {
  facts: ZoteroWindowInfo;
  key: string;
  isMain: boolean;
  modal: boolean;
  active: boolean;
  focused: boolean;
  /** Opens by itself and takes no input, such as Zotero's progress window. */
  alert: boolean;
}

export function windowKey(info: ZoteroWindowInfo): string {
  if (info.windowId !== undefined) return `id:${info.windowId}`;
  return `${info.href}\u0000${info.title}\u0000${info.screenX}\u0000${info.screenY}\u0000${info.outerWidth}\u0000${info.outerHeight}`;
}

/** `windows` are in the order in which Zotero opened them. */
export function chooseWindowEntry<T extends WindowChoiceEntry>(
  windows: readonly T[],
  {
    last,
    known,
  }: {
    last?: Partial<ZoteroWindowInfo> | null;
    known?: readonly string[] | null;
  },
): T | undefined {
  const entries = windows.filter((entry) => !entry.alert);
  const dialog = entries.findLast((entry) => entry.modal);
  if (dialog) return dialog;
  let base: T | undefined;
  if (last) {
    let bestScore = 0;
    for (const entry of entries) {
      let score = 0;
      if (last.windowId !== undefined && entry.facts.windowId === last.windowId)
        score += 16;
      if (last.href && entry.facts.href === last.href) score += 8;
      if (last.title && entry.facts.title === last.title) score += 4;
      if (
        last.screenX !== undefined &&
        last.screenY !== undefined &&
        entry.facts.screenX === last.screenX &&
        entry.facts.screenY === last.screenY
      )
        score += 2;
      if (
        last.outerWidth !== undefined &&
        last.outerHeight !== undefined &&
        entry.facts.outerWidth === last.outerWidth &&
        entry.facts.outerHeight === last.outerHeight
      )
        score += 1;
      if (score > bestScore) {
        base = entry;
        bestScore = score;
      }
    }
  }
  base ??=
    entries.find((entry) => entry.active) ??
    entries.find((entry) => entry.focused) ??
    entries.find((entry) => !entry.isMain) ??
    entries.find((entry) => entry.isMain) ??
    entries[0];
  if (known != null) {
    const fresh = entries.filter(
      (entry) => entry !== base && !known.includes(entry.key),
    );
    if (fresh.length > 0)
      return (
        fresh.find((entry) => entry.active) ??
        fresh.find((entry) => entry.focused) ??
        fresh.at(-1)
      );
  }
  return base;
}

export function installZoteroLocator(
  shared: typeof installSharedLocator,
  helpers: SharedHelpers,
  host: ZoteroHost,
): ZoteroLocator {
  const computePoint = host.computePoint;
  const LISTED =
    "button,toolbarbutton,menuitem,menuitemcheckbox,menuitemradio,tab,option,checkbox,radio,switch,combobox,textbox,textarea,input,select,a,summary,menu,richlistitem,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=checkbox],[role=switch],[role=radio],[role=combobox],[role=textbox],[role=searchbox],[role=link],[role=treeitem],[role=row],[role=heading],[role=menu],[role=dialog],[contenteditable=true],h1,h2,h3,h4,.btn";
  const extraRoles = {
    toolbarbutton: "button",
    textbox: "textbox",
    "search-textbox": "textbox",
    menu: "menu",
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
  interface WindowEntry extends WindowChoiceEntry {
    win: ZoteroWindowLike;
    doc: Document;
    title: string;
    href: string;
  }
  const windowFacts = (
    win: ZoteroWindowLike,
    titleFallback?: string,
  ): ZoteroWindowInfo => ({
    title: win.document.title || win.location?.href || titleFallback || "",
    href: win.location?.href ?? "",
    screenX: win.screenX,
    screenY: win.screenY,
    outerWidth: win.outerWidth,
    outerHeight: win.outerHeight,
    pid: host.Services.appinfo.processID,
    windowId: win.docShell?.outerWindowID,
  });
  const windowEntries = (): WindowEntry[] => {
    const out: WindowEntry[] = [];
    const mainWin = host.Zotero?.getMainWindow?.() ?? null;
    const activeWin = host.Services.focus?.activeWindow;
    const e = host.Services.wm.getEnumerator(null);
    while (e.hasMoreElements()) {
      const win = e.getNext();
      const winDoc = win.document;
      if (winDoc.documentElement === null) continue;
      const href = win.location?.href ?? "";
      if (href === "") continue;
      const title = winDoc.title || href;
      const isMain = win === mainWin;
      const facts = windowFacts(win, title);
      out.push({
        win,
        doc: winDoc,
        title,
        href,
        isMain,
        modal: !isMain && isModalWindow(win),
        facts,
        key: host.windowKey(facts),
        active: activeWin === win,
        focused: win.document.hasFocus?.() === true,
        alert:
          winDoc.documentElement.getAttribute("windowtype") === "alert:alert",
      });
    }
    return out;
  };
  const contexts = (): Context[] => {
    const out: Context[] = [];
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
    for (const { win, doc: winDoc, title, isMain, modal } of windowEntries()) {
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
        modal,
        title,
      });
    }
    return out;
  };
  const closestMenuPopup = (e: Element): Element | null => {
    let n: Element | null = e;
    while (n) {
      if (helpers.elementKind(n) === "menupopup") return n;
      n = n.parentElement;
    }
    return null;
  };
  const menuStatesOf = (e: Element): (string | null)[] => {
    const states: (string | null)[] = [];
    let n: Element | null = e;
    while (n) {
      if (helpers.elementKind(n) === "menupopup") {
        const popup = n as Element & { state?: string | null };
        states.push(popup.state ?? n.getAttribute("state"));
      }
      n = n.parentElement;
    }
    return states;
  };
  const hiddenReason = (e: Element, ctx: Context): string | null => {
    if (ctx.frameHidden) return ctx.frameHidden;
    const menuStates = menuStatesOf(e);
    if (menuStates.length > 0 && !helpers.menuAncestorsOpen(menuStates))
      return "its menu is closed";
    for (let n: Element | null = e; n; n = n.parentElement) {
      const reason = styleHidden(ctx.view, n);
      if (reason) return reason;
    }
    const popup = closestMenuPopup(e);
    if (
      popup === null &&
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
    if (popup) return null;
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
  interface ActiveField {
    field: Pick<ZoteroFieldState, "readable" | "kind" | "password">;
    element: Element | null;
  }
  const unreadableField = (): ActiveField => ({
    field: { readable: false, kind: "", password: false },
    element: null,
  });
  const activeField = (win: ZoteroWindowLike): ActiveField => {
    try {
      let doc: Document = win.document;
      let active: Element | null = doc.activeElement;
      let guard = 0;
      while (active && guard++ < 50) {
        const shadow = shadowOf(active);
        if (shadow?.activeElement) {
          active = shadow.activeElement;
          continue;
        }
        const kind = helpers.elementKind(active);
        if (kind === "iframe" || kind === "browser" || kind === "frame") {
          const frame = active as Element & {
            contentDocument?: Document | null;
          };
          if (!frame.contentDocument) return unreadableField();
          doc = frame.contentDocument;
          active = doc.activeElement;
          if (!active) return unreadableField();
          continue;
        }
        return {
          field: {
            readable: true,
            kind,
            password: helpers.isPasswordField(active),
          },
          element: active,
        };
      }
      return unreadableField();
    } catch {
      return unreadableField();
    }
  };
  const fieldValue = (element: Element | null): string => {
    if (!element) return "";
    try {
      const value = (element as { value?: unknown }).value;
      if (typeof value === "string") return value;
      const text = (element as { textContent?: string | null }).textContent;
      return text ?? "";
    } catch {
      return "";
    }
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
  const windowInfo = (ctx: Context): ZoteroWindowInfo =>
    windowFacts(ctx.win, ctx.title);
  const windowOverlap = (input: {
    ctx: Context;
    cssX: number;
    cssY: number;
    allContexts: Context[];
  }): string | null => {
    const { ctx, cssX, cssY, allContexts } = input;
    const seen = new Set<Window>();
    let newer = false;
    for (const other of allContexts) {
      if (other.win === ctx.win) newer = true;
      if (other.win === ctx.win || seen.has(other.win)) continue;
      seen.add(other.win);
      if (other.isMain || !other.modal) continue;
      // Of two modal dialogs, the newer one blocks the older one.
      if (ctx.modal && !newer) continue;
      const w = other.win;
      if (w.innerWidth <= 0 || w.innerHeight <= 0) continue;
      if (ctx.isMain || ctx.modal)
        return `<window role="dialog" name="${other.title}">`;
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
  const locator = shared<Context>(
    {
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
        const popup = closestMenuPopup(element);
        const popupState = popup
          ? ((popup as Element & { state?: string | null }).state ??
            popup.getAttribute("state"))
          : null;
        if (popup && popupState === "open") {
          const outer = (
            popup as Element & {
              getOuterScreenRect?: () => {
                left: number;
                top: number;
                width: number;
                height: number;
              };
            }
          ).getOuterScreenRect?.();
          const popRect = popup.getBoundingClientRect();
          let rawX = ctx.origin.x + r.left + r.width / 2;
          let rawY = ctx.origin.y + r.top + r.height / 2;
          if (
            outer &&
            popRect.width > 0 &&
            popRect.height > 0 &&
            (popRect.left !== 0 ||
              popRect.top !== 0 ||
              outer.left !== 0 ||
              outer.top !== 0)
          ) {
            rawX = outer.left + (r.left + r.width / 2 - popRect.left);
            rawY = outer.top + (r.top + r.height / 2 - popRect.top);
          }
          const x = Math.round(rawX * ctx.dpr);
          const y = Math.round(rawY * ctx.dpr);
          const screen = {
            width: host.screen.width * ctx.dpr,
            height: host.screen.height * ctx.dpr,
          };
          return {
            x,
            y,
            covering: null,
            ...(host.pointOnScreen({ x, y }, screen)
              ? {}
              : {
                  outsideScreen: `its point (${x}, ${y}) is outside the screen (${host.screen.width}x${host.screen.height})`,
                }),
            window: windowInfo(ctx),
          };
        }
        const rawX = ctx.origin.x + r.left + r.width / 2;
        const rawY = ctx.origin.y + r.top + r.height / 2;
        const point = computePoint(ctx.origin, r, ctx.dpr);
        const screen = {
          width: host.screen.width * ctx.dpr,
          height: host.screen.height * ctx.dpr,
        };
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
          ...(host.pointOnScreen(point, screen)
            ? {}
            : {
                outsideScreen: `its point (${point.x}, ${point.y}) is outside the screen (${host.screen.width}x${host.screen.height})`,
              }),
          window: windowInfo(ctx),
        };
      },
    },
    helpers,
  );
  const activeFieldState = (active: ActiveField): ZoteroFieldState => ({
    ...active.field,
    takesText: active.element ? helpers.takesText(active.element) : false,
    element: active.element ? locator.describe(active.element) : "nothing",
  });
  return {
    probe(loc) {
      return {
        ...(locator.probe(loc) as ZoteroLocFacts),
        windows: windowEntries().map((entry) => entry.key),
      };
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
          role: locator.roleOf(element) ?? locator.kind(element),
          name,
          element: locator.describe(element),
          leaf: ctx.path === "" ? null : ctx.path,
        });
      }
      return [...grouped.values()];
    },
    focus(preferred, known) {
      const entries = windowEntries();
      const entry = host.chooseWindowEntry(entries, { last: preferred, known });
      if (!entry) throw new Error("No Zotero window");
      const active = activeField(entry.win);
      return {
        window: entry.facts,
        field: activeFieldState(active),
        windows: entries.map((item) => item.key),
      };
    },
    inputText(preferred, text, known) {
      const entries = windowEntries();
      const entry = host.chooseWindowEntry(entries, { last: preferred, known });
      if (!entry) throw new Error("No Zotero window");
      const active = activeField(entry.win);
      const field = activeFieldState(active);
      const windows = entries.map((item) => item.key);
      if (!field.readable || field.password || !field.takesText)
        return {
          window: entry.facts,
          field,
          committed: false,
          contains: false,
          windows,
        };
      try {
        const factory =
          host.Components.classes["@mozilla.org/text-input-processor;1"];
        if (!factory)
          return {
            window: entry.facts,
            field,
            committed: false,
            contains: false,
            windows,
          };
        const processor = factory.createInstance(
          host.Components.interfaces.nsITextInputProcessor,
        ) as {
          beginInputTransactionForTests(window: unknown): boolean;
          commitCompositionWith(text: string): boolean;
        };
        // The field can hold the same text from before, so its value alone proves nothing.
        let arrived = false;
        const onInput = () => {
          arrived = true;
        };
        active.element?.addEventListener("input", onInput, true);
        let committed = false;
        try {
          committed =
            processor.beginInputTransactionForTests(entry.win) &&
            processor.commitCompositionWith(text);
        } finally {
          active.element?.removeEventListener("input", onInput, true);
        }
        // An editable element keeps some spaces as no-break spaces, or drops the last one.
        const spaces = (value: string) => value.replaceAll(/\s+/g, " ").trim();
        const contains =
          committed &&
          arrived &&
          spaces(fieldValue(active.element)).includes(spaces(text));
        return {
          window: entry.facts,
          field,
          committed,
          contains,
          windows,
        };
      } catch {
        return {
          window: entry.facts,
          field,
          committed: false,
          contains: false,
          windows,
        };
      }
    },
  };
}

export const ZOTERO_LOCATOR_SOURCE = `globalThis.__walkZoteroLocator ??= (() => {
  const screenPoint = ${screenPoint.toString()};
  const pointOnScreen = ${pointOnScreen.toString()};
  const windowKey = ${windowKey.toString()};
  const chooseWindowEntry = ${chooseWindowEntry.toString()};
  const elementKind = ${elementKind.toString()};
  const isPasswordField = ${isPasswordField.toString()};
  const takesText = ${takesText.toString()};
  const nameText = ${nameText.toString()};
  const menuAncestorsOpen = ${menuAncestorsOpen.toString()};
  const helpers = { elementKind, isPasswordField, takesText, nameText, menuAncestorsOpen };
  const shared = ${installSharedLocator.toString()};
  const install = ${installZoteroLocator.toString()};
  return install(shared, helpers, {
    computePoint: screenPoint,
    pointOnScreen,
    windowKey,
    chooseWindowEntry,
    screen: { width: screen.width, height: screen.height },
    Zotero,
    Services,
    Ci,
    Components,
  });
})();`;
