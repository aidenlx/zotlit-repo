export interface SwatchColor {
  readonly value: string;
  readonly name: string;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function swatchAt(
  boxes: readonly Box[],
  { clientX, clientY }: { readonly clientX: number; readonly clientY: number },
): number | null {
  const index = boxes.findIndex(
    ({ left, top, right, bottom }) =>
      clientX >= left && clientX < right && clientY >= top && clientY < bottom,
  );
  return index === -1 ? null : index;
}

const FORWARD = { ltr: "ArrowRight", rtl: "ArrowLeft" } as const;
const BACK = { ltr: "ArrowLeft", rtl: "ArrowRight" } as const;

export function swatchAfterKey(
  key: string,
  {
    from,
    count,
    direction,
  }: {
    readonly from: number;
    readonly count: number;
    readonly direction: "ltr" | "rtl";
  },
): number | null {
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "ArrowDown":
    case FORWARD[direction]:
      return (from + 1) % count;
    case "ArrowUp":
    case BACK[direction]:
      return (from + count - 1) % count;
    default:
      return null;
  }
}
