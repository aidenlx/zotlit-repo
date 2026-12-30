export const SHORT_PANE = 480;

export interface PaneSize {
  readonly width: number;
  readonly height: number;
}

export function sizeWithoutKeyboard(
  last: PaneSize | undefined,
  now: PaneSize,
): PaneSize {
  return last?.width === now.width && now.height < last.height ? last : now;
}
