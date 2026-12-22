import type { WalCheckpoint } from "#notify/freshness.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import { getLogger } from "@logtape/logtape";

import databaseIcon from "./database.svg?inline";
import type { DatabaseIconState } from "./model.ts";
import {
  databaseIconState,
  databaseStatusMenuModel,
  manualOutcomeMessages,
} from "./model.ts";

import { requireMessage } from "#lib/l10n.ts";
import { prefs } from "#prefs/index.ts";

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

export interface DatabaseStatus extends Disposable {
  attachWindow(window: Window): void;
  detachWindow(window: Window): void;
}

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

async function showWriteOutcome(
  checkpoint: WalCheckpoint,
  window: Window,
): Promise<void> {
  const progress = new Zotero.ProgressWindow({ window });
  progress.changeHeadline(
    await requireMessage("zotlit-database-write-running-title"),
  );
  progress.show();

  const outcome = await checkpoint.writeNow();
  if (outcome === "unavailable") {
    logger.warning("manual wal checkpoint became unavailable");
  }
  const copy = manualOutcomeMessages(
    outcome === "unavailable" ? "failed" : outcome,
  );
  const failed = outcome === "failed" || outcome === "unavailable";
  const [title, message] = await Promise.all([
    requireMessage(copy.title),
    requireMessage(
      copy.message,
      failed
        ? { debugLogsUrl: docsUrl("/docs/how-to/collect-debug-logs") }
        : undefined,
    ),
  ]);
  progress.changeHeadline(title);
  progress.addDescription(message);
  progress.startCloseTimer(8000);
}

async function buildMenu(
  popup: Element,
  checkpoint: WalCheckpoint,
  window: Window,
): Promise<void> {
  const document = popup.ownerDocument;
  const model = databaseStatusMenuModel(checkpoint.status(), new Date());
  const [state, timestamp, writeLabel, guideLabel] = await Promise.all([
    requireMessage(model.stateMessage),
    requireMessage(model.timestampMessage, model.timestampArgs),
    requireMessage("zotlit-database-status-write-now"),
    requireMessage("zotlit-database-status-guide"),
  ]);

  const write = menuItem(document, writeLabel, !model.writeEnabled);
  write.addEventListener("command", () => {
    void showWriteOutcome(checkpoint, window);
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
}

function paintIcon(button: Element, state: DatabaseIconState): void {
  const { stroke, tooltip } = ICON_APPEARANCE[state];
  (button as HTMLElement).style.setProperty("stroke", stroke);
  button.setAttribute("data-l10n-id", tooltip);
}

// Zotero 11 has one sidenav for each library tab, and a window can have none.
// Only the first tab of a window keeps the element ids.
function librarySidenavs(window: Window): Element[] {
  const views = (window as _ZoteroTypes.MainWindow).ZoteroPane?.libraryViews;
  const sidenavs = views
    ? Array.from(views, (view) => view.getElement(SIDENAV_ID))
    : [window.document.getElementById(SIDENAV_ID)];
  return sidenavs.filter((sidenav) => sidenav !== null);
}

function controlOf(sidenav: Element): Element | null {
  return sidenav.querySelector(`:scope > .${CONTROL_ID}`);
}

function paintControl(checkpoint: WalCheckpoint, sidenav: Element): void {
  const wrapper = controlOf(sidenav);
  const button = wrapper?.firstElementChild;
  if (!wrapper || !button) return;
  const status = checkpoint.status();
  const hidden = !status.active && status.reason === "not-wal";
  wrapper.toggleAttribute("hidden", hidden);
  const state = databaseIconState(status);
  paintIcon(button, state);
  void sidenav.ownerDocument.l10n?.translateFragment(wrapper);
  logger.trace("painted database status control", {
    state,
    hidden,
  });
}

function injectControl(
  checkpoint: WalCheckpoint,
  window: Window,
  sidenav: Element,
): void {
  if (controlOf(sidenav)) return;
  const document = window.document;
  const popupset = sidenav.querySelector(":scope > popupset");
  if (!popupset) {
    logger.warning("library sidenav unavailable for database status", {
      href: window.location.href,
    });
    return;
  }

  const wrapper = document.createElement("div");
  wrapper.className = `pin-wrapper ${CONTROL_ID}`;
  const button = document.createXULElement("toolbarbutton") as Element & {
    open: boolean;
  };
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
  paintControl(checkpoint, sidenav);

  button.addEventListener(
    "mousedown",
    (event) =>
      void (async () => {
        const mouseEvent = event as MouseEvent;
        if (mouseEvent.button !== 0) return;
        if (button.open) return;
        event.preventDefault();
        await buildMenu(popup, checkpoint, window);
        button.open = true;
      })(),
  );
  logger.debug("attached database status control", {
    href: window.location.href,
  });
}

export function registerDatabaseStatus(
  checkpoint: WalCheckpoint,
): DatabaseStatus {
  function attachWindow(window: Window): void {
    for (const sidenav of librarySidenavs(window))
      injectControl(checkpoint, window, sidenav);
  }

  function detachWindow(window: Window): void {
    for (const sidenav of librarySidenavs(window)) controlOf(sidenav)?.remove();
  }

  function repaintAll(): void {
    for (const window of Zotero.getMainWindows()) {
      for (const sidenav of librarySidenavs(window))
        paintControl(checkpoint, sidenav);
    }
  }

  using stack = new DisposableStack();
  stack.defer(() => {
    for (const window of Zotero.getMainWindows()) detachWindow(window);
  });
  for (const window of Zotero.getMainWindows()) attachWindow(window);
  stack.defer(checkpoint.onChange(repaintAll));
  stack.defer(prefs.onChange("extensions.zotlit.wal-checkpoint", repaintAll));
  const disposable = stack.move();
  logger.info("database status registered");
  return {
    attachWindow,
    detachWindow,
    [Symbol.dispose]() {
      disposable[Symbol.dispose]();
      logger.info("database status torn down");
    },
  };
}
