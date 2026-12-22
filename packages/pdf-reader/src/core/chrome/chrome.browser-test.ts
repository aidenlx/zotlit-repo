import type {
  NavigateOutcome,
  PdfEngine,
  PdfReader,
  ReaderState,
  WatchedSource,
} from "#/core/index.ts";

import { PdfLoadError } from "#/core/index.ts";
import {
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  nextEvent,
  part,
  stateWhere,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface ChromeReport {
  readonly password: {
    readonly asked: Pick<ReaderState, "status" | "passwordRetry">;
    readonly promptShown: boolean;
    readonly focused: boolean;
    readonly wrong: Pick<ReaderState, "status" | "passwordRetry">;
    readonly right: Pick<ReaderState, "status" | "pageCount">;
    readonly promptGone: boolean;
    readonly reloadStatuses: readonly string[];
    readonly cancelled: Pick<ReaderState, "status" | "failure">;
    readonly cancelledReady: null | "document";
    readonly cancelledNavigate: NavigateOutcome;
    readonly cancelledRender: null | "page";
    readonly reloadAfterCancel: Pick<ReaderState, "status" | "passwordRetry">;
  };
  readonly large: {
    readonly refused: Pick<ReaderState, "status" | "failure">;
    readonly loaded: Pick<ReaderState, "status" | "pageCount">;
    readonly cardGone: boolean;
    readonly reloadStatuses: readonly string[];
    readonly picks: readonly boolean[];
  };
  readonly changed: {
    readonly reason: string | undefined;
    readonly reopened: boolean;
  };
}

function submit(reader: PdfReader, value: string): void {
  part<HTMLInputElement>(reader, "password-input").value = value;
  part<HTMLButtonElement>(reader, "password-open").click();
}
async function password(engine: PdfEngine): Promise<ChromeReport["password"]> {
  const source = fixtureSource("pdf-reader/password.pdf");
  using mounted = mountFixture(engine, { source });
  const { reader } = mounted;
  const asked = await within(
    "the password prompt",
    stateWhere(reader, ({ status }) => status === "password"),
  );
  await until(
    "the prompt",
    () => reader.root.querySelector("[data-zpr-part='password']") !== null,
  );
  await frame();
  const promptShown =
    reader.root.querySelector("[data-zpr-part='password']") !== null;
  const focused = document.activeElement === part(reader, "password-input");
  submit(reader, "not the password");
  const wrong = await within(
    "the second prompt",
    stateWhere(
      reader,
      ({ status, passwordRetry }) => status === "password" && passwordRetry,
    ),
  );
  submit(reader, "zotlit");
  const right = await within(
    "the opened document",
    stateWhere(reader, ({ status }) => status === "ready"),
  );
  await frame();
  const promptGone =
    reader.root.querySelector("[data-zpr-part='password']") === null;
  const statuses: string[] = [];
  reader.state.subscribe(({ status }) => {
    if (statuses.at(-1) !== status) statuses.push(status);
  });
  const reloaded = nextEvent(reader, "ready");
  source.change();
  await within("the reload", reloaded);

  const otherSource = fixtureSource("pdf-reader/password.pdf");
  using other = mountFixture(engine, { source: otherSource });
  await within(
    "the other prompt",
    stateWhere(other.reader, ({ status }) => status === "password"),
  );
  await until(
    "the other prompt's buttons",
    () =>
      other.reader.root.querySelector("[data-zpr-part='password-cancel']") !==
      null,
  );
  submit(other.reader, "not the password");
  await within(
    "the other retry prompt",
    stateWhere(
      other.reader,
      ({ status, passwordRetry }) => status === "password" && passwordRetry,
    ),
  );
  await until(
    "the other retry prompt's buttons",
    () =>
      other.reader.root.querySelector("[data-zpr-part='password-cancel']") !==
      null,
  );
  const ready = other.reader.whenReady();
  const navigated = other.reader.navigate("#page=1");
  const rendered = other.reader.whenRendered(0);
  part<HTMLButtonElement>(other.reader, "password-cancel").click();
  const cancelled = other.reader.state.get();
  const cancelledReady = (await within("whenReady", ready)) ? "document" : null;
  const cancelledNavigate = await within("navigate", navigated);
  const cancelledRender = (await within("whenRendered", rendered))
    ? "page"
    : null;
  otherSource.change();
  const reloadAfterCancel = await within(
    "the prompt after the reload",
    stateWhere(other.reader, ({ status }) => status === "password"),
  );
  await until(
    "the prompt after the reload",
    () =>
      other.reader.root.querySelector("[data-zpr-part='password-message']") !==
      null,
  );
  return {
    asked: { status: asked.status, passwordRetry: asked.passwordRetry },
    promptShown,
    focused,
    wrong: { status: wrong.status, passwordRetry: wrong.passwordRetry },
    right: { status: right.status, pageCount: right.pageCount },
    promptGone,
    reloadStatuses: statuses,
    cancelled: { status: cancelled.status, failure: cancelled.failure },
    cancelledReady,
    cancelledNavigate,
    cancelledRender,
    reloadAfterCancel: {
      status: reloadAfterCancel.status,
      passwordRetry: reloadAfterCancel.passwordRetry,
    },
  };
}
async function large(engine: PdfEngine): Promise<ChromeReport["large"]> {
  const inner = fixtureSource("pdf-reader/navigation.pdf");
  const picks: boolean[] = [];
  const source: WatchedSource = {
    key: inner.key,
    name: inner.name,
    read: (signal) => inner.read(signal),
    watch: (onChange) => inner.watch?.(onChange) ?? (() => {}),
    pick: async (_signal, options) => {
      picks.push(options.large);
      if (!options.large) throw PdfLoadError.make({ reason: "too-large" });
      return inner;
    },
  };
  using mounted = mountFixture(engine, { source });
  const { reader } = mounted;
  const refused = await within(
    "the too-large card",
    stateWhere(reader, ({ status }) => status === "failed"),
  );
  const card = () =>
    reader.root.querySelector(
      "[data-zpr-part='error'][data-reason='too-large']",
    );
  await until("the too-large card", () => card() !== null);
  const button = part<HTMLButtonElement>(reader, "load-anyway");
  button.click();
  const loaded = await within(
    "the load after Load anyway",
    stateWhere(reader, ({ status }) => status === "ready"),
  );
  await until("the card goes", () => card() === null);
  const reloadStatuses: string[] = [];
  const off = reader.state.subscribe((state, previous) => {
    if (state.status !== previous.status) reloadStatuses.push(state.status);
  });
  inner.change();
  await within(
    "the reload",
    stateWhere(
      reader,
      ({ status }) => status === "ready" && reloadStatuses.length > 0,
    ),
  );
  off();
  return {
    refused: { status: refused.status, failure: refused.failure },
    loaded: { status: loaded.status, pageCount: loaded.pageCount },
    cardGone: card() === null,
    reloadStatuses,
    picks,
  };
}
async function changed(engine: PdfEngine): Promise<ChromeReport["changed"]> {
  const inner = fixtureSource("pdf-reader/navigation.pdf");
  const moved = new Set<(reason: "changed") => void>();
  using mounted = mountFixture(engine, {
    source: {
      ...inner,
      watch: (notify: (reason?: "changed") => void) => {
        moved.add(notify);
        return () => moved.delete(notify);
      },
    },
  });
  const { reader } = mounted;
  await within("open", reader.whenReady());
  for (const notify of moved) notify("changed");
  const reason = reader.state.get().failure?.reason;
  await until(
    "Open again",
    () => reader.root.querySelector("[data-zpr-part='open-again']") !== null,
  );
  part<HTMLButtonElement>(reader, "open-again").click();
  const reopened = await within("reopen", reader.whenReady());
  return { reason, reopened: reopened !== null };
}
export async function run(): Promise<ChromeReport> {
  installStyles();
  using engine = testEngine();
  return {
    password: await password(engine),
    large: await large(engine),
    changed: await changed(engine),
  };
}
