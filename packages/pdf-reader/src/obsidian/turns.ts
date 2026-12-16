import type { DocumentSource, PdfReader } from "#/core/index.ts";

function shown(reader: PdfReader): boolean {
  return reader.root.getClientRects().length > 0;
}

/**
 * The source readers of a layer share one network: the reads of a hidden
 * reader wait while a shown reader has not settled on its first pages.
 */
export function makeTurns() {
  const loading = new Set<PdfReader>();
  const waiters = new Set<() => void>();
  const wake = () => {
    for (const waiter of waiters) waiter();
  };
  const behind = (reader: PdfReader) =>
    !shown(reader) &&
    [...loading].some((other) => other !== reader && shown(other));
  const change = (reader: PdfReader, signal: AbortSignal) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const View = reader.root.ownerDocument.defaultView?.IntersectionObserver;
    const observer =
      View &&
      new View((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) done();
      });
    const done = () => {
      waiters.delete(done);
      observer?.disconnect();
      signal.removeEventListener("abort", done);
      resolve();
    };
    waiters.add(done);
    signal.addEventListener("abort", done, { once: true });
    observer?.observe(reader.root);
    return promise;
  };
  return {
    queue(source: DocumentSource, reader: () => PdfReader | null) {
      if (source.kind !== "ranged") return source;
      return {
        ...source,
        read: async (offset: number, length: number, signal: AbortSignal) => {
          const self = reader();
          while (self && !signal.aborted && behind(self))
            await change(self, signal);
          return source.read(offset, length, signal);
        },
      };
    },
    track(reader: PdfReader): () => void {
      loading.add(reader);
      const done = () => {
        if (loading.delete(reader)) wake();
      };
      reader.settled().then(done, done);
      return done;
    },
  };
}
