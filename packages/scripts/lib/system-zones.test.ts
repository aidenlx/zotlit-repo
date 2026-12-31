import { describe, expect, it, vi } from "vitest";

import type { Finger, IosPage, SystemScreen } from "./system-zones.ts";
import {
  androidScreen,
  iosScreen,
  refusal,
  sendToObsidian,
} from "./system-zones.ts";

const OBSIDIAN_WINDOW = "2ea8239 u0 md.obsidian/md.obsidian.MainActivity";
const LAUNCHER_WINDOW =
  "3526bb u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity";
const SHADE_WINDOW = "8ed177 u0 NotificationShade";

/** A Pixel 7a (Android 17, gesture navigation) on its side, as `dumpsys window` gave it on 2027-01-01. */
const pixelOnItsSide = (
  focus: string,
) => `  Window #5 Window{8ed177 u0 NotificationShade}:
    mOwnerUid=10244 showForAllUsers=true package=com.android.systemui appop=NONE
  Window #9 Window{2ea8239 u0 md.obsidian/md.obsidian.MainActivity}:
    mOwnerUid=10334 showForAllUsers=false package=md.obsidian appop=NONE
  Window #12 Window{3526bb u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity}:
    mOwnerUid=10239 showForAllUsers=false package=com.google.android.apps.nexuslauncher appop=NONE
  mCurrentFocus=Window{${focus}}
        InsetsSource id=3 type=ime frame=[0,0][0,0] visibleFrame=[0,2274][1080,2400] visible=false flags=INVALID sideHint=NONE
        InsetsSource id=7 type=displayCutout frame=[0,0][118,1080] visible=true flags= sideHint=LEFT
        InsetsSource id=73ba0000 type=statusBars frame=[0,0][2400,74] visible=true flags= sideHint=TOP
        InsetsSource id=73ba0005 type=mandatorySystemGestures frame=[0,0][2400,74] visible=true flags= sideHint=TOP
        InsetsSource id=73ba0006 type=tappableElement frame=[0,0][2400,74] visible=true flags= sideHint=TOP
        InsetsSource id=b7430001 type=navigationBars frame=[0,1017][2400,1080] visible=true flags=SUPPRESS_SCRIM|ANIMATE_RESIZING sideHint=BOTTOM
        InsetsSource id=b7430004 type=systemGestures frame=[0,0][78,1080] visible=true flags= sideHint=LEFT
        InsetsSource id=b7430005 type=mandatorySystemGestures frame=[0,996][2400,1080] visible=true flags= sideHint=BOTTOM
        InsetsSource id=b7430006 type=tappableElement frame=[0,0][0,0] visible=true flags= sideHint=NONE
        InsetsSource id=b7430024 type=systemGestures frame=[2322,0][2400,1080] visible=true flags= sideHint=RIGHT
      mDisplayFrame=Rect(0, 0 - 2400, 1080)
`;

const tapAt = (x: number, y: number): Finger => [
  [0, x, y],
  [60, x, y],
];
const dragOver = (
  [fromX, fromY]: readonly [number, number],
  [toX, toY]: readonly [number, number],
): Finger => [
  [0, fromX, fromY],
  [500, toX, toY],
];

const IPAD: IosPage = {
  visibility: "visible",
  width: 1180,
  height: 820,
  safeAreaInsets: [32, 0, 25, 0],
  keyboardHeight: 0,
};
const IPHONE_SE: IosPage = {
  visibility: "visible",
  width: 375,
  height: 667,
  safeAreaInsets: [20, 0, 0, 0],
  keyboardHeight: 0,
};
const pixel = androidScreen(pixelOnItsSide(OBSIDIAN_WINDOW));

