import { regex } from "@zotlit/config/regex";

export const OBSIDIAN = "md.obsidian";

type Box = readonly [left: number, top: number, right: number, bottom: number];

/** The places of one finger, each with its time in ms. */
export type Finger = readonly (readonly [ms: number, x: number, y: number])[];

/** A part of the screen where the system takes a touch before Obsidian. */
export interface SystemZone {
  name: string;
  box: Box;
  /** The system takes a still finger too, and not only one that moves. */
  still: boolean;
}

/** What the system says before a touch. Points are in pixels of the screen on Android, and of the page on iOS. */
export interface SystemScreen {
  /** The app that gets the touches, or what stands in place of one. */
  front: string;
  box: Box;
  zones: readonly SystemZone[];
}

type Insets = readonly [
  top: number,
  right: number,
  bottom: number,
  left: number,
];

export interface IosPage {
  /** `document.visibilityState`. */
  visibility: string;
  width: number;
  height: number;
  /** The safe area of the page. */
  insets: Insets;
}

/** iOS names no gesture zone. A finger that moves keeps this far from each edge, and this far from the home indicator. */
const IOS_EDGE = 48;
const IOS_ABOVE_HOME = 24;

export function iosScreen(page: IosPage): SystemScreen {
  const { width, height, insets } = page;
  const strips = (
    name: string,
    still: boolean,
    [top, right, bottom, left]: Insets,
  ): SystemZone[] =>
    (
      [
        [0, 0, width, top],
        [width - right, 0, width, height],
        [0, height - bottom, width, height],
        [0, 0, left, height],
      ] as const
    ).map((box) => ({ name, box, still }));
  const [top, right, bottom, left] = insets;
  return {
    front: page.visibility === "visible" ? OBSIDIAN : "another app",
    box: [0, 0, width, height],
    zones: [
      ...strips("the safe area that the page reports", true, insets),
      ...strips(`the ${IOS_EDGE} px edge of iOS`, false, [
        Math.max(IOS_EDGE, top),
        Math.max(IOS_EDGE, right),
        Math.max(IOS_EDGE, bottom + IOS_ABOVE_HOME),
        Math.max(IOS_EDGE, left),
      ]),
    ],
  };
}

const ANDROID_DISPLAY = regex(
  "mDisplayFrame=Rect\\((?<left>\\d+), (?<top>\\d+) - (?<right>\\d+), (?<bottom>\\d+)\\)",
);
const ANDROID_INSETS = regex(
  "InsetsSource id=\\w+ type=(?<type>\\w+) frame=\\[(?<left>\\d+),(?<top>\\d+)\\]\\[(?<right>\\d+),(?<bottom>\\d+)\\].* visible=true",
  "g",
);
/** The types of insets that belong to the system, and whether it takes a still finger there. */
const ANDROID_ZONES = new Map([
  ["statusBars", true],
  ["navigationBars", true],
  ["tappableElement", true],
  ["mandatorySystemGestures", false],
  ["systemGestures", false],
]);

/** `mCurrentFocus` names the window that gets the keys, also the notification shade or a menu of Obsidian. The list of windows names the app of each one. */
const ANDROID_FOCUS = regex("mCurrentFocus=Window\\{(?<window>\\w+)");
const ANDROID_WINDOW = regex(
  "Window #\\d+ Window\\{(?<window>\\w+) [^]*?package=(?<app>\\S+)",
  "g",
);

/** The command whose output androidScreen() reads. */
export const ANDROID_SCREEN =
  "dumpsys window windows | grep -E 'Window #|package=|mCurrentFocus='; dumpsys window displays | grep -E 'mDisplayFrame=|InsetsSource '";

export function androidScreen(dump: string): SystemScreen {
  const boxOf = (groups: Record<string, string | undefined> | undefined) => {
    const [left, top, right, bottom] = [
      groups?.left,
      groups?.top,
      groups?.right,
      groups?.bottom,
    ].map(Number);
    return [left!, top!, right!, bottom!] as const;
  };
  const focus = ANDROID_FOCUS.exec(dump)?.groups.window;
  const zones: SystemZone[] = [];
  for (const { groups } of dump.matchAll(ANDROID_INSETS)) {
    const still = ANDROID_ZONES.get(groups!.type!);
    if (still === undefined) continue;
    zones.push({
      name: `${groups!.type} of Android`,
      box: boxOf(groups),
      still,
    });
  }
  if (zones.length === 0)
    throw new Error("Android reports no gesture zone: nothing was sent");
  return {
    front:
      Array.from(dump.matchAll(ANDROID_WINDOW)).find(
        ({ groups }) => groups!.window === focus,
      )?.groups!.app ?? "no window with the focus",
    box: boxOf(ANDROID_DISPLAY.exec(dump)?.groups),
    zones,
  };
}

const contains = ([left, top, right, bottom]: Box, [, x, y]: Finger[number]) =>
  x >= left && x < right && y >= top && y < bottom;

/** Why this input would not go to Obsidian, or undefined. A key has no finger. */
export function refusal(
  { front, box, zones }: SystemScreen,
  fingers: readonly Finger[] = [],
): string | undefined {
  if (front !== OBSIDIAN)
    return `Obsidian is not in front (in front: ${front})`;
  for (const finger of fingers) {
    const [first, last] = [finger[0]!, finger.at(-1)!];
    const moves = finger.some(([, x, y]) => x !== first[1] || y !== first[2]);
    for (const at of [first, last]) {
      const place = `${Math.round(at[1])}, ${Math.round(at[2])}`;
      if (!contains(box, at)) return `${place} is outside the screen`;
      const zone = zones.find(
        (each) => (moves || each.still) && contains(each.box, at),
      );
      if (zone)
        return `${place} is in a zone of the system (${zone.name}: ${zone.box.map(Math.round).join(", ")})`;
    }
  }
  return undefined;
}

/** Reads the screen, and then sends the input only when it goes to Obsidian. */
export async function sendToObsidian(
  read: () => Promise<SystemScreen>,
  send: () => Promise<unknown>,
  fingers?: readonly Finger[],
): Promise<void> {
  const problem = refusal(await read(), fingers);
  if (problem !== undefined)
    throw new Error(`${problem}: nothing was sent to the screen`);
  await send();
}
