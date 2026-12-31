import type { ReaderZoom } from "#/core/index.ts";
import type { Mounted } from "#test/reader.ts";

import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  installStyles,
  mountFixture,
  part,
  stateWhere,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface DisplayReport {
  readonly keys: {
    /** What the arrow key reaches, and the zoom that Enter sets there. */
    readonly reached: string | null | undefined;
    readonly zoom: ReaderZoom;
    readonly pressed: readonly (string | null)[];
    readonly open: boolean;
  };
  readonly goneWithTheReader: boolean;
  readonly phone: {
    readonly inSheet: boolean;
    readonly themed: readonly boolean[];
    readonly closed: boolean;
  };
  readonly reports: number;
}

const panel = () =>
  document.querySelector<HTMLElement>("[data-zpr-part='display-panel']");

const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    ({ ariaLabel, textContent }) => ariaLabel === name || textContent === name,
  )!;

const pressed = () =>
  [...panel()!.querySelectorAll("[data-pressed]")].map(
    ({ textContent }) => textContent,
  );

function key(name: string): void {
  const event = { key: name, bubbles: true, cancelable: true };
  const target = document.activeElement!;
  if (target.dispatchEvent(new KeyboardEvent("keydown", event)))
    if (name === "Enter") (target as HTMLElement).click();
  target.dispatchEvent(new KeyboardEvent("keyup", event));
}

async function openDisplay({ reader }: Mounted): Promise<void> {
  await within("open", reader.whenReady());
  part(reader, "display").click();
  await until("the panel", () => panel() !== null);
}

export async function run(): Promise<DisplayReport> {
  installStyles();
  using engine = testEngine();
  const source = fixtureSource("pdf-reader/chrome.pdf");

  const wide = mountFixture(engine, { source });
  await openDisplay(wide);
  button("Fit width").focus();
  key("ArrowRight");
  await until(
    "the next choice",
    () => document.activeElement !== button("Fit width"),
  );
  const reached = document.activeElement?.textContent;
  key("Enter");
  const { zoom } = await within(
    "the zoom",
    stateWhere(wide.reader, (state) => state.zoom !== "page-width"),
  );
  await until("the pressed fit", () => pressed().includes("Whole page"));
  const keys = { reached, zoom, pressed: pressed(), open: panel() !== null };
  wide[Symbol.dispose]();
  const goneWithTheReader = panel() === null;

  using phone = mountFixture(engine, {
    source,
    host: Object.assign(testHost(), {
      platform: { phone: true, touchScreen: true },
    }),
  });
  await openDisplay(phone);
  const before = phone.reader.state.get().themed;
  const inSheet = panel()!.closest("[role='dialog']") !== panel();
  panel()!.querySelector<HTMLElement>("[role='switch'] input")!.click();
  const { themed } = await within(
    "the theme",
    stateWhere(phone.reader, (state) => state.themed !== before),
  );
  button("Close").click();
  await until("the panel goes", () => panel() === null);
  return {
    keys,
    goneWithTheReader,
    phone: { inSheet, themed: [before, themed], closed: panel() === null },
    reports: wide.host.reports.length + phone.host.reports.length,
  };
}
