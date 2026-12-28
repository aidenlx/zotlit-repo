import { it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber } from "effect";
import { describe, expect, onTestFinished, vi } from "vitest";

import { citekeysToCiteTemplateData } from "@zotlit/db";

import { createTemplateHost, templateOf } from "#__fixtures__/template.ts";
import {
  InertTemplateError,
  plainTemplateError,
} from "#core/template/errors.ts";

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

const refusal = <A, E>(artifact: string, effect: Effect.Effect<A, E>) =>
  Effect.exit(effect).pipe(
    Effect.map((exit) => {
      expect(
        Exit.isFailure(exit),
        `${artifact} ran while JavaScript Templates are off`,
      ).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(plainTemplateError(Cause.squash(exit.cause))).toBeInstanceOf(
          InertTemplateError,
        );
      }
    }),
  );

describe("JavaScript Templates off", () => {
  it.effect(
    "compiles and runs no dynamic code, and rejects each inert artifact",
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

        yield* refusal(
          ETA_PROFILE,
          template.getLiteratureNoteTemplate("zotlit-profile.eta.md"),
        );
        yield* refusal(ETA_PARTIAL, template.render("summary", data));
        yield* refusal(
          ETA_CITATION,
          template.renderCitation([{ citationKey: "smith2024" }], "main"),
        );
        yield* refusal(LEGACY_ETA_NOTE, template.render("note", data));
        yield* refusal(
          "an Eta Profile draft",
          template.renderLiteratureNoteTemplateSource(VAULT[ETA_PROFILE], data),
        );
        yield* refusal(
          "an Eta partial draft",
          template.renderPartialSource(VAULT[ETA_PARTIAL], data, {
            name: "draft",
          }),
        );
        yield* refusal(
          "an Eta Citation Template draft",
          template.renderCitationSource(
            VAULT[ETA_CITATION],
            citekeysToCiteTemplateData([{ citationKey: "smith2024" }], "main"),
          ),
        );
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

describe("JavaScript Templates switch", () => {
  it.effect(
    "gives the new permission in the loaded templates while the folder still compiles",
    () =>
      Effect.gen(function* () {
        const host = createTemplateHost(VAULT);
        const template = yield* templateOf(host);
        yield* template.setJavascriptTemplatesEnabled(true);
        const read = Promise.withResolvers<void>();
        host.vault.cachedRead.mockImplementation(async (file) => {
          await read.promise;
          return host.vault.contents.get(file.path) ?? "";
        });

        const turnOff = yield* template
          .setJavascriptTemplatesEnabled(false)
          .pipe(Effect.forkChild({ startImmediately: true }));
        const loaded = yield* template.outcome;
        const drawn =
          loaded.state === "ready" && loaded.value.javascriptTemplatesEnabled;
        read.resolve();
        yield* Fiber.join(turnOff);

        expect(
          drawn,
          "a settings tab drawn before the folder compiled shows the permission before the switch",
        ).toBe(false);
        const enabled = yield* template.javascriptTemplatesEnabled;
        expect(enabled).toBe(false);
      }),
  );
});
