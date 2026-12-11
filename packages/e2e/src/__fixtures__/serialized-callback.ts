import { runInNewContext } from "node:vm";

export async function serializationProbe() {
  const callback = async ({ value }: { value: number }) => {
    function increment(input: number): number { return input + 1; }
    class Counter {
      readonly #value: number;
      constructor(value: number) { this.#value = value; }
      read() { return this.#value; }
    }
    const counter = new Counter(increment(value));
    let disposed = false;
    {
      await using resource = {
        // oxlint-disable-next-line zotlit-services/sync-async-dispose -- the probe checks that an async disposer survives serialization
        [Symbol.asyncDispose]: async () => { disposed = true; },
      };
      void resource;
    }
    return { value: counter?.read(), disposed };
  };
  const returned: unknown = await runInNewContext(`(${callback.toString()})(context)`, { context: { value: 41 } });
  return returned;
}
