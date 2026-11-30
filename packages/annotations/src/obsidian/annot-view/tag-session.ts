export function tagLeaveAction(options: {
  movedWithin: boolean;
  savesOnLeave: boolean;
  saving: boolean;
}): "stay" | "leave" | "close" {
  const { movedWithin, savesOnLeave, saving } = options;
  if (movedWithin || (savesOnLeave && saving)) return "stay";
  return savesOnLeave ? "leave" : "close";
}

export function tagEscapeAction(composing: boolean): "stay" | "close" {
  return composing ? "stay" : "close";
}
