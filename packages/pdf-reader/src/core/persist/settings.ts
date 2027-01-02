import type { ReaderHost } from "#/core/host.ts";
import type { BarPlace } from "#/core/shell/edge.ts";
import type { ToolInHand } from "#/core/shell/removal.ts";
import type { ShellState } from "#/core/shell/state.ts";
import type { FindState, ReaderState } from "#/core/types.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { MIN_LIST_PX } from "#/core/shell/dock-place.ts";
import { EDGES } from "#/core/shell/edge.ts";

type StorageHost = Pick<ReaderHost, "storage">;

const SIDEBAR_KEY = "sidebar";
const FIND_KEY = "find-options";
const SEARCH_DISPLAY_KEY = "search-display";
const THEMED_KEY = "themed";
const PAGE_LABELS_KEY = "page-labels";
const TOOL_KEY = "tool";
const TOOL_BAR_KEY = "tool-bar";
const HOLD_UNIT_KEY = "hold-unit";
const HoldUnit = Schema.Literals(["sentence", "word"]);
export type HoldUnit = typeof HoldUnit.Type;

export function readHoldUnit(host: StorageHost): HoldUnit {
  return read(host, HOLD_UNIT_KEY, HoldUnit) ?? "sentence";
}

export function writeHoldUnit(host: StorageHost, unit: HoldUnit): void {
  host.storage.set(HOLD_UNIT_KEY, unit);
}

const Sidebar = Schema.Struct({
  panel: Schema.Union([
    Schema.Literals(["thumbnails", "outline"]),
    Schema.TemplateLiteral([Schema.String, ":", Schema.String]),
  ]),
  width: Schema.Finite,
  place: Schema.Literals(["auto", "beside", "over"]),
  kept: Schema.Boolean,
});

const FindOptions = Schema.Struct({
  caseSensitive: Schema.Boolean,
  highlightAll: Schema.Boolean,
  matchDiacritics: Schema.Boolean,
  entireWord: Schema.Boolean,
});

const Tool = Schema.Struct({
  extension: Schema.NullOr(Schema.String),
  id: Schema.String,
});

const ToolBar = Schema.Struct({
  edge: Schema.Literals(EDGES),
  fractionAlongEdge: Schema.Finite.check(
    Schema.isBetween({ minimum: 0, maximum: 1 }),
  ),
});

export type FindOptions = Pick<
  FindState,
  "caseSensitive" | "highlightAll" | "matchDiacritics" | "entireWord"
>;

function read<A>(
  host: StorageHost,
  key: string,
  schema: Schema.Decoder<A>,
): A | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(schema)(host.storage.get(key)),
  );
}

type SidebarSettings = Omit<ReaderState["sidebar"], "open"> &
  Pick<ShellState, "kept">;

export function readSidebar(host: StorageHost): SidebarSettings | null {
  const stored = read(host, SIDEBAR_KEY, Sidebar);
  return stored && { ...stored, width: Math.max(MIN_LIST_PX, stored.width) };
}

export function writeSidebar(
  host: StorageHost,
  { panel, width, place, kept }: SidebarSettings,
): void {
  host.storage.set(SIDEBAR_KEY, { panel, width, place, kept });
}

export function readFindOptions(host: ReaderHost): FindOptions | null {
  return read(host, FIND_KEY, FindOptions);
}

export function writeFindOptions(host: ReaderHost, find: FindOptions): void {
  host.storage.set(FIND_KEY, {
    caseSensitive: find.caseSensitive,
    highlightAll: find.highlightAll,
    matchDiacritics: find.matchDiacritics,
    entireWord: find.entireWord,
  });
}

const SearchDisplaySettings = Schema.Struct({
  allFolded: Schema.Boolean,
  sentence: Schema.Boolean,
});

export type SearchDisplay = typeof SearchDisplaySettings.Type;

export function readSearchDisplay(host: StorageHost): SearchDisplay | null {
  return read(host, SEARCH_DISPLAY_KEY, SearchDisplaySettings);
}

export function writeSearchDisplay(
  host: StorageHost,
  { allFolded, sentence }: SearchDisplay,
): void {
  host.storage.set(SEARCH_DISPLAY_KEY, { allFolded, sentence });
}

export function readThemed(host: StorageHost, darkPaper: boolean): boolean {
  return read(host, THEMED_KEY, Schema.Boolean) ?? darkPaper;
}

export function writeThemed(host: StorageHost, themed: boolean): void {
  host.storage.set(THEMED_KEY, themed);
}

export function readPageLabels(host: StorageHost): boolean {
  return read(host, PAGE_LABELS_KEY, Schema.Boolean) ?? true;
}

export function writePageLabels(host: StorageHost, shown: boolean): void {
  host.storage.set(PAGE_LABELS_KEY, shown);
}

export function readLastTool(host: StorageHost): ToolInHand | null {
  return read(host, TOOL_KEY, Tool);
}

export function writeLastTool(host: StorageHost, tool: ToolInHand): void {
  host.storage.set(TOOL_KEY, tool);
}

export function readBarPlace(host: StorageHost): BarPlace | null {
  return read(host, TOOL_BAR_KEY, ToolBar);
}

export function writeBarPlace(host: StorageHost, place: BarPlace): void {
  host.storage.set(TOOL_BAR_KEY, place);
}
