import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { profileServiceFixture as harness } from "#__fixtures__/profile/service.ts";

function profile(partials: Record<string, string>, body: string) {
  return `---
id: Bk3Qn7XvT2Lp
name: Books
version: 1.0.0
contract: 2
filename: "{{ zt.title }}"
partials:
${Object.entries(partials)
  .map(
    ([name, source]) =>
      `  - name: ${name}\n    language: liquid\n    source: ${source}`,
  )
  .join("\n")}
---
# {{ zt.title }}
{% managed %}${body}{% endmanaged %}
--- zotlit:annotation ---
Annotation`;
}

const importInto = (files: Record<string, string>, source: string) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const f = yield* Effect.acquireDisposable(
      Effect.promise(() => harness(files, undefined, context)),
    );
    const plan = yield* f.profileService.prepareImport(source);
    const preview = yield* plan.previewSource();
    const previewed = f.template.bridge.runSync(
      f.template.prepareLiteratureNoteTemplateSource(preview),
    );
    const previewRender = previewed.renderForCreate({ title: "First" });
    const pending = yield* Effect.forkChild(plan.import(), {
      startImmediately: true,
    });
    yield* TestClock.adjust(1000);
    yield* Fiber.join(pending);
    const saved = f.template.bridge.runSync(
      f.template.getLiteratureNoteTemplate("zotlit-profile.books.md"),
    )!;
    return {
      f,
      saved,
      previewRender,
      verdicts: plan.partials.map(({ name, verdict }) => `${name}:${verdict}`),
      file: f.vault.contents.get("templates/zotlit-profile.books.md")!,
    };
  });

const twoPartials = (second: string) =>
  profile(
    { summary: "Their summary", [second]: "Their other" },
    `{% render "summary" %} {% render "${second}" %}`,
  );

describe("Profile import that keeps a carried partial", () => {
  it.effect(
    "same-case conflict declined: the saved Profile renders the researcher's partial",
    () =>
      Effect.gen(function* () {
        const r = yield* importInto(
          { "templates/zotlit-partial.authors.md": "Mine" },
          twoPartials("authors"),
        );
        expect(r.verdicts).toEqual(["summary:write", "authors:conflict"]);
        expect(r.saved.renderForCreate({ title: "First" })).toContain(
          "Their summary Mine",
        );
      }),
  );

  it.effect("refused entry kept: renderForCreate", () =>
    Effect.gen(function* () {
      const r = yield* importInto({}, twoPartials("my_notes"));
      expect(r.verdicts).toEqual(["summary:write", "my_notes:refused"]);
      expect(r.saved.renderForCreate({ title: "First" })).toContain(
        "Their summary Their other",
      );
    }),
  );

  it.effect("other-case entry kept: renderForUpdate", () =>
    Effect.gen(function* () {
      const r = yield* importInto(
        { "templates/zotlit-partial.Authors.md": "Mine" },
        twoPartials("authors"),
      );
      expect(
        JSON.stringify(r.saved.renderForUpdate({ title: "First" })),
      ).toContain("Their summary Their other");
    }),
  );

  it.effect(
    "a carried citation leaves the document, and the saved Profile renders the vault's Citation Template",
    () =>
      Effect.gen(function* () {
        const r = yield* importInto(
          {
            "templates/zotlit-partial.Authors.md": "Mine",
            "templates/zotlit-citation.md":
              "---\nlanguage: liquid\n---\nMy citation",
          },
          profile(
            { citation: "Their citation", authors: "Their other" },
            `{% render "citation" %} {% render "authors" %}`,
          ),
        );
        expect(r.verdicts).toEqual([
          "citation:unchanged",
          "authors:other-case",
        ]);
        expect(r.file).not.toContain("Their citation");
        expect(r.saved.renderForCreate({ title: "First" })).toContain(
          "My citation Their other",
        );
      }),
  );

  it.effect(
    "other-case entry kept: the saved Profile renders what the import preview rendered",
    () =>
      Effect.gen(function* () {
        const r = yield* importInto(
          { "templates/zotlit-partial.Authors.md": "Mine" },
          twoPartials("authors"),
        );
        expect(r.verdicts).toEqual(["summary:write", "authors:other-case"]);
        expect(r.previewRender).toContain("Their summary Their other");
        expect(r.saved.renderForCreate({ title: "First" })).toBe(
          r.previewRender,
        );
      }),
  );

  it.effect("import preview with an unchanged entry beside a kept entry", () =>
    Effect.gen(function* () {
      const r = yield* importInto(
        {
          "templates/zotlit-partial.Authors.md": "Mine",
          "templates/zotlit-partial.summary.md":
            "---\nlanguage: liquid\n---\nTheir summary",
        },
        twoPartials("authors"),
      );
      expect(r.verdicts).toEqual(["summary:unchanged", "authors:other-case"]);
      expect(r.previewRender).toContain("Their summary Their other");
    }),
  );

  it.effect("a saved Profile follows a later edit of the vault partial", () =>
    Effect.gen(function* () {
      const r = yield* importInto(
        { "templates/zotlit-partial.Authors.md": "Mine" },
        twoPartials("authors"),
      );
      r.f.vault.modifyFile(
        "templates/zotlit-partial.summary.md",
        "---\nlanguage: liquid\n---\nEdited summary",
      );
      yield* TestClock.adjust(1000);
      const again = r.f.template.bridge.runSync(
        r.f.template.getLiteratureNoteTemplate("zotlit-profile.books.md"),
      )!;
      expect(again.renderForCreate({ title: "First" })).toContain(
        "Edited summary Their other",
      );
      expect(r.saved.renderForCreate({ title: "First" })).toContain(
        "Their summary Their other",
      );
    }),
  );

  it.effect(
    "a vault partial that does not compile leaves the Profile working",
    () =>
      Effect.gen(function* () {
        const r = yield* importInto(
          {
            "templates/zotlit-partial.Authors.md": "Mine",
            "templates/zotlit-partial.broken.md":
              "---\nlanguage: liquid\n---\n{% if %}",
          },
          twoPartials("authors"),
        );
        expect(r.saved.renderForCreate({ title: "First" })).toContain(
          "Their summary Their other",
        );
      }),
  );

  it.effect(
    "declined conflict beside a kept entry renders the researcher's own partial",
    () =>
      Effect.gen(function* () {
        const r = yield* importInto(
          {
            "templates/zotlit-partial.authors.md": "Mine",
            "templates/zotlit-partial.Venue.md": "My venue",
          },
          profile(
            { authors: "Their authors", venue: "Their venue" },
            `{% render "authors" %} {% render "venue" %}`,
          ),
        );
        expect(r.verdicts).toEqual(["authors:conflict", "venue:other-case"]);
        expect(r.saved.renderForCreate({ title: "First" })).toContain(
          "Mine Their venue",
        );
      }),
  );
});
