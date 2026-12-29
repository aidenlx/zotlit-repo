import type { LibraryPane } from "#kit/main-windows.ts";
import type { WalCheckpointStatus } from "#notify/freshness.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import { Effect, FiberSet, Layer, Stream } from "effect";

import databaseIcon from "./database.svg?inline";
import type { DatabaseIconState } from "./model.ts";
import {
  databaseIconState,
  databaseStatusMenuModel,
  manualOutcomeMessages,
} from "./model.ts";

import { getLogger } from "#kit/log.ts";
import { MainWindows } from "#kit/main-windows.ts";
import { requireMessage } from "#lib/l10n.ts";
import { WalCheckpoint } from "#notify/freshness.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const logger = getLogger(["zotlit", "zotero", "database-status"]);

const CONTROL_ID = "zotlit-database-status";
const SIDENAV_ID = "zotero-view-item-sidenav";

function docsUrl(path: string): string {
  const prefix = Zotero.locale === "zh-CN" ? "/zh-CN" : "";
  return `https://zotlit.com${prefix}${path}`;
}

const ICON_APPEARANCE = {
  neutral: { stroke: "", tooltip: "zotlit-database-status" },
  off: {
    stroke: "var(--accent-gold)",
    tooltip: "zotlit-database-status-icon-off",
  },
  failed: {
    stroke: "var(--accent-red)",
    tooltip: "zotlit-database-status-icon-failed",
  },
} as const satisfies Record<
  DatabaseIconState,
  { stroke: string; tooltip: FluentMessageId }
>;

function menuItem(
  document: Document,
  label: string,
  disabled = false,
): Element {
  const item = document.createXULElement("menuitem");
  item.setAttribute("label", label);
  if (disabled) item.setAttribute("disabled", "true");
  return item;
}

const showWriteOutcome = Effect.fnUntraced(function* (window: Window) {
  const checkpoint = yield* WalCheckpoint;
  const progress = new Zotero.ProgressWindow({ window });
  const running = yield* Effect.promise(() =>
    requireMessage("zotlit-database-write-running-title"),
  );
  progress.changeHeadline(running);
  progress.show();

  const outcome = yield* checkpoint.writeNow;
  if (outcome === "unavailable") {
    logger.warn("manual wal checkpoint became unavailable");
  }
  const copy = manualOutcomeMessages(
    outcome === "unavailable" ? "failed" : outcome,
  );
  const failed = outcome === "failed" || outcome === "unavailable";
  const [title, message] = yield* Effect.promise(() =>
    Promise.all([
      requireMessage(copy.title),
      requireMessage(
        copy.message,
        failed
          ? { debugLogsUrl: docsUrl("/docs/how-to/collect-debug-logs") }
          : undefined,
      ),
    ]),
  );
  progress.changeHeadline(title);
  progress.addDescription(message);
  progress.startCloseTimer(8000);
});

type Run = (effect: Effect.Effect<void, never, WalCheckpoint>) => unknown;

type MenuButton = HTMLElement & { open: boolean };

interface Control {
  readonly window: Window;
  readonly wrapper: HTMLElement;
  readonly button: MenuButton;
  readonly popup: XULElement;
}

const openMenu = Effect.fnUntraced(function* (
  { window, button, popup }: Control,
  run: Run,
) {
  const checkpoint = yield* WalCheckpoint;
  const document = popup.ownerDocument;
  const status = yield* checkpoint.status;
  const model = databaseStatusMenuModel(status, new Date());
  const [state, timestamp, writeLabel, guideLabel] = yield* Effect.promise(() =>
    Promise.all([
      requireMessage(model.stateMessage),
      requireMessage(model.timestampMessage, model.timestampArgs),
      requireMessage("zotlit-database-status-write-now"),
      requireMessage("zotlit-database-status-guide"),
    ]),
  );

  const write = menuItem(document, writeLabel, !model.writeEnabled);
  write.addEventListener("command", () => {
    run(showWriteOutcome(window));
  });
  const guide = menuItem(document, guideLabel);
  guide.addEventListener("command", () =>
    Zotero.launchURL(docsUrl("/docs/how-to/fix-stale-data")),
  );

  popup.replaceChildren(
    menuItem(document, state, true),
    menuItem(document, timestamp, true),
    document.createXULElement("menuseparator"),
    write,
    document.createXULElement("menuseparator"),
    guide,
  );
  button.open = true;
});

