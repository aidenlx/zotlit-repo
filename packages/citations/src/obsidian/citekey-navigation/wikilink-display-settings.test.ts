import { it } from "@effect/vitest";
import { Effect, Fiber, Queue } from "effect";
import { describe, expect, vi } from "vitest";

import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";

import { WikilinkDisplaySettings } from "./wikilink-display-settings.ts";

import { settingsOf } from "#__fixtures__/settings.ts";

const following = Effect.fnUntraced(function* (
  overrides: Partial<Settings> = {},
) {
  const settings = yield* settingsOf({
    plugin: {
      loadData: () => Promise.resolve(null),
      saveData: () => Promise.resolve(),
    },
  });
  yield* settings.update(overrides);
  const display = new WikilinkDisplaySettings();
  const handled = yield* Queue.unbounded<void>();
  const apply = display.apply.bind(display);
  let seeded = false;
  vi.spyOn(display, "apply").mockImplementation((next) => {
    const changed = apply(next);
    if (!seeded || !changed) Queue.offerUnsafe(handled, undefined);
    seeded = true;
    return changed;
  });
  let redraws = 0;
  const fiber = yield* forkEach(display.redraws(settings.changes), () => {
    redraws++;
    Queue.offerUnsafe(handled, undefined);
  });
  yield* Queue.take(handled);
  return {
    display,
    redraws: () => redraws,
    stop: Fiber.interrupt(fiber),
    set: (next: Partial<Settings>) => settings.update(next),
    update: (next: Partial<Settings>) =>
      Effect.andThen(settings.update(next), Queue.take(handled)),
  };
});

describe("WikilinkDisplaySettings", () => {
  it.effect("seeds from the first snapshot without asking for a redraw", () =>
    Effect.gen(function* () {
      const { display, redraws } = yield* following({
        "citation.wikilink-citations": true,
      });

      expect(display.enabled).toBe(true);
      expect(redraws()).toBe(0);
    }),
  );

  it.effect(
    "shows wikilinks only while their source and formatted presentation are on",
    () =>
      Effect.gen(function* () {
        const { display, update } = yield* following({
          "citation.wikilink-citations": true,
          "citation.show-formatted": true,
        });

        yield* update({ "citation.show-formatted": false });
        expect(display.enabled).toBe(false);

        yield* update({
          "citation.show-formatted": true,
          "citation.wikilink-citations": false,
        });
        expect(display.enabled).toBe(false);
      }),
  );

  it.effect(
    "asks for a redraw when a later snapshot changes what a link displays",
    () =>
      Effect.gen(function* () {
        const { redraws, update } = yield* following({
          "citation.wikilink-citations": false,
        });

        yield* update({ "citation.wikilink-citations": true });
        expect(redraws()).toBe(1);

        yield* update({ "citation.show-formatted": false });
        expect(redraws()).toBe(2);
      }),
  );

  it.effect("stays quiet for a setting neither surface reads", () =>
    Effect.gen(function* () {
      const { redraws, update } = yield* following();

      yield* update({ "citation.pandoc-citations": false });
      expect(redraws()).toBe(0);
    }),
  );

  it.effect("takes the click while Citations stay closed as links", () =>
    Effect.gen(function* () {
      const { display, redraws, update } = yield* following({
        "citation.open-as-links": true,
      });
      expect(display.clickIntercepted).toBe(false);

      yield* update({ "citation.open-as-links": false });

      expect(display.clickIntercepted).toBe(true);
      expect(redraws()).toBe(1);
    }),
  );

  it.effect("reads the click apart from the Hover Action", () =>
    Effect.gen(function* () {
      const { display } = yield* following({
        "citation.hover-action": "off",
      });

      expect(display.popoverHover).toBe(false);
      expect(display.clickIntercepted).toBe(true);
    }),
  );

  it.effect("stops following once its consumer is interrupted", () =>
    Effect.gen(function* () {
      const { display, redraws, stop, set } = yield* following();

      yield* stop;
      yield* set({ "citation.wikilink-citations": true });

      expect(display.enabled).toBe(false);
      expect(redraws()).toBe(0);
    }),
  );
});
