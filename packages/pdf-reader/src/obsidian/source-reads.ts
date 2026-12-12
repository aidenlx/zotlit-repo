import type { RangedDocumentSource } from "#/core/index.ts";
import type { ReadStall, SourceLog } from "#/obsidian/source-state.ts";

import { logSource, SILENCE_LIMIT_MS } from "#/obsidian/source-state.ts";

export interface ReadEvents {
  stalled(stall: ReadStall | null): void;
  changed(): void;
  received(bytes: number): void;
  silent(): void;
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
  host: SourceLog,
): WatchedReads {
  const stalled = new Set<PendingRead>();
  let retrying = 0;
  let waiting = 0;
  let countdown: ReturnType<typeof setTimeout> | undefined;

  const restartCountdownWhileWaiting = (): void => {
    clearTimeout(countdown);
    countdown =
      waiting > 0
        ? setTimeout(() => events.silent(), SILENCE_LIMIT_MS)
        : undefined;
  };

  const asked = (count: number): void => {
    waiting += count;
    if (countdown === undefined) restartCountdownWhileWaiting();
  };

  const answered = (outcome: Outcome): void => {
    waiting--;
    const bytesArrived = outcome.ok;
    if (bytesArrived || waiting === 0) restartCountdownWhileWaiting();
  };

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
    if (outcome.ok) {
      events.received(outcome.bytes.byteLength);
      pending.resolve(outcome.bytes);
    } else if (pending.signal.aborted) pending.reject(outcome.cause);
    else {
      stalled.add(pending);
      logSource(host, "A read stalled", {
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
    asked(1);
    void (async () => {
      let outcome = await attempt(pending);
      if (!outcome.ok && !signal.aborted && !NO_RETRY.has(outcome.reason)) {
        logSource(host, "Retrying a failed read", {
          offset,
          length,
          reason: outcome.reason,
        });
        outcome = await attempt(pending);
      }
      answered(outcome);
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
      logSource(host, "Retrying stalled reads", { reads: reads.length });
      retrying += reads.length;
      asked(reads.length);
      for (const pending of reads) {
        void attempt(pending).then((outcome) => {
          retrying--;
          answered(outcome);
          finish(pending, outcome);
          settle();
        });
      }
    },
  };
}
