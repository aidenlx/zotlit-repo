import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { scanNote } from "@zotlit/citations/worker/citation-index/scan-note.ts";
import type { CiteRef } from "@zotlit/db";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";

import { citationTemplateOf } from "./citation-template.ts";

import { templatesReady } from "#__fixtures__/compiled-templates.ts";
import { profilesReady } from "#__fixtures__/profile/registry.ts";
import {
  InertTemplateError,
  TemplateRenderError,
} from "#core/template/errors.ts";
import { Profile } from "#obsidian/profile/service.ts";
import { Template } from "#obsidian/template/service.ts";

async function openTemplate(
  render: (refs: readonly CiteRef[], variant: "main" | "alt") => string,
) {
  const stack = new AsyncDisposableStack();
  const runtime = buildRuntime(
    Layer.mergeAll(
      Layer.mock(CitationParse, {
        parse: (request) =>
          Effect.succeed({ ...request, record: scanNote(request.text) }),
      }),
      Layer.mock(Template, {
        ...templatesReady(),
        renderCitation: (refs, variant) =>
          Effect.try({
            try: () => render(refs, variant),
            catch: (cause) =>
              TemplateRenderError.make({ message: String(cause), cause }),
          }),
      }),
      Layer.mock(Profile, { ...profilesReady() }),
    ),
    stack,
  );
  await runtime.context();
  const template = citationTemplateOf(
    effectBridge(runtime),
    runtime.runSync(Effect.context<Template | Profile | CitationParse>()),
  );
  return { template, dispose: () => stack.disposeAsync() };
}

it.effect("renders the main and the alt Citation Variant", () =>
  Effect.promise(async () => {
    const handle = await openTemplate((refs, variant) =>
      variant === "alt"
        ? `@${refs[0]!.citationKey}`
        : `[@${refs[0]!.citationKey}]`,
    );
    try {
      const refs = [{ citationKey: "smith2024" }];
      expect(await handle.template.renderCitation(refs, "main")).toEqual({
        kind: "text",
        text: "[@smith2024]",
      });
      expect(await handle.template.renderCitation(refs, "alt")).toEqual({
        kind: "text",
        text: "@smith2024",
      });
    } finally {
      await handle.dispose();
    }
  }),
);

it.effect(
  "answers an inert Citation Template with its message and throws other failures",
  () =>
    Effect.promise(async () => {
      const broken = new Error("engine failed");
      let fault: Error = InertTemplateError.make({
        message: "The Citation Template is inert",
      });
      const handle = await openTemplate(() => {
        throw fault;
      });
      try {
        const refs = [{ citationKey: "smith2024" }];
        expect(await handle.template.renderCitation(refs, "main")).toEqual({
          kind: "inert",
          message: "The Citation Template is inert",
        });
        fault = broken;
        await expect(
          handle.template.renderCitation(refs, "main"),
        ).rejects.toThrow(broken);
      } finally {
        await handle.dispose();
      }
    }),
);
