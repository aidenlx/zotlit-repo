export interface StagedLoadState<Patch, Bound> {
  patch: Patch;
  bound: Bound | null;
  late: boolean;
}

export function stageTimedOut<Patch, Bound>(
  staged: StagedLoadState<Patch, Bound>,
): boolean {
  staged.late = true;
  return staged.bound !== null;
}

export function bindStagedLoad<Patch, Bound>(
  staged: StagedLoadState<Patch, Bound>,
  patch: Patch,
  bound: Bound,
): boolean {
  staged.patch = patch;
  staged.bound = bound;
  return staged.late;
}

export function publishStagedLoad<Patch, Bound>(
  staged: StagedLoadState<Patch, Bound>,
): Patch {
  return staged.patch;
}

export function attachmentQueryAction(
  attachmentKey: string | null,
  memoryKey: string | null,
):
  | { kind: "clear" }
  | { kind: "follow"; attachmentKey: string; memoryKey: string } {
  return attachmentKey === null || memoryKey === null
    ? { kind: "clear" }
    : { kind: "follow", attachmentKey, memoryKey };
}

export function settledAttachmentReadAction(
  current: boolean,
  hasAnswer: boolean,
): "apply" | "clear" | "ignore" {
  if (!current) return "ignore";
  return hasAnswer ? "apply" : "clear";
}
