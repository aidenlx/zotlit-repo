import type { Answer } from "#ios-reader/bridge.ts";

import type { PdfReader, ReaderHost } from "@zotlit/pdf-reader";
import {
  createPdfEngine,
  englishStrings,
  mountReader,
} from "@zotlit/pdf-reader";
import "@zotlit/pdf-reader/styles.css";

export interface RecordedEvent {
  readonly type: string;
  /** Milliseconds since the page loaded. */
  readonly at: number;
  /** The changed touches, or the pointer, in page coordinates. A touch and a pointer keep their id from the start to the end. */
  readonly points?: readonly {
    readonly id: number;
    readonly x: number;
    readonly y: number;
  }[];
  /** The selected text at a `selectionchange`, or the message of an `error`. */
  readonly text?: string;
}

/** What a callback of `inReader` gets. */
export interface PageContext {
  readonly reader: PdfReader;
  readonly host: ReaderHost;
  /** Every touch, pointer and selection event since the page loaded. */
  readonly events: RecordedEvent[];
}

type Command =
  | { readonly open: string }
  | { readonly source: string; readonly args?: unknown };

const params = new URLSearchParams(location.search);
const events: RecordedEvent[] = [];

function record(event: Omit<RecordedEvent, "at">): void {
  events.push({ at: Math.round(performance.now()), ...event });
}

function recordEvents(): void {
  const listen = (
    types: readonly string[],
    read: (event: Event) => Omit<RecordedEvent, "at" | "type">,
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

function pageHost(name: string): ReaderHost {
  const stored = new Map<string, unknown>();
  return {
    t: (key, vars = {}) =>
      Object.entries(vars).reduce<string>(
        (text, [variable, value]) =>
          text.replaceAll(`{${variable}}`, String(value)),
        englishStrings[key],
      ),
    icon: (element, icon) => {
      element.dataset.icon = icon;
    },
    menu: () => undefined,
    copy: async () => undefined,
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
  const host = pageHost(pdf);
  const reader = mountReader(document.getElementById("reader")!, {
    engine: createPdfEngine({
      idPrefix: "ios",
      fetchData: (kind, filename) =>
        fetchBytes(
          `/pdfjs/${kind === "cmap" ? "cmaps" : "standard_fonts"}/${filename}`,
        ),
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
  return { reader, host, events };
}

async function importCallback(
  source: string,
): Promise<(context: PageContext | null, args: unknown) => unknown> {
  const url = URL.createObjectURL(
    new Blob([`export default ${source}`], { type: "text/javascript" }),
  );
  try {
    const module = (await import(/* @vite-ignore */ url)) as {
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
): Promise<Answer> {
  if ("open" in command) return {};
  try {
    const callback = await importCallback(command.source);
    return { value: await callback(await context, command.args) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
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
      body: JSON.stringify(await answerTo(request, context)),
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
