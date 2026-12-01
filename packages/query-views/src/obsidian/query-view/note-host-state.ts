import type { QueryViewState } from "./view.tsx";

export type NoteShownAction = "start-and-show" | "wait" | "show";

export function noteShownAction(
  printing: boolean,
  phase: QueryViewState["phase"],
): NoteShownAction {
  if (printing) return "start-and-show";
  return phase === "waiting" ? "wait" : "show";
}

export type NoteWaitingAction = "draw" | "finish" | null;

export function noteWaitingAction(
  state: Pick<QueryViewState, "phase" | "problems">,
): NoteWaitingAction {
  if (state.phase === "ready") return "draw";
  if (state.phase === "failed" || state.problems.length > 0) return "finish";
  return null;
}

export function settleNoteWaiting(
  action: NoteWaitingAction,
  drawn: () => Promise<void>,
  finish: () => void,
): void {
  if (action === "draw") void drawn().then(finish);
  else if (action === "finish") finish();
}
