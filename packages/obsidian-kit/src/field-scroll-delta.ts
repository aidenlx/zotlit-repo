export interface Extent {
  readonly top: number;
  readonly bottom: number;
}

export interface FieldInRoom {
  readonly field: Extent;
  readonly caret?: Extent;
  readonly room: Extent;
}

const height = ({ top, bottom }: Extent) => bottom - top;

export function fieldScrollDelta({ field, caret, room }: FieldInRoom): number {
  const shown = height(field) > height(room) && caret ? caret : field;
  const toTop = shown.top - room.top;
  const toBottom = shown.bottom - room.bottom;
  if (toTop * toBottom <= 0) return 0;
  return Math.abs(toTop) < Math.abs(toBottom) ? toTop : toBottom;
}
