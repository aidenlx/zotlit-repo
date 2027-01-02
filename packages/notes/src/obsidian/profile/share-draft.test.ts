import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { expect, vi } from "vitest";

import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { TemplateFacade } from "@zotlit/templates/facade";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";

import type { ProfileShareOptions } from "./service.ts";
import type { ShareOutput } from "./share-draft.ts";
import { ProfileShareDraft } from "./share-draft.ts";

import { profileServiceFixture } from "#__fixtures__/profile/service.ts";

const id = "Bk3Qn7XvT2Lp" as ProfileId;
const source = `---
id: ${id}
name: Books
version: 1.2.3
contract: 2
filename: "{{ zt.title }}"
author: First author
description: Reading notes
folder: Books
importFolder: Imported
---
{% managed %}{% render "summary" %}{% endmanaged %}
--- zotlit:annotation ---\nAnnotation`;

const draftOf = Effect.fnUntraced(function* (
  files: Record<string, string>,
  share: ShareOutput = async () => {},
) {
  const f = yield* Effect.acquireDisposable(
    Effect.promise(() => profileServiceFixture(files)),
  );
  const plan = yield* f.profileService.prepareShare(id);
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  const draft = new ProfileShareDraft(
    {
      ...plan,
      render: (options: ProfileShareOptions) => runSync(plan.render(options)),
    },
    share,
  );
  return { draft, plan, vault: f.vault };
});

function sharedManifest(draft: ProfileShareDraft) {
  if (draft.bundle.state === "refused") throw new Error(draft.bundle.message);
  return new TemplateFacade({
    javascript: grantJavaScriptTemplates(),
  }).parseLiteratureNoteTemplate(draft.bundle.source).manifest;
}

it.effect(
  "makes a bundle with the edited metadata and the partials, and leaves the vault as it was",
  () =>
    Effect.gen(function* () {
      const { draft, vault } = yield* draftOf({
        "templates/zotlit-profile.books.md": source,
        "templates/zotlit-partial.summary.md": "Shared summary",
      });
      const before = new Map(vault.contents);
      expect(draft.nextVersion).toBe("1.2.4");
      draft.edit({ version: "1.2.4" });
      draft.edit({ author: "Research group", description: "Revised notes" });
      const manifest = sharedManifest(draft);
      expect(manifest).toMatchObject({
        id,
        version: "1.2.4",
        author: "Research group",
        description: "Revised notes",
        partials: [{ name: "summary", source: "Shared summary" }],
      });
      expect(manifest.folder).toBeUndefined();
      expect(manifest.importFolder).toBeUndefined();

      draft.edit({ includeFolders: true });
      expect(sharedManifest(draft)).toMatchObject({
        folder: "Books",
        importFolder: "Imported",
      });
      expect(vault.contents).toEqual(before);
    }),
);

it.effect(
  "includes the partials that the Profile calls until the reader clears them",
  () =>
    Effect.gen(function* () {
      const { draft } = yield* draftOf({
        "templates/zotlit-profile.books.md": source.replace(
          '{% render "summary" %}',
          '{% render "authors" %}',
        ),
        "templates/zotlit-partial.authors.md": "{{ zt.creators }}",
        "templates/zotlit-partial.venue-line.md": "{{ zt.publicationTitle }}",
      });
      expect(draft.includesPartial("authors")).toBe(true);
      expect(draft.includesPartial("venue-line")).toBe(false);

      draft.includePartial("venue-line", true);
      expect(sharedManifest(draft).partials?.map(({ name }) => name)).toEqual([
        "authors",
        "venue-line",
      ]);

      draft.includePartial("venue-line", false);
      draft.includePartial("authors", false);
      expect(sharedManifest(draft).partials).toBeUndefined();
    }),
);

it.effect("shares a partial whose document is empty", () =>
  Effect.gen(function* () {
    const { draft } = yield* draftOf({
      "templates/zotlit-profile.books.md": source,
      "templates/zotlit-partial.summary.md": "",
    });
    expect(sharedManifest(draft).partials).toEqual([
      { name: "summary", language: "liquid", source: "" },
    ]);
  }),
);

it.effect(
  "names a partial that no document answers, and shares without it",
  () =>
    Effect.gen(function* () {
      const { draft, plan } = yield* draftOf({
        "templates/zotlit-profile.books.md": source,
        "templates/zotlit-partial.venue-line.md": "{{ zt.publicationTitle }}",
      });
      expect(plan.missing).toEqual(["summary"]);
      expect(plan.reachable).toEqual([]);
      expect(plan.partials).toEqual(["venue-line"]);
      expect(draft.canSend).toBe(true);
      expect(draft.includesPartial("venue-line")).toBe(false);
    }),
);

it.effect("refuses an empty version, and sends nothing", () =>
  Effect.gen(function* () {
    const share = vi.fn<ShareOutput>(async () => {});
    const { draft } = yield* draftOf(
      {
        "templates/zotlit-profile.books.md": source,
        "templates/zotlit-partial.summary.md": "Shared summary",
      },
      share,
    );
    draft.edit({ version: "" });
    expect(draft.nextVersion).toBeNull();
    expect(draft.bundle.state).toBe("refused");
    expect(draft.canSend).toBe(false);
    yield* Effect.promise(() => draft.send("clipboard"));
    expect(share).not.toHaveBeenCalled();
  }),
);

it.effect("sends one bundle at a time, and can send again after a stop", () =>
  Effect.gen(function* () {
    const stop = Promise.withResolvers<void>();
    const share = vi.fn<ShareOutput>(async () => {
      await stop.promise;
      throw new AbortError();
    });
    const { draft } = yield* draftOf(
      {
        "templates/zotlit-profile.books.md": source,
        "templates/zotlit-partial.summary.md": "Shared summary",
      },
      share,
    );
    const first = yield* Effect.promise(() => draft.send("file")).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    expect(draft.canSend).toBe(false);
    yield* Effect.promise(() => draft.send("clipboard"));
    expect(share).toHaveBeenCalledOnce();
    stop.resolve();
    yield* Fiber.join(first);
    expect(draft.canSend).toBe(true);
  }),
);
