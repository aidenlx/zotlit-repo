import type { DocumentSource, PdfReader } from "#/core/index.ts";

/**
 * The source readers of a layer share one network: the reads of a hidden
 * reader wait while a reader in view has not settled on its first pages.
 */
export function makeTurns() {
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
    queue(source: DocumentSource, reader: () => PdfReader | null) {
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
    track(reader: PdfReader): () => void {
      const { root } = reader;
      inView.set(reader, root.getClientRects().length > 0);
      loading.add(reader);
      const View = root.ownerDocument.defaultView?.IntersectionObserver;
      const observer =
        View &&
        new View((entries) => {
          inView.set(reader, entries.at(-1)?.isIntersecting ?? false);
          changed();
        });
      observer?.observe(root);
      const settled = () => {
        if (loading.delete(reader)) changed();
      };
      reader.settled().then(settled, settled);
      return () => {
        observer?.disconnect();
        inView.delete(reader);
        settled();
      };
    },
  };
}
