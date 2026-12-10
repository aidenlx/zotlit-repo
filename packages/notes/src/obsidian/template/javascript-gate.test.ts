import { it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { describe, expect, onTestFinished, vi } from "vitest";

import { citekeysToCiteTemplateData } from "@zotlit/db";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { createTemplateHost, templateOf } from "#__fixtures__/template.ts";

function profileDocument(id: string, manifest: string, body: string): string {
  return `---
id: ${id}
name: ${id}
version: 1.0.0
author: ZotLit
description: ${id} fixture
contract: 1
filename: "{{ zt.title }}"
${manifest}---
${body}
--- zotlit:annotation ---
Annotation`;
}

const ETA_PROFILE = "templates/zotlit-profile.eta.md";
const SCRIPTED_PROFILE = "templates/zotlit-profile.scripted.md";
const ETA_PARTIAL = "templates/zotlit-partial.summary.md";
const ETA_CITATION = "templates/zotlit-citation.md";
const LEGACY_ETA_NOTE = "templates/zotlit-note.eta.md";
const BUNDLED_PROFILE = "templates/zotlit-profile.bundled.md";

const VAULT = {
  [ETA_PROFILE]: profileDocument("eta", "language: eta\n", "# <%= zt.title %>"),
  [SCRIPTED_PROFILE]: profileDocument(
    "scripted",
    "frontmatter:\n  - key: scripted\n    merge: replace\n    js: zt.title + '!'\n",
    "# {{ zt.title }}",
  ),
  [BUNDLED_PROFILE]: profileDocument(
    "bundled",
    "partials:\n  - name: shared\n    language: liquid\n    source: Shared\nfrontmatter:\n  - key: bundledScript\n    merge: replace\n    js: zt.title + '?'\n",
    "# {{ zt.title }}",
  ),
  [ETA_PARTIAL]: "---\nlanguage: eta\n---\nSummary <%= zt.title %>",
  [ETA_CITATION]: "---\nlanguage: eta\n---\n<%= zt.citations.length %>",
  [LEGACY_ETA_NOTE]: "Note <%= zt.title %>",
};

function failureText(error: unknown): string {
  if (error instanceof Error)
    return `${error.message} ${failureText(error.cause)}`;
  return typeof error === "string" ? error : "";
}

/** The failure of an operation on an inert artifact, as text. */
const refusal = <A, E>(artifact: string, effect: Effect.Effect<A, E>) =>
  Effect.exit(effect).pipe(
    Effect.map((exit) => {
      expect(
        Exit.isFailure(exit),
        `${artifact} ran while JavaScript Templates are off`,
      ).toBe(true);
      return Exit.isFailure(exit) ? failureText(Cause.squash(exit.cause)) : "";
    }),
  );

const inert = (path: string) => m.settings_template_inert_eta({ path });

describe("JavaScript Templates off", () => {
  it.effect(
    "compiles and runs no dynamic code, and names each inert artifact",
    () =>
      Effect.gen(function* () {
        const compiled = vi.spyOn(globalThis, "Function");
        const evaluated = vi.spyOn(globalThis, "eval");
        onTestFinished(() => {
          compiled.mockRestore();
          evaluated.mockRestore();
        });
        const template = yield* templateOf(createTemplateHost(VAULT));
        const data = { title: "Paper" };

        const profile = yield* refusal(
          ETA_PROFILE,
          template.getLiteratureNoteTemplate("zotlit-profile.eta.md"),
        );
        expect(profile).toContain(inert(ETA_PROFILE));
        const partial = yield* refusal(
          ETA_PARTIAL,
          template.render("summary", data),
        );
        expect(partial).toContain(inert(ETA_PARTIAL));
        const citation = yield* refusal(
          ETA_CITATION,
          template.renderCitation([{ citationKey: "smith2024" }], "main"),
        );
        expect(citation).toContain(inert(ETA_CITATION));
        const legacy = yield* refusal(
          LEGACY_ETA_NOTE,
          template.render("note", data),
        );
        expect(legacy).toContain(inert(LEGACY_ETA_NOTE));
        const profileDraft = yield* refusal(
          "an Eta Profile draft",
          template.renderLiteratureNoteTemplateSource(VAULT[ETA_PROFILE], data),
        );
        expect(profileDraft).toContain(inert("source override"));
        const partialDraft = yield* refusal(
          "an Eta partial draft",
          template.renderPartialSource(VAULT[ETA_PARTIAL], data, {
            name: "draft",
          }),
        );
        expect(partialDraft).toContain(
          inert("templates/zotlit-partial.draft.md"),
        );
        const citationDraft = yield* refusal(
          "an Eta Citation Template draft",
          template.renderCitationSource(
            VAULT[ETA_CITATION],
            citekeysToCiteTemplateData([{ citationKey: "smith2024" }], "main"),
          ),
        );
        expect(citationDraft).toContain(inert(ETA_CITATION));
        const scripted = yield* template.getLiteratureNoteTemplate(
          "zotlit-profile.scripted.md",
        );
        expect(scripted?.frontmatter?.inertKeys).toEqual(["scripted"]);
        const bundled = yield* template.getLiteratureNoteTemplate(
          "zotlit-profile.bundled.md",
        );
        expect(
          bundled?.frontmatter?.inertKeys,
          "the facade of the bundled partials compiled a JavaScript field",
        ).toEqual(["bundledScript"]);
        const fields = yield* template.evaluateFrontmatterFields(
          [
            {
              key: "shout",
              expr: "zt.title.toUpperCase()",
              merge: "replace",
              language: "javascript",
            },
          ],
          data,
        );
        expect(fields).toMatchObject({ values: {}, inertKeys: ["shout"] });
        const validation = yield* template.validateFrontmatterExpr(
          "zt.title +",
          "javascript",
        );
        expect(validation).toBeNull();

        expect(
          compiled,
          "the plugin compiled dynamic code while JavaScript Templates are off",
        ).not.toHaveBeenCalled();
        expect(
          evaluated,
          "the plugin evaluated dynamic code while JavaScript Templates are off",
        ).not.toHaveBeenCalled();

        yield* template.setJavascriptTemplatesEnabled(true);
        const enabled = yield* template.render("summary", data);
        expect(enabled).toBe("Summary Paper");
        expect(compiled).toHaveBeenCalled();
      }),
  );
});
