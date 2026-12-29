import type { Library } from "#kit/library.ts";
import { Schema } from "effect";

import {
  noteStatusResponseSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
} from "@zotlit/protocol";

import obsidianLogo from "./obsidian-logo.svg?inline";

import { getLogger } from "#kit/log.ts";
import { registerMenu } from "#kit/menus.ts";
import { formatObjectKeys, identityForObject } from "#lib/indexed-key.ts";
import { formatValue } from "#lib/l10n.ts";
import { notifyUrl } from "#notify/shared.ts";
import { sourceId } from "#notify/source.ts";

const logger = getLogger(["zotlit", "zotero", "note-status"]);

const COLUMN_DATA_KEY = "obsidian-note";
const MENU_ID = "zotlit-tools-menu";

const BACKGROUND_REFRESH_MIN_MS = 5000;

export interface NoteStatus extends Disposable {
  attachWindow(win: Window): void;
}

type ItemTreeColumnOptions = _ZoteroTypes.ItemTreeManager.ItemTreeColumnOptions;

type FetchOutcome =
  | { ok: true; keys: readonly string[] }
  | { ok: false; reason: "protocol-mismatch" | "failed"; error?: unknown };

async function fetchNoteStatus(base: string): Promise<FetchOutcome> {
  try {
    const response = await fetch(new URL("/literature-notes", base), {
      headers: {
        [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
        [SOURCE_ID_HEADER]: sourceId(),
      },
    });
    if (response.status === 426)
      return { ok: false, reason: "protocol-mismatch" };
    if (response.status === 204) return { ok: false, reason: "failed" };
    if (!response.ok) return { ok: false, reason: "failed" };
    const body = Schema.decodeUnknownSync(noteStatusResponseSchema)(
      await response.json(),
    );
    return { ok: true, keys: body.keys };
  } catch (error) {
    return { ok: false, reason: "failed", error };
  }
}

async function settleManualRefresh(
  progress: Zotero.ProgressWindow,
  outcome: FetchOutcome,
): Promise<void> {
  const [titleId, messageId] = outcome.ok
    ? ([
        "zotlit-note-status-refreshed-title",
        "zotlit-note-status-refreshed-message",
      ] as const)
    : outcome.reason === "protocol-mismatch"
      ? ([
          "zotlit-protocol-incompatible-title",
          "zotlit-protocol-incompatible-message",
        ] as const)
      : ([
          "zotlit-note-status-refresh-failed-title",
          "zotlit-note-status-refresh-failed-message",
        ] as const);
  const [title, message] = await Promise.all([
    formatValue(titleId),
    formatValue(
      messageId,
      outcome.ok ? { count: outcome.keys.length } : undefined,
    ),
  ]);
  progress.changeHeadline(title ?? "");
  progress.addDescription(message ?? "");
  progress.startCloseTimer(8000);
}

const OBSIDIAN_PURPLE = "#9974F8";
const OBSIDIAN_PURPLE_DARK = "#A88BFA";

function cellDot(doc: Document): HTMLSpanElement {
  const dot = doc.createElement("span");
  dot.style.display = "inline-block";
  dot.style.width = "6px";
  dot.style.height = "6px";
  dot.style.borderRadius = "50%";
  dot.style.background = doc.defaultView?.matchMedia(
    "(prefers-color-scheme: dark)",
  )?.matches
    ? OBSIDIAN_PURPLE_DARK
    : OBSIDIAN_PURPLE;
  return dot;
}

// oxlint-disable-next-line max-params -- signature dictated by ItemTreeManager.registerColumn's renderCell contract
function renderCell(
  _index: number,
  data: string,
  column: ItemTreeColumnOptions & { className: string },
  _isFirstColumn: boolean,
  doc: Document,
): HTMLElement {
  const cell = doc.createElement("span");
  cell.className = `cell ${column.className}`;
  cell.style.display = "flex";
  cell.style.alignItems = "center";
  cell.style.justifyContent = "center";
  if (data) cell.append(cellDot(doc));
  return cell;
}

export async function registerNoteStatus(
  pluginID: string,
  library: Library["Service"],
): Promise<NoteStatus> {
  logger.info("registering note status", { pluginID });
  const notedKeys = new Set<string>();
  let lastAttempt = 0;
  let inFlight = false;

  async function fetchAndApply(): Promise<FetchOutcome> {
    const base = notifyUrl();
    if (!base) {
      logger.debug("no notify URL configured");
      return { ok: false, reason: "failed" };
    }
    lastAttempt = Date.now();
    const outcome = await fetchNoteStatus(base);
    if (outcome.ok) {
      notedKeys.clear();
      for (const key of outcome.keys) notedKeys.add(key);
      Zotero.ItemTreeManager.refreshColumns();
      logger.info("refreshed note status", { count: outcome.keys.length });
    }
    return outcome;
  }

  async function backgroundRefresh(): Promise<void> {
    if (inFlight) return;
    if (Date.now() - lastAttempt < BACKGROUND_REFRESH_MIN_MS) return;
    inFlight = true;
    try {
      const outcome = await fetchAndApply();
      if (!outcome.ok) {
        logger.debug("background note-status refresh failed", {
          reason: outcome.reason,
          error: outcome.error,
        });
      }
    } finally {
      inFlight = false;
    }
  }

  async function manualRefresh(): Promise<void> {
    const progress = new Zotero.ProgressWindow({
      window: Zotero.getMainWindow(),
    });
    progress.changeHeadline(
      (await formatValue("zotlit-note-status-refreshing-title")) ?? "",
    );
    progress.show();
    await settleManualRefresh(progress, await fetchAndApply());
  }

  const registeredDataKey = Zotero.ItemTreeManager.registerColumn({
    dataKey: COLUMN_DATA_KEY,
    label:
      (await formatValue("zotlit-column-obsidian-note")) ?? "Obsidian Note",
    iconPath: obsidianLogo,
    fixedWidth: true,
    width: "32",
    pluginID,
    dataProvider: (item) => {
      const identity = identityForObject(library, item);
      if (identity === null) return "";
      return notedKeys.has(formatObjectKeys([identity])) ? "1" : "";
    },
    renderCell,
    zoteroPersist: ["width", "hidden", "sortDirection"],
  });
  if (registeredDataKey === false) {
    logger.error("ItemTreeManager.registerColumn returned false", {
      dataKey: COLUMN_DATA_KEY,
      pluginID,
    });
    throw new Error(
      "ItemTreeManager.registerColumn failed for obsidian-note column",
    );
  }

  const menuID = registerMenu({
    menuID: MENU_ID,
    pluginID,
    target: "main/menubar/tools",
    menus: [
      {
        menuType: "menuitem",
        l10nID: "zotlit-menu-tools-refresh-note-status",
        onCommand: () => {
          void manualRefresh();
        },
      },
    ],
  });
  if (menuID === false) {
    logger.error("MenuManager.registerMenu returned false", {
      menuID: MENU_ID,
      pluginID,
    });
    throw new Error("MenuManager.registerMenu failed for zotlit-tools-menu");
  }

  const removers = new Map<Window, () => void>();
  function attachWindow(win: Window): void {
    if (removers.has(win)) return;
    const listener = () => {
      void backgroundRefresh();
    };
    win.addEventListener("activate", listener);
    removers.set(win, () => win.removeEventListener("activate", listener));
  }

  for (const win of Zotero.getMainWindows()) attachWindow(win);
  void backgroundRefresh();
  logger.info("note status registered", {
    dataKey: registeredDataKey,
    menuID,
  });

  return {
    attachWindow,
    [Symbol.dispose](): void {
      for (const remove of removers.values()) remove();
      removers.clear();
      Zotero.ItemTreeManager.unregisterColumn(registeredDataKey);
      Zotero.MenuManager.unregisterMenu(menuID);
      logger.info("note status torn down");
    },
  };
}
