import type { Mounted } from "#test/reader.ts";
import type { KeymapEventListener, Scope } from "obsidian";

import { bindReaderKeys } from "#/obsidian/keys.ts";
import { namedTool } from "#test/contributions.ts";
import {
  effectsRun,
  fixtureSource,
  installStyles,
  mountFixture,
  part,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface KeysReport {
  readonly arrowRight: {
    readonly onSidebarHandle: {
      readonly pageIndex: number;
      readonly sidebarGrew: boolean;
    };
    readonly onPages: { readonly pageIndex: number };
  };
  readonly altDigits: {
    readonly held: readonly string[];
    readonly reasonAfterEachPress: readonly (string | null)[];
    readonly reasonAfterAnotherKey: string | null;
  };
}

const BLOCKED = "This library is read-only.";

/** Obsidian listens on the window from its start, so before each listener of a reader. */
function scopeOfObsidian(): Scope {
  const listeners: KeymapEventListener[] = [];
  window.addEventListener(
    "keydown",
    (event) => {
      Object.defineProperty(event, "targetNode", { value: event.target });
      const context = { modifiers: null, key: event.key, vkey: event.code };
      if (!listeners.some((listener) => listener(event, context) === false))
        return;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true },
  );
  const scope = {
    register: (modifiers, key, listener) => {
      listeners.push(listener);
      return { scope, modifiers: modifiers?.join() ?? null, key };
    },
  } satisfies Partial<Scope> as Scope;
  return scope;
}

function press(init: KeyboardEventInit): void {
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
  );
}

async function withArrows({
  reader,
}: Mounted): Promise<KeysReport["arrowRight"]> {
  reader.set({ zoom: "page-height", sidebar: { open: true } });
  await until(
    "the sidebar",
    () =>
      reader.root.querySelector("[data-zpr-part='sidebar-resizer']") !== null,
  );
  await within("settled", reader.settled());
  const { width } = reader.state.get().sidebar;
  part(reader, "sidebar-resizer").focus();
  press({ key: "ArrowRight" });
  await within("settled after the handle", reader.settled());
  const { pageIndex, sidebar } = reader.state.get();
  part(reader, "scroller").focus();
  press({ key: "ArrowRight" });
  await within("settled after the pages", reader.settled());
  return {
    onSidebarHandle: { pageIndex, sidebarGrew: sidebar.width > width },
    onPages: { pageIndex: reader.state.get().pageIndex },
  };
}

async function withAltDigits({
  reader,
}: Mounted): Promise<KeysReport["altDigits"]> {
  const held: string[] = [];
  reader.contribute(
    "tools",
    ["one", "two", "three"].map((name) =>
      namedTool(name, {
        blocked: name === "three" ? BLOCKED : null,
        held: (inHand) => {
          held.push(`${name} ${inHand ? "taken" : "put down"}`);
        },
      }),
    ),
  );
  await until(
    "the Tools button",
    () => reader.root.querySelector("[data-zpr-part='tools']") !== null,
  );
  // On a Mac, Alt+2 writes another character.
  press({ key: "\u2122", code: "Digit2", altKey: true });
  await until("the tool in the hand", () => held.length === 1);
  const reasonAfter = async (init: KeyboardEventInit) => {
    press(init);
    await effectsRun();
    return (
      reader.root.querySelector(
        "[data-zpr-part='tool-words'][data-kind='reason']",
      )?.textContent ?? null
    );
  };
  await until(
    "the bar of the tools",
    () => reader.root.querySelector("[data-zpr-part='tool-bar']") !== null,
  );
  const reasonAfterEachPress: (string | null)[] = [];
  for (const repeat of [false, false, true, true])
    reasonAfterEachPress.push(
      await reasonAfter({ key: "3", code: "Digit3", altKey: true, repeat }),
    );
  return {
    held,
    reasonAfterEachPress,
    reasonAfterAnotherKey: await reasonAfter({ key: "Shift" }),
  };
}

export async function run(): Promise<KeysReport> {
  installStyles();
  const scope = scopeOfObsidian();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
  });
  bindReaderKeys(scope, () => mounted.reader);
  await within("open", mounted.reader.whenReady());
  return {
    arrowRight: await withArrows(mounted),
    altDigits: await withAltDigits(mounted),
  };
}
