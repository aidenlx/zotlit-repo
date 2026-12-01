import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";

import { Effect, Stream } from "effect";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";

import type {
  CitationLookupAnswer,
  CitationLookupRequest,
} from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type {
  CitationLookupObservation,
  CitationLookupStatus,
  CitationLookupState,
} from "#obsidian/citation-index/lookup-service.ts";

type LookupService = CitationLookup["Service"];

export class CitationLookupStub implements LookupService {
  statusValue: CitationLookupStatus = "fresh";
  readonly current = Effect.sync(() => ({ status: this.statusValue, revision: String(this.#revision), stopped: false }));
  #revision = 0;
  readonly #events = testEvent<CitationLookupState>();
  readonly changes = Stream.suspend(() => this.#events.stream.pipe(Stream.prepend([{status: this.statusValue, revision: String(this.#revision), stopped: false}])));
  readonly invalidated = this.#events.stream.pipe(Stream.map(() => undefined));
  readonly #answer;
  readonly #deliveries = new Set<Promise<void>>();

  get pending(): boolean {
    return this.#deliveries.size > 0;
  }
  async settle(): Promise<void> {
    await Promise.all(this.#deliveries);
  }
  readonly #refresh = new Set<() => void>();


  constructor(
    answer: (
      request: CitationLookupRequest,
    ) => CitationLookupAnswer | null | Promise<CitationLookupAnswer | null>,
  ) {
    this.#answer = answer;
  }

  get activeObservations(): number {
    return this.#refresh.size;
  }

  readonly whenResolved = Effect.void;

  read(request: CitationLookupRequest) {
    return Effect.tryPromise({
      try: async (signal) => {
        signal.throwIfAborted();
        const answer = await this.#answer(request);
        signal.throwIfAborted();
        if (!answer) throw new Error("Citation Lookup is unavailable");
        return answer;
      },
      catch: (cause) => DbUnavailable.make({ message: cause instanceof Error ? cause.message : String(cause) }),
    });
  }

  citedItems(request: Omit<CitationLookupRequest, "indexedKeys">) {
    return Effect.map(this.read(request), (answer) => [
      ...new Set([
        ...(request.citekeys ?? []).flatMap((citekey) => {
          const resolved = answer.resolve(citekey);
          return resolved.kind === "unique" ? [resolved.item.indexedKey] : [];
        }),
        ...(request.annotationKeys ?? []).flatMap((key) => {
          const parent = answer.parentOfAnnotation(key);
          return parent ? [parent.indexedKey] : [];
        }),
      ]),
    ]);
  }

  refresh(): void {
    this.#revision++;
    for (const refresh of this.#refresh) refresh();
    this.#events.emit({status: this.statusValue, revision: String(this.#revision), stopped: false});
  }

  observe(changed: () => void): Effect.Effect<CitationLookupObservation> {
    return Effect.sync(() => this.#observe(changed));
  }

  #observe(changed: () => void): CitationLookupObservation {
    let current: CitationLookupObservation["current"] = null;
    let request: CitationLookupRequest | null = null;
    let identity: string | undefined;
    let generation = 0;
    let disposed = false;
    let settle: ((answer: CitationLookupAnswer | null) => void) | undefined;
    const refresh = (): void => {
      if (!request || disposed) return;
      const turn = ++generation;
      settle?.(null);
      const pending = Promise.withResolvers<CitationLookupAnswer | null>();
      settle = pending.resolve;
      const previous = current?.value;
      current = previous
        ? { value: previous, status: "revalidating", settled: pending.promise }
        : null;
      changed();
      const delivery = Promise.resolve()
        .then(() => this.#answer(request!))
        .then(
          (answer) => {
            if (disposed || generation !== turn) return;
            if (answer === null) return;
            current = {
              value: answer,
              status: "fresh",
              settled: Promise.resolve(answer),
            };
            pending.resolve(answer);
            changed();
          },
          () => {
            if (disposed || generation !== turn) return;
            current = previous
              ? {
                  value: previous,
                  status: "failed",
                  settled: Promise.resolve(previous),
                }
              : null;
            pending.resolve(previous ?? null);
            changed();
          },
        );
      this.#deliveries.add(delivery);
      void delivery.finally(() => this.#deliveries.delete(delivery));
    };
    this.#refresh.add(refresh);
    return {
      get current() {
        return current;
      },
      set(next) {
        const selected = {
          citekeys: [...new Set(next.citekeys ?? [])].sort(),
          indexedKeys: [...new Set(next.indexedKeys ?? [])].sort(),
          annotationKeys: [...new Set(next.annotationKeys ?? [])].sort(),
        };
        const key = JSON.stringify(selected);
        if (disposed || identity === key) return;
        identity = key;
        request = selected;
        refresh();
      },
      [Symbol.dispose]: () => {
        disposed = true;
        generation += 1;
        settle?.(null);
        current = null;
        this.#refresh.delete(refresh);
      },
    };
  }
}

const observedStubs = new Set<CitationLookupStub>();

export async function lookupObservationsDelivered(): Promise<void> {
  await Promise.all([...observedStubs].map((stub) => stub.settle()));
}

export function lookupObservation(
  answer: ConstructorParameters<typeof CitationLookupStub>[0],
  changed: () => void,
  released: () => void = () => undefined,
): CitationLookupObservation {
  const stub = new CitationLookupStub(answer);
  observedStubs.add(stub);
  const observation = Effect.runSync(stub.observe(changed));
  return {
    get current() {
      return observation.current;
    },
    set: (request) => observation.set(request),
    [Symbol.dispose]() {
      observation[Symbol.dispose]();
      observedStubs.delete(stub);
      released();
    },
  };
}
