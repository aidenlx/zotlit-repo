/** @jsxImportSource preact */
import type { Contributed } from "#/core/extensions/contribution.ts";
import type { ShellState, Thing } from "#/core/shell/state.ts";
import type { SurfaceKind } from "#/core/types.ts";
import type { FunctionComponent } from "preact";

import { Display } from "./display.tsx";
import { More } from "./more.tsx";
import { PageRow } from "./page-panel.tsx";
import { SearchButton, SearchList, SearchPanel, SearchRow } from "./search.tsx";
import { Browse } from "./sidebar.tsx";
import { ToolPanelAbove } from "./tool-panel.tsx";
import { ToolBar, ToolRow, ToolsButton } from "./tools.tsx";

import { hasListIn } from "#/core/shell/list-tabs.ts";
import { isSmall, openThings } from "#/core/shell/state.ts";

export interface ShellPlace {
  readonly kind: SurfaceKind;
  readonly state: ShellState;
  readonly contributed: Contributed;
}

interface ShellButton {
  readonly id: string;
  readonly Button: FunctionComponent;
  /** The end of the bar that it stands at. The page stands between the two. */
  readonly end: "start" | "end";
  stands(place: ShellPlace): boolean;
}

interface OpenParts {
  /** Small forms: in the bar, in place of the row of buttons. */
  readonly Row?: FunctionComponent;
  /** Small forms: grows up from the row, over the paper. `--zpr-bar-room` does not count it. */
  readonly Above?: FunctionComponent;
  /** Wide form: beside the rail at the lower edge, and grows up. A pop-over takes no room there. */
  readonly Beside?: FunctionComponent;
  /** Wide form: over the paper, where the part places itself. */
  readonly Over?: FunctionComponent;
}

/** In the order in which they stand: down the rail, and along the bar to its end. */
const BUTTONS: readonly ShellButton[] = [
  {
    id: "browse",
    Button: Browse,
    end: "start",
    stands: ({ kind, state }) => hasListIn(kind) && isSmall(state),
  },
  {
    id: "tools",
    Button: ToolsButton,
    end: "start",
    stands: ({ contributed }) =>
      contributed.tools.some(({ value }) => value.length > 0),
  },
  {
    id: "search",
    Button: SearchButton,
    end: "end",
    stands: ({ kind }) => kind !== "hover",
  },
  {
    id: "display",
    Button: Display,
    end: "end",
    stands: ({ kind }) => kind !== "hover",
  },
  {
    id: "more",
    Button: More,
    end: "end",
    stands: ({ contributed }) => contributed.commands.length > 0,
  },
];

/** What draws a thing of the shell while it is open. */
const OPEN: Partial<Record<Thing, OpenParts>> = {
  search: { Row: SearchRow, Beside: SearchPanel },
  results: { Above: SearchList },
  pages: { Row: PageRow },
  tool: { Row: ToolRow, Over: ToolBar },
  "tool-panel": { Above: ToolPanelAbove },
};

export function buttonsAt(place: ShellPlace): readonly ShellButton[] {
  const { kind, contributed } = place;
  if (kind === "static") return [];
  const { commands, tools } = contributed;
  if (kind === "hover" && commands.length === 0 && tools.length === 0)
    return [];
  return BUTTONS.filter((button) => button.stands(place));
}

export function edgeAt(place: ShellPlace): "bar" | "rail" | null {
  const { kind, state } = place;
  if (kind === "static") return null;
  if (!isSmall(state)) return "rail";
  return kind === "hover" && buttonsAt(place).length === 0 ? "rail" : "bar";
}

export function openAt(
  { state }: ShellPlace,
  part: keyof OpenParts,
): readonly (readonly [Thing, FunctionComponent])[] {
  return [...openThings(state)].flatMap((thing) => {
    const Part = OPEN[thing]?.[part];
    return Part ? [[thing, Part] as const] : [];
  });
}
