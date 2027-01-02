import type { MenuItem, PdfReader, ReaderHost } from "@zotlit/pdf-reader";
import { createPdfEngine, englishT, mountReader } from "@zotlit/pdf-reader";
import "@zotlit/pdf-reader/styles.css";
import { TEST_PDFJS_DATA } from "@zotlit/pdf-reader/test/pdfjs-data";
import { plainPopover } from "@zotlit/pdf-reader/test/popover";
import { plainSheet } from "@zotlit/pdf-reader/test/sheet";

export interface RecordedEvent {
  readonly type: string;
  readonly msSinceLoad: number;
  readonly points?: readonly {
    readonly id: number;
    readonly x: number;
    readonly y: number;
  }[];
  readonly text?: string;
}

export interface PageContext {
  readonly reader: PdfReader;
  readonly host: ReaderHost;
  readonly events: RecordedEvent[];
  readonly copied: string[];
  readonly menus: (readonly MenuItem[])[];
}

type Command =
  | { readonly open: string }
  | { readonly source: string; readonly args?: unknown };

const params = new URLSearchParams(location.search);
const events: RecordedEvent[] = [];

function record(event: Omit<RecordedEvent, "msSinceLoad">): void {
  events.push({ msSinceLoad: Math.round(performance.now()), ...event });
}

function recordEvents(): void {
  const listen = (
    types: readonly string[],
    read: (event: Event) => Omit<RecordedEvent, "msSinceLoad" | "type">,
  ) => {
    for (const type of types)
      document.addEventListener(
        type,
        (event) => record({ type, ...read(event) }),
        { capture: true, passive: true },
      );
  };
  listen(["touchstart", "touchmove", "touchend", "touchcancel"], (event) => ({
    points: Array.from((event as TouchEvent).changedTouches, (touch) => ({
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
    })),
  }));
  listen(
    [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "gotpointercapture",
      "lostpointercapture",
      "click",
      "contextmenu",
    ],
    (event) => {
      const { pointerId, clientX, clientY } = event as PointerEvent;
      return { points: [{ id: pointerId, x: clientX, y: clientY }] };
    },
  );
  listen(["selectionchange"], () => ({ text: String(getSelection()) }));
  window.addEventListener("error", ({ message }) =>
    record({ type: "error", text: message }),
  );
  window.addEventListener("unhandledrejection", ({ reason }) =>
    record({ type: "error", text: String(reason) }),
  );
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Safari keeps the height of the window when the keyboard opens, and makes only its visual viewport shorter. */
const lowerEdge: ReaderHost["lowerEdge"] = {
  get: () => {
    const { height, scale } = visualViewport!;
    const keyboard = Math.max(0, Math.round(innerHeight - height * scale));
    return { covered: keyboard, keyboard };
  },
  subscribe: (listener) => {
    let last = lowerEdge.get();
    const changed = () => {
      const previous = last;
      last = lowerEdge.get();
      if (last.keyboard !== previous.keyboard) listener(last, previous);
    };
    visualViewport!.addEventListener("resize", changed);
    return () => visualViewport!.removeEventListener("resize", changed);
  },
};

function pageHost(
  name: string,
  { copied, menus }: Pick<PageContext, "copied" | "menus">,
): ReaderHost {
  const stored = new Map<string, unknown>();
  return {
    platform: { phone: screen.width < 600, touchScreen: true },
    lowerEdge,
    holdBack: () => () => undefined,
    t: englishT,
    dateTime: (iso) => iso,
    icon: (element, icon) => {
      element.dataset.icon = icon;
    },
    menu: (_at, items) => {
      menus.push(items);
    },
    popover: plainPopover,
    sheet: plainSheet,
    findWords: async () =>
      (await import("@zotlit/shared/search-fold")).searchRanges,
    copy: async (text) => {
      copied.push(text);
    },
    ownTextSelection: true,
    link: (subpath) => `[[${name}${subpath}]]`,
    openExternal: () => undefined,
    storage: {
      get: (key) => stored.get(key),
      set: (key, value) => {
        stored.set(key, value);
      },
    },
    report: (error, { phase }) =>
      record({ type: "error", text: `${phase}: ${String(error)}` }),
  };
}

async function openReader(pdf: string): Promise<PageContext> {
  const copied: string[] = [];
  const menus: PageContext["menus"] = [];
  const host = pageHost(pdf, { copied, menus });
  const reader = mountReader(document.getElementById("reader")!, {
    engine: createPdfEngine({
      idPrefix: "ios",
      data: TEST_PDFJS_DATA,
      platform: {
        isIosApp: true,
        isAndroidApp: false,
        isMacOS: true,
        isWin: false,
        isLinux: false,
      },
    }),
    source: {
      key: pdf,
      name: pdf,
      read: () => fetchBytes(`/pdf/${pdf}`),
    },
    host,
    hostContext: null,
    kind: "view",
  });
  if ((await reader.whenReady()) === null)
    throw new Error(
      `The Reader did not open ${pdf}: ${JSON.stringify(reader.state.get().failure)}`,
    );
  await reader.settled();
  return { reader, host, events, copied, menus };
}

async function importCallback(
  source: string,
): Promise<(context: PageContext | null, args: unknown) => unknown> {
  const url = URL.createObjectURL(
    new Blob([`export default ${source}`], { type: "text/javascript" }),
  );
  try {
    const module = (await import(url)) as {
      default: (context: PageContext | null, args: unknown) => unknown;
    };
    return module.default;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function answerTo(
  command: Command,
  context: Promise<PageContext> | null,
): Promise<string> {
  if ("open" in command) return "{}";
  try {
    const callback = await importCallback(command.source);
    return JSON.stringify({
      value: await callback(await context, command.args),
    });
  } catch (error) {
    return JSON.stringify({
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function serve(context: Promise<PageContext> | null): Promise<void> {
  for (;;) {
    const response = await fetch(`/poll/page-${params.get("load")}`);
    if (response.status !== 200) continue;
    const { id, request } = (await response.json()) as {
      id: string;
      request: Command;
    };
    await fetch(`/answer/${id}`, {
      method: "POST",
      body: await answerTo(request, context),
    });
    if ("open" in request) {
      location.assign(request.open);
      return;
    }
  }
}

recordEvents();
const pdf = params.get("pdf");
const context = pdf === null ? null : openReader(pdf);
context?.catch(() => undefined);
await serve(context);
