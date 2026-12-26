import { it } from "@effect/vitest";
import { Context, Effect, Fiber, Layer } from "effect";
import { expect } from "vitest";

import { makeGraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";

import { createTemplateHost, templateOver } from "#__fixtures__/template.ts";
import { Template } from "#obsidian/template/service.ts";

const NOTE = "templates/zotlit-note.liquid.md";

it.effect(
  "reads no template file until the plugin has started, then compiles the folder",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({ [NOTE]: "Vault {{ zt.title }}" });
      const graph = makeGraphBuilt();
      const context = yield* Layer.build(templateOver(host, graph.layer));
      const template = Context.get(context, Template);
      expect(host.vault.cachedRead).not.toHaveBeenCalled();
      const before = yield* template.outcome;
      expect(before).toEqual({ state: "waiting" });

      graph.settle();
      yield* template.wait;
      expect(host.vault.cachedRead).toHaveBeenCalled();
      const after = yield* template.outcome;
      expect(after).toMatchObject({
        state: "ready",
        value: { unrecognizedFiles: [], partials: [] },
      });
    }),
);

it.effect(
  "renders a note with the vault template when the render comes before the plugin has started",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({ [NOTE]: "Vault {{ zt.title }}" });
      const graph = makeGraphBuilt();
      const context = yield* Layer.build(templateOver(host, graph.layer));
      const template = Context.get(context, Template);
      const rendered = yield* template
        .render("note", { title: "Paper" })
        .pipe(Effect.forkChild({ startImmediately: true }));
      const note = yield* Fiber.join(rendered);
      expect(note).toBe("Vault Paper");
    }),
);
