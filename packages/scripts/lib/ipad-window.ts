export type Point = readonly [x: number, y: number];

/** The page of Obsidian on an iPad, and the size of the screen in its direction. */
export interface IpadPage {
  angle: number;
  width: number;
  height: number;
  across: number;
  down: number;
  full: boolean;
}

/** Each point is in points of the screen, from its top left corner. */
export interface Ipad {
  page(): Promise<IpadPage>;
  windowTopLeft(): Promise<Point>;
  closeKeyboard(): Promise<void>;
  /** Resolves when the window is at rest. */
  drag(from: Point, to: Point): Promise<void>;
  turnTo(angle: number): Promise<void>;
}

/** iPadOS keeps one window for each direction. */
export interface WindowsBefore {
  angle: number;
  windows: (IpadPage & { bottom: number })[];
}

const HANDLE_FROM_LOWER_RIGHT: Point = [8, 18];
const SIZE_TOLERANCE = 12;

const sizeOf = ({ width, height }: IpadPage) => `${width}x${height}`;
const isLandscape = ({ angle }: IpadPage) => angle % 180 !== 0;

export async function topLeft(ipad: Ipad, page: IpadPage): Promise<Point> {
  return page.full ? [0, 0] : ipad.windowTopLeft();
}

async function dragCorner(ipad: Ipad, x: number, y: number) {
  // The keys can cover the handle, and a drag there types.
  await ipad.closeKeyboard();
  const page = await ipad.page();
  const [left, top] = await topLeft(ipad, page);
  await ipad.drag(
    [
      left + page.width - HANDLE_FROM_LOWER_RIGHT[0],
      top + page.height - HANDLE_FROM_LOWER_RIGHT[1],
    ],
    [x - HANDLE_FROM_LOWER_RIGHT[0], y - HANDLE_FROM_LOWER_RIGHT[1]],
  );
}

export async function fillScreen(ipad: Ipad): Promise<void> {
  const page = await ipad.page();
  if (page.full) return;
  await dragCorner(ipad, page.across, page.down);
  const now = await ipad.page();
  if (!now.full)
    throw new Error(
      `the window of Obsidian does not fill the screen: it is ${sizeOf(now)}`,
    );
}

/** Puts the lower edge of the window near `bottom`. iPadOS lifts a short window off the top, so its height is then less. */
export async function sizeWindow(
  ipad: Ipad,
  width: number,
  bottom: number,
): Promise<void> {
  await fillScreen(ipad);
  const { across } = await ipad.page();
  // From the full screen, iPadOS keeps the window in the middle, so its corner moves half of the change in width.
  await dragCorner(ipad, (across + width) / 2, bottom);
}

export async function withDirectionRecorded(
  ipad: Ipad,
  before: WindowsBefore,
): Promise<WindowsBefore> {
  const page = await ipad.page();
  if (before.windows.some((each) => isLandscape(each) === isLandscape(page)))
    return before;
  const [, top] = await topLeft(ipad, page);
  return {
    ...before,
    windows: [...before.windows, { ...page, bottom: top + page.height }],
  };
}

export async function putBackWindows(
  ipad: Ipad,
  { angle, windows }: WindowsBefore,
): Promise<void> {
  // A drag that fills one direction fills the other one too, so each smaller window comes after the last fill.
  for (const { angle: direction } of windows) {
    await ipad.turnTo(direction);
    await fillScreen(ipad);
  }
  for (const before of windows.filter(({ full }) => !full)) {
    await ipad.turnTo(before.angle);
    await sizeWindow(ipad, before.width, before.bottom);
    const now = await ipad.page();
    if (
      now.width < before.width - SIZE_TOLERANCE ||
      now.height < before.height - SIZE_TOLERANCE
    )
      throw new Error(
        `the window of Obsidian was ${sizeOf(before)} before the hold and is ${sizeOf(now)} now`,
      );
  }
  await ipad.turnTo(angle);
}
