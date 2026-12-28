export function tagLeaveAction(options: {
  movedWithin: boolean;
  savesOnLeave: boolean;
}): "stay" | "leave" | "close" {
  const { movedWithin, savesOnLeave } = options;
  if (movedWithin) return "stay";
  return savesOnLeave ? "leave" : "close";
}

export function tagEscapeAction(composing: boolean): "stay" | "close" {
  return composing ? "stay" : "close";
}
