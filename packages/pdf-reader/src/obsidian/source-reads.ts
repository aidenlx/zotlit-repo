import type { RangedDocumentSource, ReaderHost } from "#/core/index.ts";
import type { ReadStall } from "#/obsidian/source-state.ts";
import * as Effect from "effect/Effect";

import { logNow } from "#/core/internal/log.ts";

export interface ReadEvents {
  stalled(stall: ReadStall | null): void;
  changed(): void;
}

export interface WatchedReads {
  readonly source: RangedDocumentSource;
  retry(): void;
}

interface PendingRead {
  readonly offset: number;
  readonly length: number;
  readonly signal: AbortSignal;
  readonly resolve: (bytes: Uint8Array) => void;
  readonly reject: (cause: unknown) => void;
}

type Outcome =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: string; readonly cause: unknown };

const NO_RETRY: ReadonlySet<string> = new Set(["changed", "gone", "refused"]);

function reasonOf(cause: unknown): string {
  const reason =
    typeof cause === "object" && cause !== null && "reason" in cause
      ? cause.reason
      : undefined;
  return typeof reason === "string" ? reason : "failed";
}

/**
 * Wraps the reads of a ranged source: a failed read is retried once, then
 * stays pending as a stall until `retry`, so pdf.js keeps the pages it drew.
 * A read that gives fewer or more bytes than asked (a detached buffer) fails.
 */
export function watchReads(
  source: RangedDocumentSource,
  events: ReadEvents,
  host: Pick<ReaderHost, "log">,
): WatchedReads {
  const stalled = new Set<PendingRead>();
  let retrying = 0;

  const record = (message: string, fields: Record<string, unknown>): void =>
    logNow(
      host,
      "source",
      Effect.logDebug(message).pipe(Effect.annotateLogs(fields)),
    );

  const attempt = async ({
    offset,
    length,
    signal,
  }: PendingRead): Promise<Outcome> => {
    const wanted = Math.max(0, Math.min(length, source.size - offset));
    try {
      const bytes = await source.read(offset, length, signal);
      if (bytes.byteLength === wanted) return { ok: true, bytes };
      return {
        ok: false,
        reason: "failed",
        cause: new Error(
          `The read at ${offset} gave ${bytes.byteLength} of ${wanted} bytes`,
        ),
      };
    } catch (cause) {
      return { ok: false, reason: reasonOf(cause), cause };
    }
  };

  const settle = (): void => {
    if (stalled.size === 0 && retrying === 0) events.stalled(null);
  };

  const finish = (pending: PendingRead, outcome: Outcome): void => {
    if (outcome.ok) pending.resolve(outcome.bytes);
    else if (pending.signal.aborted) pending.reject(outcome.cause);
    else {
      stalled.add(pending);
      record("A read stalled", {
        offset: pending.offset,
        length: pending.length,
        reason: outcome.reason,
      });
      if (outcome.reason === "changed") events.changed();
      else
        events.stalled(
          outcome.reason === "gone" || outcome.reason === "refused"
            ? outcome.reason
            : "failed",
        );
    }
  };

  const read = (
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> => {
    const { promise, resolve, reject } = Promise.withResolvers<Uint8Array>();
    const pending: PendingRead = { offset, length, signal, resolve, reject };
    signal.addEventListener(
      "abort",
      () => {
        if (!stalled.delete(pending)) return;
        reject(signal.reason);
        settle();
      },
      { once: true },
    );
    void (async () => {
      let outcome = await attempt(pending);
      if (!outcome.ok && !signal.aborted && !NO_RETRY.has(outcome.reason)) {
        record("Retrying a failed read", {
          offset,
          length,
          reason: outcome.reason,
        });
        outcome = await attempt(pending);
      }
      finish(pending, outcome);
    })();
    return promise;
  };

  return {
    source: {
      kind: "ranged",
      key: source.key,
      name: source.name,
      size: source.size,
      ...(source.owner === undefined ? {} : { owner: source.owner }),
      read,
    },
    retry: () => {
      const reads = [...stalled];
      stalled.clear();
      record("Retrying stalled reads", { reads: reads.length });
      retrying += reads.length;
      for (const pending of reads) {
        void attempt(pending).then((outcome) => {
          retrying--;
          finish(pending, outcome);
          settle();
        });
      }
    },
  };
}
