import type { ProfileRegistry } from "#obsidian/profile/service.ts";
import type {
  CompiledTemplates,
  TemplateFailure,
} from "#obsidian/template/service.ts";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect, vi } from "vitest";

import { citekeysToCiteTemplateData } from "@zotlit/db";
import type { CiteRef } from "@zotlit/db";
import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { inlineCitation } from "@zotlit/templates";
import { TemplateFacade } from "@zotlit/templates/facade";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";

import { renderCitation } from "./citation.ts";

import { templatesReady } from "#__fixtures__/compiled-templates.ts";
import { profileRuntimeOf } from "#__fixtures__/profile.ts";
import { profilesReady } from "#__fixtures__/profile/registry.ts";
import { createTemplateHost } from "#__fixtures__/template.ts";
import { CITATION_TEMPLATE_SOURCE } from "#core/template/defaults.ts";
import { Profile } from "#obsidian/profile/service.ts";
import { Template } from "#obsidian/template/service.ts";

function citationLayer(
  render: (refs: readonly CiteRef[], variant: "main" | "alt") => string,
  loaded: { template?: boolean; profile?: boolean } = {},
) {
  return Layer.mergeAll(
    Layer.mock(Template, {
      ...((loaded.template ?? true)
        ? templatesReady()
        : fixedLoad<CompiledTemplates, TemplateFailure>({ state: "running" })),
      renderCitation: (refs, variant) =>
        Effect.sync(() => render(refs, variant)),
    }),
    Layer.mock(Profile, {
      ...((loaded.profile ?? true)
        ? profilesReady()
        : fixedLoad<ProfileRegistry, TemplateFailure>({ state: "running" })),
    }),
  );
}

function citationTemplate(source = CITATION_TEMPLATE_SOURCE) {
  const facade = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
  facade.define("citation", source, "liquid");
  return (refs: readonly CiteRef[], variant: "main" | "alt") =>
    inlineCitation(
      facade.render("citation", citekeysToCiteTemplateData(refs, variant)),
    );
}

describe("renderCitation", () => {
  it.effect.each([
    ["the template is", { template: false }],
    ["the Profiles are", { profile: false }],
  ] as const)("says that %s loading", ([, loaded]) =>
    Effect.gen(function* () {
      const render = vi.fn(() => "");
      const result = yield* renderCitation(
        [{ citationKey: "root2024" }],
        "main",
      ).pipe(Effect.provide(citationLayer(render, loaded)));
      expect(result).toEqual({ kind: "loading" });
      expect(render).not.toHaveBeenCalled();
    }),
  );

  it.effect("tells a failed template start from one that still loads", () =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      yield* Effect.acquireDisposable(
        Effect.sync(() =>
          vi.spyOn(host.vault, "getFolderByPath").mockImplementation(() => {
            throw new Error("Vault unavailable");
          }),
        ),
      );
      const { runtime } = yield* profileRuntimeOf(host);
      const answer = yield* Effect.promise(() =>
        runtime.runPromise(
          renderCitation([{ citationKey: "root2024" }], "main"),
        ),
      );
      expect(answer).toEqual({ kind: "failed", reason: "Vault unavailable" });
    }),
  );

  it.effect("hands the variant to a document that branches on zt.variant", () =>
    Effect.gen(function* () {
      const layer = citationLayer(
        citationTemplate(
          "{% if zt.variant == 'alt' %}~{{ zt.citations[0].item.citationKey }}~" +
            "{% else %}<{{ zt.citations[0].item.citationKey }}>{% endif %}",
        ),
      );
      const render = (variant: "main" | "alt") =>
        renderCitation([{ citationKey: "smith2024" }], variant).pipe(
          Effect.provide(layer),
        );
      const renderResult = yield* render("main");
      expect(renderResult).toEqual({ kind: "text", text: "<smith2024>" });
      const altRender = yield* render("alt");
      expect(altRender).toEqual({ kind: "text", text: "~smith2024~" });
    }),
  );
});
