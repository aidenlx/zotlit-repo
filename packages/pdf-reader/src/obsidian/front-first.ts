import type { DocumentSource, PdfReader } from "#/core/index.ts";

export interface FrontTurn extends Disposable {
  readonly setLoading: (on: boolean) => void;
}

export function makeFrontFirst() {
  const inView = new Map<PdfReader, boolean>();
  const loading = new Set<PdfReader>();
  let change = Promise.withResolvers<void>();
  const changed = () => {
    change.resolve();
    change = Promise.withResolvers<void>();
  };
  const behind = (reader: PdfReader) =>
    inView.get(reader) === false &&
    [...loading].some((other) => other !== reader && inView.get(other));
  return {
    readsAfterFront(source: DocumentSource, reader: () => PdfReader | null) {
      if (source.kind !== "ranged") return source;
      return {
        ...source,
        read: async (offset: number, length: number, signal: AbortSignal) => {
          const self = reader();
          const aborted = Promise.withResolvers<void>();
          signal.addEventListener("abort", () => aborted.resolve(), {
            once: true,
          });
          while (self && !signal.aborted && behind(self))
            await Promise.race([change.promise, aborted.promise]);
          return source.read(offset, length, signal);
        },
      };
    },
    track(reader: PdfReader): FrontTurn {
      const { root } = reader;
      inView.set(reader, root.getClientRects().length > 0);
      const View = root.ownerDocument.defaultView?.IntersectionObserver;
      const observer =
        View &&
        new View((entries) => {
          inView.set(reader, entries.at(-1)?.isIntersecting ?? false);
          changed();
        });
      observer?.observe(root);
      const setLoading = (on: boolean) => {
        if (loading.has(reader) === on) return;
        if (on) loading.add(reader);
        else loading.delete(reader);
        changed();
      };
      return {
        setLoading,
        [Symbol.dispose]: () => {
          observer?.disconnect();
          inView.delete(reader);
          setLoading(false);
        },
      };
    },
  };
}