function paintControl(
  { wrapper, button }: Control,
  status: WalCheckpointStatus,
): void {
  const hidden = !status.active && status.reason === "not-wal";
  wrapper.toggleAttribute("hidden", hidden);
  const state = databaseIconState(status);
  const { stroke, tooltip } = ICON_APPEARANCE[state];
  button.style.setProperty("stroke", stroke);
  button.setAttribute("data-l10n-id", tooltip);
  void wrapper.ownerDocument.l10n?.translateFragment(wrapper);
  logger.trace("painted database status control", {
    state,
    hidden,
  });
}

function injectControl(
  { window, getElement }: LibraryPane,
  run: Run,
): Control | undefined {
  const sidenav = getElement(SIDENAV_ID);
  const popupset = sidenav?.querySelector(":scope > popupset");
  if (!sidenav || !popupset) {
    logger.warn("library sidenav unavailable for database status", {
      href: window.location.href,
    });
    return undefined;
  }

  const document = window.document;
  const wrapper = document.createElement("div");
  wrapper.className = `pin-wrapper ${CONTROL_ID}`;
  const button = document.createXULElement("toolbarbutton");
  button.className = "btn";
  button.setAttribute("type", "menu");
  button.setAttribute("data-action", CONTROL_ID);
  button.setAttribute("tabindex", "0");
  button.setAttribute("custom", "true");
  button.setAttribute(
    "style",
    `--custom-sidenav-icon-light: url("${databaseIcon}"); --custom-sidenav-icon-dark: url("${databaseIcon}");`,
  );
  const popup = document.createXULElement("menupopup");
  button.append(popup);
  wrapper.append(button);
  sidenav.insertBefore(wrapper, popupset);

  const control: Control = { window, wrapper, button, popup };
  button.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    if (button.open) return;
    event.preventDefault();
    run(openMenu(control, run));
  });
  logger.debug("attached database status control", {
    href: window.location.href,
  });
  return control;
}

export const repaintOnChange = Effect.fnUntraced(function* (
  repaint: (status: WalCheckpointStatus) => void,
) {
  const checkpoint = yield* WalCheckpoint;
  const prefs = yield* CompanionPrefs;
  yield* Stream.merge(
    checkpoint.changes,
    prefs.changes("extensions.zotlit.wal-checkpoint"),
  ).pipe(
    Stream.runForEach(() =>
      Effect.map(checkpoint.status, repaint).pipe(
        Effect.catchDefect((error) =>
          Effect.sync(() =>
            logger.warn("wal checkpoint status listener failed", { error }),
          ),
        ),
      ),
    ),
    Effect.forkScoped,
  );
});

export const layerDatabaseStatus = Layer.effectDiscard(
  Effect.gen(function* () {
    const mainWindows = yield* MainWindows;
    const checkpoint = yield* WalCheckpoint;
    const runFork = yield* FiberSet.makeRuntime<WalCheckpoint>();
    const run: Run = (effect) =>
      runFork(
        effect.pipe(
          Effect.catchDefect((error) =>
            Effect.sync(() =>
              logger.error("database status menu failed", { error }),
            ),
          ),
        ),
      );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => logger.info("database status torn down")),
    );

    const controls = new Set<Control>();
    yield* repaintOnChange((status) => {
      for (const control of controls) paintControl(control, status);
    });
    yield* mainWindows.eachLibrary(
      Effect.fnUntraced(function* (library) {
        const status = yield* checkpoint.status;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const control = injectControl(library, run);
            if (!control) return undefined;
            paintControl(control, status);
            controls.add(control);
            return control;
          }),
          (control) =>
            Effect.sync(() => {
              if (!control) return;
              controls.delete(control);
              control.wrapper.remove();
            }),
        );
      }),
    );
    logger.info("database status registered");
  }),
);
