import type { RangedDocumentSource, ReaderLogRecord } from "#/core/index.ts";
import type { ReadStall } from "#/obsidian/source-state.ts";
import { describe, expect, it } from "vitest";

import { watchReads } from "#/obsidian/source-reads.ts";

const BYTES = Uint8Array.from({ length: 256 }, (_, index) => index);

type Answer = Uint8Array | { readonly reason?: string };

function scripted(answers: Answer[]) {
  const calls: (readonly [number, number])[] = [];
  const source: RangedDocumentSource = {
    kind: "ranged",
    key: "cloud/a.pdf",
    name: "a.pdf",
    owner: "cloud",
    size: BYTES.length,
    read: async (offset, length, signal) => {
      calls.push([offset, length]);
      signal.throwIfAborted();
      const answer = answers.shift() ?? BYTES.slice(offset, offset + length);
      if (answer instanceof Uint8Array) return answer;
      throw Object.assign(new Error("read failed"), answer);
    },
  };
  return { source, calls };
}

function watched(source: RangedDocumentSource) {
  const events: (ReadStall | null | "changed-event")[] = [];
  const records: ReaderLogRecord[] = [];
  let arrival = Promise.withResolvers<void>();
  const arrive = (event: ReadStall | null | "changed-event") => {
    events.push(event);
    arrival.resolve();
    arrival = Promise.withResolvers();
  };
  const reads = watchReads(
    source,
    {
      stalled: arrive,
      changed: () => arrive("changed-event"),
      received: () => {},
    },
    { log: (record) => records.push(record) },
  );
  return { reads, events, records, next: () => arrival.promise };
}

function track<T>(promise: Promise<T>) {
  const state: { value?: T; error?: unknown; settled: boolean } = {
    settled: false,
  };
  promise.then(
    (value) => Object.assign(state, { value, settled: true }),
    (error: unknown) => Object.assign(state, { error, settled: true }),
  );
  return state;
}

const signal = () => new AbortController().signal;

describe("watchReads", () => {
  it("retries a failed read once at once and gives its bytes with no stall", async () => {
    const { source, calls } = scripted([{ reason: "offline" }]);
    const { reads, events } = watched(source);
    const bytes = await reads.source.read(16, 32, signal());
    expect(bytes).toEqual(BYTES.slice(16, 48));
    expect(calls).toEqual([
      [16, 32],
      [16, 32],
    ]);
    expect(events).toEqual([]);
  });

  it("stalls a read that fails again, keeps it pending, and gives its bytes when a retry passes", async () => {
    const { source, calls } = scripted([{}, { reason: "failed" }]);
    const { reads, events, next } = watched(source);
    const read = reads.source.read(0, 8, signal());
    const pending = track(read);
    await next();
    expect(events).toEqual(["failed"]);
    expect(pending.settled).toBe(false);
    reads.retry();
    expect(await read).toEqual(BYTES.slice(0, 8));
    expect(calls).toHaveLength(3);
    expect(events).toEqual(["failed", null]);
  });

  it.each(["gone", "refused", "stalled"] as const)(
    "stalls a read that fails with %s and does not retry it",
    async (reason) => {
      const { source, calls } = scripted([{ reason }]);
      const { reads, events, next } = watched(source);
      const pending = track(reads.source.read(0, 8, signal()));
      await next();
      expect(calls).toHaveLength(1);
      expect(events).toEqual([reason]);
      expect(pending.settled).toBe(false);
    },
  );

  it("tells the view when a read fails with changed and does not retry it", async () => {
    const { source, calls } = scripted([{ reason: "changed" }]);
    const { reads, events, next } = watched(source);
    const pending = track(reads.source.read(0, 8, signal()));
    await next();
    expect(calls).toHaveLength(1);
    expect(events).toEqual(["changed-event"]);
    expect(pending.settled).toBe(false);
  });

  it("keeps a buffer that pdf.js took from a second read: no detached or short chunk reaches the consumer", async () => {
    const kept = BYTES.slice(0, 64);
    const { source } = scripted([kept, kept, kept]);
    const { reads, events, next } = watched(source);
    const chunks: { readonly length: number; readonly detached: boolean }[] =
      [];
    const take = (bytes: Uint8Array) => {
      chunks.push({
        length: bytes.byteLength,
        detached: (bytes.buffer as ArrayBuffer).detached,
      });
      structuredClone(bytes, { transfer: [bytes.buffer] });
    };
    take(await reads.source.read(0, 64, signal()));
    expect(kept.buffer.detached).toBe(true);
    const second = reads.source.read(0, 64, signal());
    void second.then(take);
    await next();
    expect(events).toEqual(["failed"]);
    reads.retry();
    await second;
    expect(chunks).toEqual([
      { length: 64, detached: false },
      { length: 64, detached: false },
    ]);
  });

  it("neither retries nor reports an aborted read, and drops a stalled read when its signal aborts", async () => {
    const { source, calls } = scripted([]);
    const { reads, events } = watched(source);
    const aborted = new AbortController();
    aborted.abort(new Error("closed"));
    await expect(reads.source.read(0, 8, aborted.signal)).rejects.toThrow(
      "closed",
    );
    expect(calls).toHaveLength(1);
    expect(events).toEqual([]);

    const failing = scripted([{ reason: "gone" }]);
    const second = watched(failing.source);
    const closing = new AbortController();
    const reading = second.reads.source.read(0, 8, closing.signal);
    await second.next();
    closing.abort(new Error("closed"));
    await expect(reading).rejects.toThrow("closed");
    expect(failing.calls).toHaveLength(1);
    expect(second.events).toEqual(["gone", null]);
  });

  it("records each failed read it retries at once, each stall and each Try again at debug, with no key or name of the source", async () => {
    const { source } = scripted([
      { reason: "offline" },
      { reason: "failed" },
      { reason: "changed" },
    ]);
    const { reads, records, next } = watched(source);
    void reads.source.read(0, 8, signal());
    await next();
    const changed = next();
    reads.retry();
    await changed;
    expect(records).toEqual([
      {
        level: "debug",
        area: "source",
        message: "Retrying a failed read",
        fields: { offset: 0, length: 8, reason: "offline" },
      },
      {
        level: "debug",
        area: "source",
        message: "A read stalled",
        fields: { offset: 0, length: 8, reason: "failed" },
      },
      {
        level: "debug",
        area: "source",
        message: "Retrying stalled reads",
        fields: { reads: 1 },
      },
      {
        level: "debug",
        area: "source",
        message: "A read stalled",
        fields: { offset: 0, length: 8, reason: "changed" },
      },
    ]);
    expect(JSON.stringify(records)).not.toContain("a.pdf");
  });
});
