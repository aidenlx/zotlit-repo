import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";

import {
  refreshCitationStyles,
  restoreDefaultDocument,
  unpackBundledPartials,
} from "./document-actions.ts";

it.effect.each([true, false])(
  "restores Default only after the reader confirms: %s",
  (confirmed) =>
    Effect.gen(function* () {
      const order: string[] = [];
      let source = "Current";
      yield* restoreDefaultDocument({
        confirm: Effect.succeed(confirmed),
        save: Effect.sync(() => void order.push("save")),
        beginDraft: () => void order.push("begin-draft"),
        openDraft: Effect.sync(() => void order.push("open-draft")),
        restore: Effect.sync(() => void order.push("restore")),
        source: Effect.succeed("Built-in Default"),
        applySource: (value) => {
          order.push("apply-source");
          source = value;
        },
      });

      expect(order).toEqual(
        confirmed
          ? ["save", "begin-draft", "open-draft", "restore", "apply-source"]
          : [],
      );
      expect(source).toBe(confirmed ? "Built-in Default" : "Current");
    }),
);

it.effect(
  "unpacks bundled partials, drops their source, and reports the outcome",
  () =>
    Effect.gen(function* () {
      const bundled = [
        { name: "authors", source: "Authors" },
        { name: "venue-line", source: "Venue" },
      ];
      const plan = vi.fn((input: readonly (typeof bundled)[number][]) =>
        Effect.succeed(input.map(({ name }) => ({ name }))),
      );
      const unpack = vi.fn(() =>
        Effect.succeed({
          dropped: ["authors", "venue-line"],
          notices: ["authors written", "venue-line kept"],
        }),
      );
      const dropped: string[][] = [];
      const notices: string[] = [];

      yield* unpackBundledPartials({
        readOnly: false,
        bundled,
        plan,
        unpack,
        dropped: (outcome) => outcome.dropped,
        drop: (names) => void dropped.push([...names]),
        notices: (outcome) => outcome.notices,
        notify: (message) => Effect.sync(() => void notices.push(message)),
      });

      expect(plan).toHaveBeenCalledWith(bundled);
      expect(unpack).toHaveBeenCalledWith([
        { name: "authors" },
        { name: "venue-line" },
      ]);
      expect(dropped).toEqual([["authors", "venue-line"]]);
      expect(notices).toEqual(["authors written", "venue-line kept"]);
    }),
);

it.effect.each([
  { readOnly: true, bundled: [{ name: "authors" }] },
  { readOnly: false, bundled: [] },
])("leaves bundled partials alone for $readOnly / $bundled", (input) =>
  Effect.gen(function* () {
    const plan = vi.fn(() => Effect.succeed([]));
    yield* unpackBundledPartials({
      ...input,
      plan,
      unpack: () => Effect.succeed({ dropped: [] }),
      dropped: (outcome) => outcome.dropped,
      drop: vi.fn(),
      notices: () => [],
      notify: () => Effect.void,
    });
    expect(plan).not.toHaveBeenCalled();
  }),
);

it.effect("clears the unavailable Citation Styles status after recovery", () =>
  Effect.gen(function* () {
    let failed = true;
    let state: {
      readonly list: readonly string[];
      readonly unavailable: boolean;
    } = {
      list: [],
      unavailable: false,
    };
    const refresh = () =>
      refreshCitationStyles({
        read: failed ? Effect.fail("Unavailable") : Effect.succeed(["apa.csl"]),
        available: (list) => {
          state = { list, unavailable: false };
        },
        unavailable: () => {
          state = { ...state, unavailable: true };
        },
        report: () => Effect.void,
      });

    yield* refresh();
    expect(state).toEqual({ list: [], unavailable: true });
    failed = false;
    yield* refresh();
    expect(state).toEqual({ list: ["apa.csl"], unavailable: false });
  }),
);
