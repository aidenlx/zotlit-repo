import type { PopoverRequest, ReaderHost, SheetRequest } from "#/core/host.ts";

export interface Shown {
  readonly request: PopoverRequest | SheetRequest;
  readonly hidden: Promise<void>;
}

export function watchSurfaces(
  host: Pick<ReaderHost, "popover" | "sheet">,
): () => Promise<Shown> {
  let next = Promise.withResolvers<Shown>();
  const told =
    <R extends PopoverRequest | SheetRequest, H>(show: (request: R) => H) =>
    (request: R): H => {
      const { promise: hidden, resolve } = Promise.withResolvers<void>();
      const onHidden = () => {
        request.onHidden?.();
        resolve();
      };
      const handle = show({ ...request, onHidden });
      next.resolve({ request, hidden });
      next = Promise.withResolvers();
      return handle;
    };
  const { popover, sheet } = host;
  Object.assign(host, { popover: told(popover), sheet: told(sheet) });
  return () => next.promise;
}
