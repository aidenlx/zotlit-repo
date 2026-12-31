import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { afterEach, vi } from "vitest";

import { hostFiles } from "./host-files.ts";

class FakeInput extends EventTarget {
  accept = "";
  files: readonly File[] = [];
  hide() {}
  click(): void {}
  remove(): void {}
}

function picker(userAnswers: (input: FakeInput) => void = () => {}) {
  const shown = new Set<FakeInput>();
  const click = vi.fn(userAnswers);
  class ShownInput extends FakeInput {
    override click = () => click(this);
    override remove = () => void shown.delete(this);
  }
  vi.stubGlobal("createEl", () => new ShownInput());
  vi.stubGlobal("activeDocument", {
    body: { append: (input: FakeInput) => shown.add(input) },
  });
  return { shown, click };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const files = hostFiles(({ name }) =>
  Effect.succeed({ kind: "saved", path: name }),
);

describe("choose", () => {
  it.effect("opens the picker in the call that starts it", () =>
    Effect.gen(function* () {
      const { shown, click } = picker();
      const context = yield* Effect.context<never>();
      const fiber = Effect.runForkWith(context)(files.choose(".md"));
      const [input] = shown;
      expect(input?.accept).toBe(".md");
      expect(click).toHaveBeenCalledOnce();
      yield* Fiber.interrupt(fiber);
      expect(shown.size).toBe(0);
    }),
  );

  it.effect("answers the chosen file", () =>
    Effect.gen(function* () {
      const chosen = new File(["# 笔记"], "profile.md");
      const { shown } = picker((input) => {
        input.files = [chosen];
        input.dispatchEvent(new Event("change"));
      });
      const file = yield* files.choose(".md");
      expect(file).toBe(chosen);
      expect(shown.size).toBe(0);
    }),
  );

  it.effect("answers null when the user closes the picker", () =>
    Effect.gen(function* () {
      const { shown } = picker((input) =>
        input.dispatchEvent(new Event("cancel")),
      );
      const file = yield* files.choose(".md");
      expect(file).toBeNull();
      expect(shown.size).toBe(0);
    }),
  );
});

it.effect.each([
  { name: "To read/2026: “new”?.csv", saved: "To read_2026_ “new”_.csv" },
  { name: "../../notes.csv", saved: ".._.._notes.csv" },
  { name: "阅读清单.csv", saved: "阅读清单.csv" },
])("saves $name under the file name $saved", ({ name, saved }) =>
  Effect.gen(function* () {
    const bytes = new Uint8Array();
    const outcome = yield* files.save({ name, type: "text/csv", bytes });
    expect(outcome).toEqual({ kind: "saved", path: saved });
  }),
);
