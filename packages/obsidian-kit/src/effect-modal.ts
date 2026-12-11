import { Effect } from "effect";

export interface ClosableModal {
  close(): void;
}

/**
 * The first answer wins. A choice that closes the modal must survive the close
 * callback: Obsidian closes a `SuggestModal` before it reports the selection, so
 * that modal guards its dismiss answer when it has a choice to report. Keep modal
 * classes in the Obsidian layer.
 */
export function awaitModal<A>(
  open: (settle: (answer: A) => void) => ClosableModal,
): Effect.Effect<A> {
  return Effect.callback<A>((resume) => {
    const modal = open((answer) => resume(Effect.succeed(answer)));
    return Effect.sync(() => modal.close());
  });
}

/**
 * For a modal requested from a pop-out that may lack focus: the modal and its
 * follow-up dialogs open in the window that Obsidian holds as active.
 */
export function openModalIn(modal: { open(): void }, win: Window): void {
  activeWindow = win;
  activeDocument = win.document;
  modal.open();
}
