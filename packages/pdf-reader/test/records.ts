import type { ReaderLogRecord } from "#/core/index.ts";
import type { SourceEvent } from "#/obsidian/source-state.ts";

import { within } from "#test/reader.ts";

/**
 * Takes the log records of a reader layer, and waits for the next record that
 * matches: the step a source view took on an event, or any record.
 */
export function recordWaiter() {
  const records: ReaderLogRecord[] = [];
  const waiters = new Set<{
    readonly match: (record: ReaderLogRecord) => boolean;
    readonly resolve: () => void;
  }>();
  const log = (record: ReaderLogRecord): void => {
    records.push(record);
    for (const waiter of waiters) {
      if (!waiter.match(record)) continue;
      waiters.delete(waiter);
      waiter.resolve();
    }
  };
  const logged = (
    label: string,
    match: (record: ReaderLogRecord) => boolean,
  ): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    waiters.add({ match, resolve });
    return within(label, promise);
  };
  const step = (event: SourceEvent["kind"]): Promise<void> =>
    logged(`the ${event} step`, ({ fields }) => fields["event"] === event);
  return { records, log, logged, step };
}
