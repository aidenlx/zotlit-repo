import type { ClosableModal } from "#effect-modal.ts";

/** `awaitModal` for a caller without an Effect runtime. */
export function modalAnswer<A>(
  open: (settle: (answer: A) => void) => ClosableModal,
): Promise<A> {
  return new Promise<A>((resolve) => {
    open(resolve);
  });
}