describe("an input goes to Obsidian or nowhere", () => {
  it.each<{ where: string; screen: SystemScreen; finger: Finger }>([
    {
      where: "a drag in the middle",
      screen: pixel,
      finger: dragOver([1200, 900], [1200, 300]),
    },
    {
      where: "a tap on a button of Obsidian 28 px from the side of the Pixel",
      screen: pixel,
      finger: tapAt(74, 202),
    },
    {
      where: "a tap on More options of an iPhone SE",
      screen: iosScreen(IPHONE_SE),
      finger: tapAt(340, 42),
    },
    {
      where: "a tap on the bottom bar of an iPhone SE",
      screen: iosScreen(IPHONE_SE),
      finger: tapAt(62, 631),
    },
    {
      where: "a tap on the return key of an iPhone SE",
      screen: iosScreen({
        ...IPHONE_SE,
        safeAreaInsets: [20, 0, 233, 0],
        keyboardHeight: 233,
      }),
      finger: tapAt(327, 642),
    },
    {
      where: "a tap on the left sidebar button of an iPad",
      screen: iosScreen(IPAD),
      finger: tapAt(34, 52),
    },
  ])("sends $where", ({ screen, finger }) => {
    expect(refusal(screen, [finger])).toBeUndefined();
  });

  it.each<{
    where: string;
    screen: SystemScreen;
    finger: Finger;
    zone: string;
  }>([
    {
      where: "the drag of 1 January, which opened the Home Screen of the Pixel",
      screen: pixel,
      finger: dragOver([150, 1042], [150, 746]),
      zone: "navigationBars of Android: 0, 1017, 2400, 1080",
    },
    {
      where: "a drag that ends at the lower edge",
      screen: pixel,
      finger: dragOver([150, 746], [150, 1000]),
      zone: "mandatorySystemGestures of Android: 0, 996, 2400, 1080",
    },
    {
      where: "a drag from the side, which is Back",
      screen: pixel,
      finger: dragOver([40, 500], [900, 500]),
      zone: "systemGestures of Android",
    },
    {
      where: "a tap on the status bar",
      screen: pixel,
      finger: tapAt(1200, 30),
      zone: "statusBars of Android",
    },
    {
      where: "a point of another direction of the screen",
      screen: pixel,
      finger: tapAt(500, 2000),
      zone: "outside the screen",
    },
    {
      where: "a drag from the lower edge of an iPhone SE, the Control Center",
      screen: iosScreen(IPHONE_SE),
      finger: dragOver([180, 640], [180, 300]),
      zone: "the 48 px edge of iOS",
    },
    {
      where: "a drag from above the home indicator of an iPad",
      screen: iosScreen(IPAD),
      finger: dragOver([500, 772], [500, 300]),
      zone: "the 48 px edge of iOS",
    },
    {
      where: "a tap on the status bar of an iPhone SE after a turn",
      screen: iosScreen({ ...IPHONE_SE, safeAreaInsets: [0, 0, 0, 0] }),
      finger: tapAt(188, 5),
      zone: "status bar of iOS",
    },
    {
      where: "a tap on the home indicator of an iPad",
      screen: iosScreen(IPAD),
      finger: tapAt(590, 800),
      zone: "the safe area that the page reports",
    },
  ])("refuses $where", ({ screen, finger, zone }) => {
    expect(refusal(screen, [tapAt(200, 200), finger])).toContain(zone);
  });

  it.each([
    [LAUNCHER_WINDOW, "com.google.android.apps.nexuslauncher"],
    [SHADE_WINDOW, "com.android.systemui"],
  ])("refuses each input while the focus is in %s", (focus, app) => {
    const screen = androidScreen(pixelOnItsSide(focus));
    expect(refusal(screen)).toContain(app);
  });

  it("refuses each input while an iPad shows another app", () => {
    const hidden = iosScreen({ ...IPAD, visibility: "hidden" });
    expect(refusal(hidden)).toContain("Obsidian is not in front");
  });

  it("refuses when Android names no zone", () => {
    expect(() => androidScreen("")).toThrow("no gesture zone");
  });

  it("does not call the sender after a refusal", async () => {
    const send = vi.fn(() => Promise.resolve());
    const read = () => Promise.resolve(pixel);
    await expect(
      sendToObsidian(read, send, [dragOver([150, 1042], [150, 746])]),
    ).rejects.toThrow("nothing was sent");
    expect(send).not.toHaveBeenCalled();
    await sendToObsidian(read, send, [tapAt(500, 500)]);
    expect(send).toHaveBeenCalledOnce();
  });
});
