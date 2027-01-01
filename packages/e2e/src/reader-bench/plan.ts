export type Side = "base" | "new";

export const PAPERS = {
  text: { file: "text.pdf", at: 9 },
  vector: { file: "vector.pdf", at: 3 },
  scan: { file: "scan.pdf", at: 6 },
  long: { file: "long.pdf", at: 250 },
} as const;
export type PaperName = keyof typeof PAPERS;

export const DEVICES = {
  iphone: { hz: 60, onThisMac: false },
  ipad: { hz: 60, onThisMac: false },
  pixel: { hz: 90, onThisMac: false },
  desktop: { hz: null, onThisMac: true },
} as const;
export type DeviceName = keyof typeof DEVICES;

export const ANY_IOS = "ios";
export type DeviceChoice = DeviceName | typeof ANY_IOS;

export function deviceNameOf(choice: DeviceChoice, model: string): DeviceName {
  if (choice !== ANY_IOS) return choice;
  return model.startsWith("iPad") ? "ipad" : "iphone";
}

export const SCENARIOS = {
  pinch: {
    title: "two-finger zoom in and out in the middle of a page",
    seconds: 125,
    cells: [
      ["text", 0],
      ["text", 300],
      ["text", 2000],
      ["vector", 0],
      ["scan", 0],
      ["long", 0],
    ],
  },
  takeover: {
    title:
      "a pinch that starts while the paper still scrolls (not on the desktop)",
    phonesOnly: true,
    seconds: 40,
    cells: [["text", 0]],
  },
  scroll: {
    title: "a fast scroll through 30 pages and back",
    seconds: 190,
    startsCool: true,
    cells: [
      ["text", 0],
      ["text", 300],
      ["text", 2000],
      ["scan", 0],
      ["long", 0],
    ],
  },
  open: {
    title: "open at the last position",
    seconds: 30,
    startsCool: true,
    cells: [
      ["text", 0],
      ["long", 0],
    ],
  },
  memory: {
    title:
      "10 zoom cycles after a warm-up, then 60 s of rest (not on the desktop)",
    phonesOnly: true,
    seconds: 150,
    cells: [["text", 0]],
  },
} as const satisfies Record<
  string,
  {
    title: string;
    seconds: number;
    /** Heat slows its frames, so the device rests before each measurement. */
    startsCool?: true;
    phonesOnly?: true;
    cells: readonly (readonly [PaperName, number])[];
  }
>;
export type ScenarioName = keyof typeof SCENARIOS;

export interface Cell {
  readonly scenario: ScenarioName;
  readonly paper: PaperName;
  readonly marks: number;
}

export const cellName = ({ scenario, paper, marks }: Cell): string =>
  `${scenario}/${paper}/${marks}`;

export const startsCool = (cell: string): boolean =>
  "startsCool" in SCENARIOS[cell.split("/")[0] as ScenarioName];

export interface Hold {
  readonly cells: readonly Cell[];
  readonly order: readonly Side[];
}

/** The second place in a hold is slower, so each build has it one time. */
const ORDERS = [
  ["base", "new"],
  ["new", "base"],
] as const satisfies readonly (readonly Side[])[];
export const VISITS_OF_A_BUILD = ORDERS.length;
const VISITS = ORDERS[0].length;
const HOLD_SECONDS = 570;
const VISIT_START_SECONDS = 30;
export const COOL_SECONDS = 60;

export function cellsOf(filter: {
  readonly device: DeviceChoice;
  readonly scenarios?: readonly string[] | undefined;
  readonly papers?: readonly string[] | undefined;
  readonly marks?: readonly number[] | undefined;
}): Cell[] {
  return Object.entries(SCENARIOS)
    .filter(
      ([, scenario]) =>
        filter.device !== "desktop" || !("phonesOnly" in scenario),
    )
    .flatMap(([scenario, { cells }]) =>
      cells.map(([paper, marks]): Cell => ({
        scenario: scenario as ScenarioName,
        paper,
        marks,
      })),
    )
    .filter(
      ({ scenario, paper, marks }) =>
        (filter.scenarios?.includes(scenario) ?? true) &&
        (filter.papers?.includes(paper) ?? true) &&
        (filter.marks?.includes(marks) ?? true),
    );
}

export function holdsOf(cells: readonly Cell[]): Hold[] {
  const groups: Cell[][] = [];
  let left = 0;
  for (const cell of cells) {
    const alone = cell.scenario === "memory";
    const rest = startsCool(cellName(cell)) ? COOL_SECONDS : 0;
    const seconds = (SCENARIOS[cell.scenario].seconds + rest) * VISITS;
    if (alone || seconds > left) {
      groups.push([]);
      left = HOLD_SECONDS - VISIT_START_SECONDS * VISITS;
    }
    groups.at(-1)!.push(cell);
    left = alone ? 0 : left - seconds;
  }
  return groups.flatMap((group) =>
    ORDERS.map((order) => ({ cells: group, order })),
  );
}
