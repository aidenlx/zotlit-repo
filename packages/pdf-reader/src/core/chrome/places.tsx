/** @jsxImportSource preact */
import type { Contributed } from "#/core/extensions/contribution.ts";
import type { ShellState, Thing } from "#/core/shell/state.ts";
import type { SurfaceKind } from "#/core/types.ts";
import type { FunctionComponent } from "preact";

import { Display } from "./display.tsx";
import { More } from "./more.tsx";
import { PageRow } from "./page-panel.tsx";
import { SearchButton, SearchList, SearchPanel, SearchRow } from "./search.tsx";
import {
  MadeColors,
  MadeRow,
  MadeStrip,
  Said,
  SaidRow,
  Strip,
  StripReason,
  StripRow,
} from "./selection-strip.tsx";
import { Browse } from "./sidebar.tsx";
import { ToolBar, ToolRow, ToolsButton } from "./tools.tsx";

import { hasListIn } from "#/core/shell/list-tabs.ts";
import { isSmall, openThings } from "#/core/shell/state.ts";

export interface ShellPlace {
  readonly kind: SurfaceKind;
  readonly state: ShellState;
  readonly contributed: Contributed;
  readonly hasJustMade: boolean;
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

interface OpenThing extends OpenParts {
  stands?(place: ShellPlace): boolean;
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
const OPEN: Partial<Record<Thing, OpenThing>> = {
  search: { Row: SearchRow, Beside: SearchPanel },
  results: { Above: SearchList },
  pages: { Row: PageRow },
  tool: { Row: ToolRow, Over: ToolBar },
  strip: { Row: StripRow, Above: StripReason, Over: Strip },
  card: {
    Row: MadeRow,
    Above: MadeColors,
    Over: MadeStrip,
    stands: ({ hasJustMade }) => hasJustMade,
  },
  said: { Row: SaidRow, Over: Said },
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
  place: ShellPlace,
  part: keyof OpenParts,
): readonly (readonly [Thing, FunctionComponent])[] {
  return [...openThings(place.state)].flatMap((thing) => {
    const open = OPEN[thing];
    const Part = open?.[part];
    return Part && (open?.stands?.(place) ?? true)
      ? [[thing, Part] as const]
      : [];
  });
}
