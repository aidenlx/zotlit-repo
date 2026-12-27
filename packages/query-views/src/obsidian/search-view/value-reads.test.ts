import type { ValuePlace } from "#core/search-input/caret.ts";
import type {
  SearchValuesReply,
  SearchValuesRequest,
} from "#worker/item-query/search-values.ts";
import type { SearchValues } from "#worker/item-query/value-counts.ts";
import { Effect, Layer } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vitest";

import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";

import { makeValueReads } from "./value-reads.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { caretPlace } from "#core/search-input/caret.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

async function setup() {
  const asked: SearchValuesRequest[] = [];
  const answers: ((reply: SearchValuesReply) => void)[] = [];
  const searchValues = (request: SearchValuesRequest) =>
    Effect.callback<SearchValuesReply>((resume) => {
      asked.push(request);
      answers.push((reply) => resume(Effect.succeed(reply)));
    });
  const context = await Effect.runPromise(
    Layer.build(
      Layer.mergeAll(
        layerUnreadViewServices,
        Layer.mock(QueryService, { searchValues }),
      ) as Layer.Layer<ViewServices>,
    ).pipe(Effect.scoped),
  );
  const registry = makeViewRegistry(context, { idleTTL: 0 });
  const tasks = makeViewRunner(registry);
  const pages = Atom.make<CloudPages | null>(null);
  const reads = makeValueReads(registry, tasks, {
    asks: () => {
      const cloudPages = registry.get(pages);
      return { searchKinds: ["item"], ...(cloudPages && { cloudPages }) };
    },
    pages,
  });
  return {
    asked: () => asked.map(({ key, typed }) => `${key}:${typed}`),
    ask: (text: string) =>
      reads.ask(caretPlace(text, text.length) as ValuePlace),
    again: () => reads.again(),
    openPopup(text: string) {
      const ask = () => reads.ask(caretPlace(text, text.length) as ValuePlace);
      registry.subscribe(reads.read, ask);
      ask();
    },
    findPages: (found: CloudPages) => registry.set(pages, found),
    answer: (at: number, values: SearchValues) =>
      vi.waitFor(() => {
        const answer = answers[at];
        if (!answer) throw new Error(`question ${at} is not there yet`);
        answer({ kind: "result", values });
      }),
    shown: () => registry.get(reads.read),
    [Symbol.asyncDispose]: async () => {
      reads[Symbol.dispose]();
      await tasks[Symbol.asyncDispose]();
      registry.dispose();
    },
  };
}

const tags = (cut: boolean, ...values: string[]): SearchValues => ({
  key: "tag",
  cut,
  values: values.map((value) => ({ value, papers: 1 })),
});

it("drops the answer to an older question", async () => {
  await using reads = await setup();
  reads.ask("tag:");
  reads.ask("type:");
  const types: SearchValues = { key: "type", values: [] };
  await reads.answer(1, types);
  await reads.answer(0, tags(false, "method"));
  await vi.waitFor(() =>
    expect(reads.shown()).toMatchObject({ values: types, reading: false }),
  );
});

it("asks again while a person types only when the answer left values out, or the library changed", async () => {
  await using reads = await setup();
  const settled = () =>
    vi.waitFor(() => expect(reads.shown()?.reading).toBe(false));
  reads.ask("tag:");
  reads.ask("tag:m");
  await reads.answer(0, tags(true, "method"));
  await settled();
  reads.ask("tag:me");
  expect(reads.shown()).toMatchObject({
    values: tags(true, "method"),
    reading: true,
  });
  await reads.answer(1, tags(false, "method", "memory"));
  await settled();
  reads.ask("tag:mem");
  reads.again();
  reads.ask("tag:memo");
  await vi.waitFor(() =>
    expect(reads.asked()).toEqual(["tag:", "tag:me", "tag:memo"]),
  );
});

it("reads the values again in an open popup when the PDF pages of its words arrive", async () => {
  await using reads = await setup();
  reads.openPopup("recall tag:m");
  await reads.answer(0, tags(false));
  await vi.waitFor(() => expect(reads.shown()?.reading).toBe(false));
  reads.findPages({
    pages: [],
    state: { _tag: "Ready", updating: false },
    cut: false,
  });
  await reads.answer(1, tags(false, "method"));
  await vi.waitFor(() =>
    expect(reads.shown()).toMatchObject({
      values: tags(false, "method"),
      reading: false,
    }),
  );
  expect(reads.asked()).toEqual(["tag:m", "tag:m"]);
});
