import { Effect } from "effect";
import { expect, it } from "vitest";

import { headlessEditor } from "./__fixtures__.ts";
import { applyTemplateCompletion } from "./completion.ts";
import type { Suggestion } from "./suggestions.ts";
import { suggestions } from "./suggestions.ts";

const CALL = '{% render "';

function newPartialCompletion(name: string | null) {
  const { view, text } = headlessEditor({
    doc: CALL,
    selection: { anchor: CALL.length },
  });
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const answered = Promise.withResolvers<void>();
  const result = suggestions(CALL, CALL.length, {
    root: "note",
    partials: [],
    createPartial: {
      label: "New partial…",
      detail: "Create a partial and insert it here.",
      run: () => Effect.promise(() => promise),
      start: (flow, write) =>
        void Effect.runPromise(flow).then((text) => {
          write(text);
          answered.resolve();
        }),
    },
  })!;
  const option = result.options.find(
    (candidate): candidate is Suggestion =>
      candidate.category === "new-partial",
  )!;
  return {
    view,
    text,
    apply: () => applyTemplateCompletion(view, result, option),
    settle: async () => {
      resolve(name);
      await answered.promise;
    },
  };
}

it("writes the created name into the call the completion was opened on", async () => {
  const flow = newPartialCompletion("venue-line");

  expect(flow.apply()).toBe(false);
  await flow.settle();

  expect(flow.text()).toBe('{% render "venue-line" with zt as zt %}');
});

it("leaves the source alone when the prompt is dismissed", async () => {
  const flow = newPartialCompletion(null);

  flow.apply();
  await flow.settle();

  expect(flow.text()).toBe(CALL);
});

it("drops the edit when the document changed under the prompt", async () => {
  const flow = newPartialCompletion("venue-line");

  flow.apply();
  flow.view.dispatch({ changes: { from: 0, insert: "Heading\n" } });
  await flow.settle();

  expect(flow.text()).toBe(`Heading\n${CALL}`);
});
