export interface Jump {
  readonly origin:
    | "contents"
    | "page"
    | "thumbnail"
    | "result"
    | "link"
    | "extension"
    | "history";
  readonly key: boolean;
  readonly time: number;
}

const WALK_PAUSE_MS = 750;

export function historyStep(
  previous: Jump | null,
  jump: Jump,
  distance: number,
) {
  if (jump.origin === "history" || distance < 1) return "none";
  if (
    jump.key &&
    previous?.key &&
    previous.origin === jump.origin &&
    jump.time - previous.time < WALK_PAUSE_MS
  )
    return "merge";
  return "record";
}
