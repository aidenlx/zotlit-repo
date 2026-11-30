import type { WorkbenchDocumentController } from "#core/document/index.ts";
import type {
  WorkbenchInsertTarget,
  WorkbenchViewState,
} from "#obsidian/workbench-ui/index.tsx";

import { readEphemeralWorkbench } from "./model.ts";

export function restoredPresentation(
  input: unknown,
  controller: WorkbenchDocumentController,
  { context, version }: { context: string; version: number },
): Partial<WorkbenchViewState["presentation"]> | null {
  const state = readEphemeralWorkbench(input);
  if (!state || state.context !== context) return null;
  const selection = state.selection as WorkbenchInsertTarget | null;
  let restoredSelection: WorkbenchInsertTarget | null = null;
  if (selection && controller.hasSlice(selection.slice)) {
    const slice = controller.sliceRange(selection.slice);
    const clamp = (position: number) =>
      Math.max(slice.from, Math.min(slice.to, position));
    const anchor = clamp(selection.range.anchor ?? selection.range.from);
    const head = clamp(selection.range.head ?? selection.range.to);
    restoredSelection = {
      slice: selection.slice,
      range: {
        from: Math.min(anchor, head),
        to: Math.max(anchor, head),
        ...(anchor > head ? { anchor, head } : {}),
      },
    };
  }
  const selected =
    state.selected !== null &&
    state.selected < (controller.managedEntries?.length ?? 0)
      ? state.selected
      : null;
  return {
    selection: restoredSelection,
    selected,
    reveal: restoredSelection
      ? {
          ...restoredSelection.range,
          slice: restoredSelection.slice,
          focus: state.focus,
          scrollIntoView: false,
        }
      : null,
    fieldFocus:
      state.field === null
        ? null
        : { field: state.field, focus: state.focus, scrollIntoView: false },
    scroll: state.scroll,
    restoreVersion: version + 1,
    restoring: true,
  };
}
