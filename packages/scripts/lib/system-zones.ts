import { regex } from "@zotlit/config/regex";

export const OBSIDIAN = "md.obsidian";

type Box = readonly [left: number, top: number, right: number, bottom: number];

export type Finger = readonly (readonly [ms: number, x: number, y: number])[];

export interface SystemZone {
  name: string;
  box: Box;
  takesStillFinger: boolean;
}

/** In pixels of the screen on Android, and of the page on iOS. */
export interface SystemScreen {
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
  visibility: "visible" | "hidden";
  width: number;
  height: number;
  safeAreaInsets: Insets;
  keyboardHeight: number;
}

/** iOS names no gesture zone. */
const IOS_EDGE = 48;
const IOS_ABOVE_HOME_INDICATOR = 24;
/** After a turn, the page of an iPhone SE reports no inset under the status bar that iOS draws. */
const IOS_STATUS_BAR = 20;

export function iosScreen(page: IosPage): SystemScreen {
  const { visibility, width, height, safeAreaInsets, keyboardHeight } = page;
  const strips = (
    name: string,
    takesStillFinger: boolean,
    [top, right, bottom, left]: Insets,
  ): SystemZone[] =>
    (
      [
        [0, 0, width, top],
        [width - right, 0, width, height],
        [0, height - bottom, width, height],
        [0, 0, left, height],
      ] as const
    ).map((box) => ({ name, box, takesStillFinger }));
  const [top, right, lower, left] = safeAreaInsets;
  // Obsidian counts the open keyboard in the lower inset, and its keys take a tap.
  const bottom = Math.max(0, lower - keyboardHeight);
  return {
    front: visibility === "visible" ? OBSIDIAN : "another app",
    box: [0, 0, width, height],
    zones: [
      ...strips("the safe area that the page reports", true, [
        top,
        right,
        bottom,
        left,
      ]),
      ...strips(`the ${IOS_STATUS_BAR} px status bar of iOS`, true, [
        IOS_STATUS_BAR,
        0,
        0,
        0,
      ]),
      ...strips(`the ${IOS_EDGE} px edge of iOS`, false, [
        Math.max(IOS_EDGE, top),
        Math.max(IOS_EDGE, right),
        Math.max(IOS_EDGE, bottom + IOS_ABOVE_HOME_INDICATOR),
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
/** Android passes a still finger in a gesture zone on to the app. */
const ANDROID_TAKES_STILL_FINGER = new Map([
  ["statusBars", true],
  ["navigationBars", true],
  ["tappableElement", true],
  ["mandatorySystemGestures", false],
  ["systemGestures", false],
]);

/** `mCurrentFocus` names the window that gets the keys, also the notification shade or a menu of Obsidian. */
const ANDROID_FOCUS = regex("mCurrentFocus=Window\\{(?<window>\\w+)");
const ANDROID_WINDOW = regex(
  "Window #\\d+ Window\\{(?<window>\\w+) [^]*?package=(?<app>\\S+)",
  "g",
);

export const ANDROID_SCREEN_COMMAND =
  "dumpsys window windows | grep -E 'Window #|package='; dumpsys window displays | grep -E 'mCurrentFocus=|mDisplayFrame=|^ *InsetsSource '";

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
    const takesStillFinger = ANDROID_TAKES_STILL_FINGER.get(groups!.type!);
    if (takesStillFinger === undefined) continue;
    zones.push({
      name: `${groups!.type} of Android`,
      box: boxOf(groups),
      takesStillFinger,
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

export const moves = ([first, ...rest]: Finger) =>
  rest.some(([, x, y]) => x !== first![1] || y !== first![2]);

export function refusal(
  { front, box, zones }: SystemScreen,
  fingers: readonly Finger[] = [],
): string | undefined {
  if (front !== OBSIDIAN)
    return `Obsidian is not in front (in front: ${front})`;
  for (const finger of fingers) {
    const [first, last] = [finger[0]!, finger.at(-1)!];
    for (const at of [first, last]) {
      const place = `${Math.round(at[1])}, ${Math.round(at[2])}`;
      if (!contains(box, at)) return `${place} is outside the screen`;
      const zone = zones.find(
        (each) =>
          (moves(finger) || each.takesStillFinger) && contains(each.box, at),
      );
      if (zone)
        return `${place} is in a zone of the system (${zone.name}: ${zone.box.map(Math.round).join(", ")})`;
    }
  }
  return undefined;
}

export async function sendToObsidian(
  read: () => Promise<SystemScreen>,
  send: (screen: SystemScreen) => Promise<unknown>,
  fingers?: readonly Finger[],
): Promise<void> {
  const screen = await read();
  const problem = refusal(screen, fingers);
  if (problem !== undefined)
    throw new Error(`${problem}: nothing was sent to the screen`);
  await send(screen);
}

const TOUCH_TOLERANCE = 8;

export type TouchReport =
  | {
      fingersDown: readonly (readonly [x: number, y: number])[];
      /** The page scrolled with no finger on it. iOS gives the page no event of a stroke on such content. */
      coasted: boolean;
    }
  | { pageLoadedAgain: true }
  | { noAnswer: string };

export function unseenTouch(
  fingers: readonly Finger[],
  report: TouchReport,
): string | undefined {
  if ("pageLoadedAgain" in report) return undefined;
  const places = (points: readonly (readonly number[])[]) =>
    points.map((point) => point.map(Math.round).join(", ")).join(" and ");
  const starts = (each: readonly Finger[]) =>
    places(each.map(([first]) => first!.slice(1)));
  const touch = `the touch at ${starts(fingers)}`;
  if ("noAnswer" in report)
    return `the page gave no answer after ${touch} (${report.noAnswer})`;
  const astray = [...report.fingersDown];
  const unseen = fingers.filter(([first]) => {
    const [, sentX, sentY] = first!;
    const index = astray.findIndex(
      ([x, y]) => Math.hypot(x - sentX, y - sentY) <= TOUCH_TOLERANCE,
    );
    if (index !== -1) astray.splice(index, 1);
    return index === -1;
  });
  if (astray.length > 0) return `the page saw ${touch} at ${places(astray)}`;
  const lost = report.coasted ? unseen.filter((each) => !moves(each)) : unseen;
  return lost.length > 0
    ? `the page did not see the touch at ${starts(lost)}: it went to a native part or to another app`
    : undefined;
}
