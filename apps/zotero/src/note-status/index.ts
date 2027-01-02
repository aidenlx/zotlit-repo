import type { FluentMessage } from "#lib/l10n.ts";
import { Effect, Layer, Queue, Stream } from "effect";

import { withLogCategory } from "@zotlit/shared/logging";

import obsidianLogo from "./obsidian-logo.svg?inline";
import { layerNoteStatusState, NoteStatus } from "./status.ts";

import { ADDON_ID } from "#constant.ts";
import { ItemTree } from "#kit/item-tree.ts";
import { L10n } from "#kit/l10n.ts";
import { Library } from "#kit/library.ts";
import { MainWindows } from "#kit/main-windows.ts";
import { Menus } from "#kit/menus.ts";
import { ProgressNotice } from "#kit/progress-notice.ts";
import { ZoteroWindows } from "#kit/windows.ts";
import { formatObjectKeys, identityForObject } from "#lib/indexed-key.ts";
import { commandRunner } from "#menus/command.ts";

const COLUMN_DATA_KEY = "obsidian-note";
const MENU_ID = "zotlit-tools-menu";

type ItemTreeColumnOptions = _ZoteroTypes.ItemTreeManager.ItemTreeColumnOptions;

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

const FAILURE_NOTICES = {
  "protocol-mismatch": {
    title: { id: "zotlit-protocol-incompatible-title" },
    message: { id: "zotlit-protocol-incompatible-message" },
  },
  failed: {
    title: { id: "zotlit-note-status-refresh-failed-title" },
    message: { id: "zotlit-note-status-refresh-failed-message" },
  },
} as const;

const manualRefresh = Effect.gen(function* () {
  const status = yield* NoteStatus;
  const l10n = yield* L10n;
  const progress = yield* ProgressNotice;
  const text = (message: FluentMessage) =>
    Effect.map(l10n.formatValue(message), (value) => value ?? "");

  const running = yield* text({ id: "zotlit-note-status-refreshing-title" });
  yield* progress.during(
    running,
    status.refresh.pipe(
      Effect.map(({ notedCount }) => ({
        title: { id: "zotlit-note-status-refreshed-title" } as const,
        message: {
          id: "zotlit-note-status-refreshed-message",
          args: { count: notedCount },
        } as const,
      })),
      Effect.catch(({ reason }) => Effect.succeed(FAILURE_NOTICES[reason])),
      Effect.flatMap(({ title, message }) =>
        Effect.all(
          { title: text(title), message: text(message) },
          { concurrency: "unbounded" },
        ),
      ),
    ),
  );
});

export const layerNoteStatus = (version: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const status = yield* NoteStatus;
      const itemTree = yield* ItemTree;
      const library = yield* Library;
      const l10n = yield* L10n;
      const menus = yield* Menus;
      const mainWindows = yield* MainWindows;
      const windows = yield* ZoteroWindows;
      const run = yield* commandRunner<L10n | NoteStatus | ProgressNotice>();

      yield* Effect.logInfo("registering note status").pipe(
        Effect.annotateLogs({ pluginID: ADDON_ID }),
      );
      yield* Effect.addFinalizer(() => Effect.logInfo("note status torn down"));

      const label = yield* l10n.formatValue({
        id: "zotlit-column-obsidian-note",
      });
      yield* itemTree.column({
        dataKey: COLUMN_DATA_KEY,
        label: label ?? "Obsidian Note",
        iconPath: obsidianLogo,
        fixedWidth: true,
        width: "32",
        dataProvider: (item) => {
          const identity = identityForObject(library, item);
          if (identity === null) return "";
          return status.hasNote(formatObjectKeys([identity])) ? "1" : "";
        },
        renderCell,
        zoteroPersist: ["width", "hidden", "sortDirection"],
      });
      yield* menus.register({
        menuID: MENU_ID,
        target: "main/menubar/tools",
        menus: [
          {
            menuType: "menuitem",
            l10nID: "zotlit-menu-tools-refresh-note-status",
            onCommand: () => run(manualRefresh),
          },
        ],
      });

      const idleActivations = yield* Queue.dropping<void>(0);
      yield* mainWindows.each((window) =>
        windows.listen(window, "activate", () => {
          Queue.offerUnsafe(idleActivations, undefined);
        }),
      );
      yield* Stream.succeed(undefined).pipe(
        Stream.concat(Stream.fromQueue(idleActivations)),
        Stream.runForEach(() => status.refreshIfStale),
        Effect.forkScoped,
      );
      yield* Effect.logInfo("note status registered").pipe(
        Effect.annotateLogs({ dataKey: COLUMN_DATA_KEY, menuID: MENU_ID }),
      );
    }).pipe(withLogCategory("note-status")),
  ).pipe(Layer.provide(layerNoteStatusState(version)));
