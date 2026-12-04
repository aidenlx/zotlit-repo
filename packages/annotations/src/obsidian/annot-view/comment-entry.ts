export interface CaretPoint {
  x: number;
  y: number;
}

export function commentCaretPoint(
  event: Pick<MouseEvent, "detail" | "clientX" | "clientY">,
): CaretPoint | undefined {
  return event.detail > 0 ? { x: event.clientX, y: event.clientY } : undefined;
}

export interface CommentEntry {
  disabled: boolean;
  blocked: boolean;
  onPress: (at?: CaretPoint) => void;
}

export function commentClickEdits({
  onLink,
  selectionWithin,
}: {
  onLink: boolean;
  selectionWithin: boolean;
}): boolean {
  return !onLink && !selectionWithin;
}
