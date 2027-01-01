import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Exit, Fiber, Schema, Stream } from "effect";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { CliData } from "obsidian";
import { apiVersion } from "obsidian";
import { assert, beforeEach, describe, expect, vi } from "vitest";
import { parse } from "yaml";

import {
  noExcerpts,
  plannedExcerpts,
  refusedExcerpts,
} from "@zotlit/annotations/__fixtures__/excerpt-image/preparation.ts";
import { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { withAnnotationCitation } from "@zotlit/db";
import type { NoteTemplateContext, TemplateAnnotation } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { profileServiceFixture } from "@zotlit/notes/__fixtures__/profile/service.ts";
import { getProfileBinding } from "@zotlit/notes/obsidian/profile/bindings.ts";
import { updateDefaultLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/settings.ts";
import {
  readNoteContext,
  readTemplateData,
} from "@zotlit/notes/obsidian/template/data.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { ZoteroFilesRefused } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { TemplateError } from "@zotlit/templates/facade";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { TEMPLATE_CHECK_COMMAND } from "./check.ts";
import { registerTemplateWorkbench } from "./register.ts";
import { NoteContextRead, TemplateDataRead } from "./template-data.ts";

import {
  fixtureServices,
  workbenchContext,
  workbenchIdentity,
} from "#__fixtures__/cli.ts";
import { parseJsonObject } from "#__fixtures__/json-object.ts";
import { matching } from "#__fixtures__/matching.ts";
import {
  DATE_ADDED_SETTINGS_FIELDS,
  FIRST_QUOTE,
  listChangingSource,
  PARTS_THAT_AN_UPDATE_SKIPS,
  realCreate,
  realUpdate,
  RELATED_PATHS_PARTIAL,
  RELATED_PATHS_SOURCE,
  reversingSource,
  SECOND_QUOTE,
  seedRelatedPaper,
  SOURCE_WITHOUT_FRONTMATTER_KEY,
  splitNote,
  STAMPED_NOTE,
  twoAnnotations,
} from "#__fixtures__/view/preview/real-notes.ts";

const templateData = vi.fn<typeof readTemplateData>();
const noteContext = vi.fn<typeof readNoteContext>();
const excerptImages = vi.fn(noExcerpts);

const PATH = "templates/zotlit-profile.books.md";

const loadedSettings: Readonly<Settings>[] = [];
const recordSettings = Effect.map(
  PluginSettings.use((settings) => settings.current),
  (current) => {
    loadedSettings.push(current);
  },
);

const LOADED_NOTE = {
  indexedKey: "ABCD2345",
  title: "Paper",
  annotations: [{ indexedKey: "ANNQ2345", comment: "An observation" }],
};
const contextOf = (note: object) => ({
  kind: "data" as const,
  buildContext: () => note as NoteTemplateContext,
  files: {
    refused: () => undefined,
    plannedImages: () => [],
    withoutPrinting: <A>(read: () => A) => read(),
  },
  annotationTexts: {},
});

function annotationOf(
  members: Partial<TemplateAnnotation>,
): TemplateAnnotation {
  const annotation = stubService<TemplateAnnotation>(
    "TemplateAnnotation",
    members,
  );
  Object.defineProperty(annotation, "next", { value: undefined });
  Object.defineProperty(annotation, "toLiquid", { value: undefined });
  return annotation;
}

const SOURCE = `---
id: Bk3Qn7XvT2Lp
name: Books
version: 1.0.0
contract: 5
filename: "{{ zt.title }}"
frontmatter:
  - key: title
    value: "\u0024{zt.title}"
  - value: { tags: [first] }
  - key: tags
    merge: append
    value: [second]
---
# {{ zt.title }}
{% managed %}Managed{% endmanaged %}
--- zotlit:annotation ---
{{ zt.comment }}`;

async function fixture(
  source = SOURCE,
  notes: Record<string, string> = {},
  client?: NodeDatabaseClient,
) {
  await using stack = new AsyncDisposableStack();
  const f = stack.use(await profileServiceFixture({ [PATH]: source }));
  const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
  await mkdir(resolve(workspaceRoot, ".scratch"), { recursive: true });
  const scratch = await mkdtemp(
    resolve(workspaceRoot, ".scratch/check-draft-"),
  );
  stack.defer(() => rm(scratch, { recursive: true, force: true }));
  Object.assign(f.vault, {
    read: async (file: { path: string }) => f.vault.contents.get(file.path)!,
    adapter: {
      read: async (path: string) => {
        const text = f.vault.contents.get(path);
        if (text === undefined)
          throw Object.assign(new Error("Missing"), { code: "ENOENT" });
        return text;
      },
    },
  });
  const { host, command } = fakeCliHost();
  const noteFiles = Object.entries(notes).map(([path, text]) =>
    f.vault.addFile(path, text),
  );
  const noteIndex = stubService<NoteIndex["Service"]>("NoteIndex", {
    whenIndexed: Effect.void,
    getNotesByItemKey: (key: string) =>
      Effect.succeed(key === "ABCD2345" ? noteFiles : []),
    getImportedNoteByNoteKey: () => Effect.succeed([]),
  });
  const zoteroPref: {
    sourceId: string | null;
    databasePath: string;
    dataDir: string;
    baseAttachmentPath: string | null;
  } = {
    sourceId: "fixture",
    databasePath: "/fixture/db",
    dataDir: "/fixture",
    baseAttachmentPath: null,
  };
  const zoteroReads =
    client && stack.use(inProcessReadsService(sharedClientOpener(client)));
  if (zoteroReads) await zoteroReads.ready;
  const services = fixtureServices(f.runtime);
  registerTemplateWorkbench(
    { ...host, version: "test" },
    workbenchContext(
      services,
      workbenchIdentity({
        vaultName: "Check fixture",
        basePath: "/fixture",
        apiVersion,
        ...zoteroPref,
        source: () => ({
          kind: "file",
          id: zoteroPref.sourceId,
          databasePath: zoteroPref.databasePath,
        }),
        ...(zoteroReads === undefined
          ? {}
          : { reads: zoteroReads.runtime.runSync(ZoteroReads) }),
      }),
      Context.make(NoteIndex, noteIndex),
      Context.make(
        ExcerptPreparation,
        stubService<ExcerptPreparation["Service"]>("ExcerptPreparation", {
          forNote: () => Effect.sync(excerptImages),
        }),
      ),
      Context.make(TemplateDataRead, (...args) => templateData(...args)),
      Context.make(NoteContextRead, (...args) => noteContext(...args)),
      Context.make(
        ZoteroPref,
        stubService<ZoteroPref["Service"]>("ZoteroPref", {
          current: Effect.sync(() =>
            stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", zoteroPref),
          ),
        }),
      ),
    ),
  );
  const cleanup = stack.move();
  return {
    ...f,
    templates: Context.get(services, Template),
    zoteroPref,
    draft: (text: string) =>
      Effect.promise(async () => {
        const path = resolve(scratch, "draft.md");
        await writeFile(path, text);
        return path;
      }),
    check: (params: CliData = {}) =>
      command(TEMPLATE_CHECK_COMMAND)
        .handler(cliInput({ ...params }))
        .pipe(
          cannotFail("The check command answers each refusal as output text"),
          Effect.map((output) => assertRefusalsHint(output)),
        ),
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}

const scopedFixture = (...args: Parameters<typeof fixture>) =>
  Effect.acquireDisposable(Effect.promise(() => fixture(...args)));

interface CheckDiagnostic {
  evidence: unknown;
  report: { identity: { annotationRevision: string } };
}

interface CheckEntry {
  status: string;
  diagnostics: [CheckDiagnostic, CheckDiagnostic];
}

interface CheckAnswer {
  ok: boolean;
  attempt: string;
  identity: unknown;
  input: { revision: string; origin: string };
  freshness: { state: string };
  diagnostic: { hint: string; message: string; evidence: unknown };
  attemptContext: { sourceRevision: string; dataRevision: string };
  bindingContext: { freshness: { versions: { path: string }[] } };
  checks: {
    partial: CheckEntry;
    citation: CheckEntry;
    annotations: CheckEntry;
  };
  outputs: {
    body: string;
    filename: string;
    frontmatter: string;
    managed: string;
    partial: string;
    citation: string;
    fold: Record<string, unknown>;
    properties: unknown;
    annotations: unknown;
  };
}

function frontmatterKeys(text: string): string[] {
  const parsed: unknown = parse(text);
  return typeof parsed === "object" && parsed !== null
    ? Object.keys(parsed)
    : [];
}

function assertRefusalsHint(output: string) {
  const answer = parseJsonObject<CheckAnswer>(output);
  const refusals = [answer].filter(
    (entry) => entry.ok === false && Boolean(entry.diagnostic),
  );
  expect(refusals).toEqual(
    refusals.map(() =>
      matching(
        expect.objectContaining({
          diagnostic: matching(
            expect.objectContaining({ hint: matching(expect.any(String)) }),
          ),
        }),
      ),
    ),
  );
  return answer;
}

describe("plain document checks", () => {
  it.effect("rejects a -- token and gives the name=value form", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture();
      const refused = yield* f.check({ "--key": "ABCD2345" });
      expect(refused).toMatchObject({
        ok: false,
        diagnostic: {
          code: "INVALID_SELECTOR",
          message: "Parameter '--key' is not valid: use key=<value>.",
          hint: "Run the command with key=<value>, without --.",
          details: { parameter: "--key" },
        },
      });
    }),
  );

  it.effect(
    "recovers from a source assertion on retained lookup without rerunning the check",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const checked = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          "expect-source": "fixture",
        });
        expect(checked.ok).toBe(true);
        const refused = yield* f.check({
          attempt: checked.attempt,
          "expect-source": "fixture",
        });
        expect(refused).toMatchObject({
          ok: false,
          diagnostic: {
            code: "INVALID_SELECTOR",
            message:
              "An attempt lookup takes only attempt, output, and evidence.",
            details: { parameter: "expect-source" },
          },
        });
        expect(refused.diagnostic.hint).toContain("omit expect-source");
        const checkResult = yield* f.check({
          attempt: checked.attempt,
          profile: "Books",
          output: "bogus",
        });
        expect(checkResult).toMatchObject({
          ok: false,
          diagnostic: {
            code: "INVALID_SELECTOR",
            message:
              "An attempt lookup takes only attempt, output, and evidence.",
            hint: matching(expect.stringContaining("omit expect-source")),
            details: { parameter: "profile" },
          },
        });
        expect(refused.diagnostic.hint).toContain(
          "attempt=<id> evidence=full output=all",
        );
        f.zoteroPref.sourceId = "later-source";
        const recovered = yield* f.check({
          attempt: checked.attempt,
          evidence: "full",
          output: "all",
        });
        expect(recovered).toMatchObject({ ok: true, attempt: checked.attempt });
        expect(recovered.identity).toEqual(checked.identity);
        expect(recovered.outputs.body).toContain("Paper");
        expect(recovered.checks).toEqual(checked.checks);
      }),
  );

  it.effect(
    "preserves an unreadable binding Profile path in dependency failure evidence",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const draft = yield* f.draft("Scratch");
        const read = f.app.vault.adapter.read.bind(f.app.vault.adapter);
        vi.spyOn(f.app.vault.adapter, "read").mockImplementation(
          async (path) => {
            if (path === PATH) throw new Error("Unavailable Profile");
            return read(path);
          },
        );
        const result = yield* f.check({
          document: "partial:new",
          draft,
          profile: "Books",
          root: "note",
          key: "ABCD2345",
        });
        expect(result).toMatchObject({
          ok: false,
          diagnostic: { code: "SOURCE_READ_FAILED" },
          bindingContext: {
            freshness: {
              errors: [{ path: PATH, message: "Unavailable Profile" }],
            },
          },
        });
      }),
  );

  it.effect(
    "omits superseded partial output from responses and retained attempts",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        yield* Effect.promise(() =>
          f.template.bridge.runPromise(
            f.template.createPartial("changing", { source: "Before" }),
          ),
        );
        const original = f.templates.renderPartialSource.bind(f.templates);
        vi.spyOn(f.templates, "renderPartialSource").mockImplementationOnce(
          (...args) =>
            original(...args).pipe(
              Effect.tap(() =>
                Effect.sync(() =>
                  f.vault.modifyFile(
                    "templates/zotlit-partial.changing.md",
                    "After",
                  ),
                ),
              ),
            ),
        );
        const result = yield* f.check({
          document: "partial:changing",
          root: "note",
          key: "ABCD2345",
          output: "all",
        });
        expect(result).toMatchObject({
          ok: false,
          diagnostic: { code: "SOURCE_SUPERSEDED" },
        });
        expect(result.outputs).toBeUndefined();
        expect(
          (yield* f.check({ attempt: result.attempt, output: "all" })).outputs,
        ).toBeUndefined();
      }),
  );

  it.effect(
    "checks a draft without reading the replaced installed partial",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        yield* Effect.promise(() =>
          f.template.bridge.runPromise(
            f.template.createPartial("replaced", { source: "Installed" }),
          ),
        );
        const path = "templates/zotlit-partial.replaced.md";
        f.vault.contents.set(path, "Saved but not reconciled");
        const draft = yield* f.draft("Scratch");
        const result = yield* f.check({
          document: "partial:replaced",
          draft,
          root: "note",
          key: "ABCD2345",
          output: "all",
        });
        expect(result).toMatchObject({
          ok: true,
          outputs: { partial: "Scratch" },
        });
        expect(
          result.bindingContext.freshness.versions.map(
            (entry: { path: string }) => entry.path,
          ),
        ).not.toContain(path);
      }),
  );

  it.effect(
    "keeps an unused annotation Citation lazy and records caller identity on failure",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const citation = vi.fn(() => {
          throw new Error("Broken derived citation");
        });
        templateData.mockReturnValue(
          Effect.succeed({
            kind: "data",
            data: Object.defineProperty(
              { comment: "Selected annotation" },
              "citation",
              { get: citation, enumerable: true },
            ),
          }),
        );
        const draft = yield* f.draft("{{ zt.comment }}");
        const checkResult = yield* f.check({
          document: "partial:lazy",
          draft,
          root: "annotation",
          key: "ANNQ2345",
          output: "all",
        });
        expect(checkResult).toMatchObject({
          ok: true,
          outputs: { partial: "Selected annotation" },
        });
        expect(citation).not.toHaveBeenCalled();
        yield* f.draft("{{ zt.citation }}");
        const failed = yield* f.check({
          document: "partial:lazy",
          draft,
          root: "annotation",
          key: "ANNQ2345",
          profile: "Books",
          evidence: "full",
        });
        expect(
          failed.checks.partial.diagnostics[0].report.identity,
        ).toMatchObject({
          partialContext: "annotation",
          partialProfile: "Bk3Qn7XvT2Lp",
        });
      }),
  );

  it.effect(
    "rejects conflicting Profile selectors and supplies gate recovery with Citation identity",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const checkResult = yield* f.check({
          document: PATH,
          profile: "default",
        });
        expect(checkResult).toMatchObject({
          ok: false,
          diagnostic: { code: "INVALID_SELECTOR" },
        });
        const draft = yield* f.draft(
          "---\nlanguage: eta\n---\n<%= zt.variant %>",
        );
        const result = yield* f.check({
          document: "citation",
          draft,
          example: "two-items",
          variant: "alt",
          evidence: "full",
        });
        expect(result.diagnostic).toMatchObject({
          hint: matching(expect.any(String)),
          evidence: { kind: "javascript-gate" },
          report: {
            identity: { citationVariant: "alt", citationExample: "two-items" },
          },
        });
      }),
  );

  it.effect(
    "checks a new partial draft with selected Profile bindings and retains failed dependency evidence",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(
          SOURCE.replace("name: Books", "name: Books\nfolder: Selected folder"),
        );
        const before = new Map(f.vault.contents);
        const draft = yield* f.draft(
          "---\nlanguage: liquid\n---\n{{ zt.title }}",
        );
        const result = yield* f.check({
          document: "partial:new",
          draft,
          profile: "Books",
          root: "note",
          key: "ABCD2345",
          output: "all",
        });
        expect(result).toMatchObject({
          ok: true,
          input: { origin: "draft" },
          selectedProfile: { id: "Bk3Qn7XvT2Lp" },
          outputs: { partial: "Paper" },
        });
        expect(loadedSettings.at(-1)).toMatchObject({
          "note.literature-folder": "Selected folder",
        });
        yield* f.draft("---\nlanguage: liquid\n---\n{% render 'missing' %}");
        const failed = yield* f.check({
          document: "partial:new",
          draft,
          root: "note",
          key: "ABCD2345",
        });
        expect(failed.ok).toBe(false);
        expect(failed.checks.partial.status).toBe("failed");
        const evidence = yield* f.check({
          attempt: failed.attempt,
          evidence: "full",
        });
        expect(evidence.checks.partial.diagnostics[0].report).toBeDefined();
        expect(f.vault.contents).toEqual(before);
      }),
  );

  it.effect("refuses Eta drafts and invalid caller selectors", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture();
      const draft = yield* f.draft(
        "---\nlanguage: eta\n---\n<%= zt.variant %>",
      );
      const etaDraft = yield* f.check({
        document: "citation",
        draft,
        example: "one-item",
      });
      expect(etaDraft).toMatchObject({
        ok: false,
        diagnostic: { code: "ETA_OPT_IN_REQUIRED" },
      });
      const badExample = yield* f.check({
        document: "citation",
        example: "bad",
      });
      expect(badExample).toMatchObject({
        ok: false,
        diagnostic: { code: "INVALID_SELECTOR" },
      });
      const citationWithRoot = yield* f.check({
        document: "citation",
        root: "note",
        key: "ABCD2345",
      });
      expect(citationWithRoot).toMatchObject({
        ok: false,
        diagnostic: { code: "INVALID_SELECTOR" },
      });
      const badKey = yield* f.check({
        profile: "Books",
        key: "not-a-key",
      });
      expect(badKey).toMatchObject({
        ok: false,
        diagnostic: { code: "INVALID_SELECTOR", details: { parameter: "key" } },
      });
    }),
  );

  it.effect(
    "takes a baseline in update mode only, and update mode needs a key",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const noteWithoutMode = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          note: "Notes/Paper.md",
        });
        expect(noteWithoutMode).toMatchObject({
          ok: false,
          diagnostic: {
            code: "INVALID_SELECTOR",
            details: { parameter: "mode" },
          },
        });
        const updateWithoutKey = yield* f.check({
          profile: "Books",
          mode: "update",
        });
        expect(updateWithoutKey).toMatchObject({
          ok: false,
          diagnostic: {
            code: "INVALID_SELECTOR",
            details: { parameter: "key" },
          },
        });
        const suppliedBaseline = yield* f.check({
          profile: "Books",
          mode: "update",
          key: "ABCD2345",
          existing: "",
        });
        expect(suppliedBaseline).toMatchObject({
          ok: true,
          baseline: { kind: "supplied" },
        });
      }),
  );

  it.effect.each([
    { variant: "main", saved: "Saved primary: 2", draft: "Draft primary: 1" },
    {
      variant: "alt",
      saved: "Saved alternate: 2",
      draft: "Draft alternate: 1",
    },
  ])(
    "checks a saved Citation and a scratch draft with variant $variant",
    ({ variant, saved: savedOutput, draft: draftOutput }) =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        f.vault.createFile(
          "templates/zotlit-citation.md",
          "---\nlanguage: liquid\n---\nSaved {% if zt.variant == 'alt' %}alternate{% else %}primary{% endif %}: {{ zt.citations.size }}",
        );
        yield* Effect.promise(() =>
          f.template.bridge.runPromise(f.template.waitUntilSettled(1000)),
        );
        const before = new Map(f.vault.contents);
        const saved = yield* f.check({
          document: "citation",
          example: "two-items",
          variant,
          output: "citation",
        });
        expect(saved.ok).toBe(true);
        expect(saved.checks.citation.status).toBe("passed");
        expect(saved.outputs.citation).toBe(savedOutput);
        const draft = yield* f.draft(
          "---\nlanguage: liquid\n---\nDraft {% if zt.variant == 'alt' %}alternate{% else %}primary{% endif %}: {{ zt.citations.size }}",
        );
        const checked = yield* f.check({
          document: "citation",
          draft,
          example: "one-item",
          variant,
          output: "all",
        });
        expect(checked.ok).toBe(true);
        expect(checked.input.origin).toBe("draft");
        expect(checked.outputs.citation).toBe(draftOutput);
        expect(f.vault.contents).toEqual(before);
      }),
  );

  it.effect.each(["note", "annotation", "citation"])(
    "checks a Shared Partial from the %s root",
    (root) =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        yield* Effect.promise(() =>
          f.template.bridge.runPromise(
            f.template.createPartial("example", {
              source: "Partial",
              language: "liquid",
            }),
          ),
        );
        const selection: Record<string, string> =
          root === "citation"
            ? { example: "one-item" }
            : { key: root === "annotation" ? "ANNQ2345" : "ABCD2345" };
        const compact = yield* f.check({
          document: "partial:example",
          root,
          ...selection,
        });
        expect(compact, JSON.stringify(compact)).toMatchObject({ ok: true });
        expect(compact.checks.partial.status).toBe("passed");
        expect(compact.outputs).toBeUndefined();
        const full = yield* f.check({
          attempt: compact.attempt,
          output: "partial",
        });
        expect(full.outputs.partial).toBe("Partial");
        const draft = yield* f.draft("---\nlanguage: liquid\n---\n");
        const empty = yield* f.check({
          document: "partial:example",
          draft,
          root,
          ...selection,
          output: "all",
        });
        expect(empty.ok).toBe(true);
        expect(empty.outputs.partial).toBe("");
      }),
  );
});

beforeEach(() => {
  loadedSettings.length = 0;
  excerptImages.mockImplementation(noExcerpts);
  noteContext.mockImplementation(() =>
    Effect.as(recordSettings, contextOf(LOADED_NOTE)),
  );
  templateData.mockImplementation((_key, root) =>
    Effect.as(recordSettings, {
      kind: "data" as const,
      data:
        root === "filename"
          ? { title: "Paper", indexedKey: "ABCD2345" }
          : root === "annotation"
            ? {
                indexedKey: "ANNQ2345",
                comment: "An observation",
                citation: "(Paper)",
              }
            : LOADED_NOTE,
    }),
  );
});

describe("registered template-check", () => {
  it.effect(
    "checks a targeted scratch draft and leaves installed source, notes, and settings unchanged",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        f.vault.addFile("notes/existing.md", "Existing note");
        const before = [...f.vault.contents];
        const current = yield* Effect.sync(() => f.settings.current);
        const settings = JSON.stringify(current);
        const draft = yield* f.draft(
          SOURCE.replace("# {{ zt.title }}", "# Draft {{ zt.title }}"),
        );
        const result = yield* f.check({
          profile: "Books",
          draft,
          key: "ABCD2345",
          output: "all",
        });
        expect(result).toMatchObject({
          ok: true,
          input: { origin: "draft", path: draft },
          document: { profile: { id: "Bk3Qn7XvT2Lp" } },
          outputs: { body: matching(expect.stringContaining("# Draft Paper")) },
        });
        expect(result.input.revision).toHaveLength(64);
        expect(result.attemptContext.sourceRevision).toBe(
          result.input.revision,
        );
        expect([...f.vault.contents]).toEqual(before);
        const currentAfter = yield* Effect.sync(() => f.settings.current);
        expect(JSON.stringify(currentAfter)).toBe(settings);
        expect(f.profile.bridge.runSync(f.profile.profiles)).toHaveLength(1);
        expect(
          f.template.bridge.runSync(f.template.getLoadedDocumentSource(PATH)),
        ).toBe(SOURCE);
        const structural = yield* f.check({ profile: "Books", draft });
        expect(structural).toMatchObject({
          ok: true,
          rendering: "not-checked",
        });
      }),
  );

  it.effect(
    "checks new standalone identities and asserts targeted identity before loading data",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const draft = yield* f.draft(
          SOURCE.replace("Bk3Qn7XvT2Lp", "Nx4Qn7XvT2Lp").replace(
            "name: Books",
            "name: New draft",
          ),
        );
        const mismatch = yield* f.check({
          profile: "Books",
          draft,
          key: "ABCD2345",
        });
        expect(mismatch).toMatchObject({
          ok: false,
          input: { origin: "draft", path: draft },
          diagnostic: { code: "PROFILE_ID_MISMATCH" },
        });
        expect(templateData).not.toHaveBeenCalled();
        const checkResult = yield* f.check({
          draft,
          key: "ABCD2345",
          output: "fold",
        });
        expect(checkResult).toMatchObject({
          ok: true,
          document: { profile: { id: "Nx4Qn7XvT2Lp", label: "New draft" } },
          outputs: {
            fold: {
              "zotlit-profile": matching(
                expect.stringContaining("Nx4Qn7XvT2Lp"),
              ),
            },
          },
        });
        expect(
          f.profile.bridge
            .runSync(f.profile.profiles)
            .map((profile) => profile.id),
        ).toEqual(["Bk3Qn7XvT2Lp"]);
      }),
  );

  it.effect("refuses a standalone draft identity that is no Profile ID", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture();
      const draft = yield* f.draft(SOURCE.replace("Bk3Qn7XvT2Lp", "x"));

      const checkResult = yield* f.check({ draft, key: "ABCD2345" });
      expect(checkResult).toMatchObject({
        ok: false,
        input: { origin: "draft", path: draft },
        checks: { structure: { status: "failed" } },
        diagnostic: { code: "INVALID_PROFILE_ID" },
      });
      expect(templateData).not.toHaveBeenCalled();
    }),
  );

  it.effect("stops loading Template Data when the check is interrupted", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture();
      const draft = yield* f.draft(SOURCE);
      const entered = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      templateData.mockImplementation(() =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(released, undefined)),
        ),
      );
      const attempt = yield* Effect.forkChild(
        f.check({ draft, key: "ABCD2345", output: "all" }),
      );
      yield* Deferred.await(entered);

      yield* Fiber.interrupt(attempt);

      const attemptResult = yield* Fiber.await(attempt);
      expect(Exit.hasInterrupts(attemptResult)).toBe(true);
      yield* Deferred.await(released);
    }),
  );

  it.effect(
    "refuses a saved Shared Partial whose filename is a reserved name",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        f.vault.createFile(
          "templates/zotlit-partial.note.md",
          "Reserved partial output",
        );
        yield* Effect.promise(() =>
          f.template.bridge.runPromise(f.template.waitUntilSettled(1000)),
        );

        const answer = yield* f.check({
          document: "partial:note",
          root: "note",
          key: "ABCD2345",
          output: "all",
        });

        expect(answer).toMatchObject({
          ok: false,
          document: { id: "partial:note" },
          diagnostic: { code: "RESERVED_PARTIAL_NAME" },
        });
        expect(answer).not.toHaveProperty("checks");
      }),
  );

  it.effect(
    "binds changed and removed draft overrides against current Default settings",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(
          SOURCE.replace(
            "contract: 5",
            "contract: 5\nfolder: Installed\ncitationStyle: installed-style",
          ),
        );
        f.bridge.runSync(
          updateDefaultLiteratureNoteProfileBindings(f.settings, {
            "note.literature-folder": "Inherited",
            "citation.references-style": "inherited-style",
          }),
        );
        const draft = yield* f.draft(
          SOURCE.replace(
            "contract: 5",
            "contract: 5\nfolder: Draft\ncitationStyle: draft-style",
          ),
        );
        const checkResult = yield* f.check({
          profile: "Books",
          draft,
          key: "ABCD2345",
          output: "fold",
        });
        expect(checkResult).toMatchObject({
          ok: true,
          document: {
            profile: {
              bindings: {
                "note.literature-folder": "Draft",
                "citation.references-style": "draft-style",
              },
            },
          },
          outputs: { fold: { "zotlit-csl": "draft-style" } },
        });
        yield* f.draft(SOURCE);
        const inherited = yield* f.check({
          profile: "Books",
          draft,
          key: "ABCD2345",
          output: "fold",
        });
        expect(inherited).toMatchObject({
          ok: true,
          document: {
            profile: {
              bindings: {
                "note.literature-folder": "Inherited",
                "citation.references-style": "inherited-style",
              },
            },
          },
        });
        expect(inherited.outputs.fold["zotlit-csl"]).toBeUndefined();
        expect(
          getProfileBinding(
            loadedSettings.at(-1)!,
            "citation.references-style",
          ),
        ).toBe("inherited-style");
        expect(
          f.profile.bridge.runSync(
            f.profile.resolveProfile("Bk3Qn7XvT2Lp" as never),
          )?.bindings["note.literature-folder"],
        ).toBe("Installed");
      }),
  );

  it.effect(
    "keeps Default bindings settings-owned and rejects declarations in Default drafts",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const draft = yield* f.draft(SOURCE.replace("Bk3Qn7XvT2Lp", "default"));
        const checkResult = yield* f.check({ profile: "default", draft });
        expect(checkResult).toMatchObject({
          ok: true,
          document: { profile: { id: "default" } },
        });
        yield* f.draft(
          SOURCE.replace("Bk3Qn7XvT2Lp", "default").replace(
            "contract: 5",
            "contract: 5\nfolder: Forbidden",
          ),
        );
        const invalid = yield* f.check({ profile: "default", draft });
        expect(invalid).toMatchObject({
          ok: false,
          input: { origin: "draft", path: draft },
          checks: { structure: { status: "failed" } },
        });
        expect(invalid.diagnostic.message).toContain(
          "Default Profile bindings belong in settings",
        );
      }),
  );

  it.effect(
    "reports unreadable and malformed drafts with their scratch source origin",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const path = yield* f.draft("not a Profile document");
        const malformedDraft = yield* f.check({ draft: path });
        expect(malformedDraft).toMatchObject({
          ok: false,
          input: { origin: "draft", path },
          checks: { structure: { status: "failed" } },
        });
        const missing = `${path}.missing`;
        const missingDraft = yield* f.check({ draft: missing });
        expect(missingDraft).toMatchObject({
          ok: false,
          input: { origin: "draft", path: missing, revision: null },
          diagnostic: {
            code: "DRAFT_READ_FAILED",
            message: `ENOENT: no such file or directory, open '${missing}'`,
            hint: matching(expect.any(String)),
          },
        });
        const relativeDraft = yield* f.check({ draft: "draft.md" });
        expect(relativeDraft).toMatchObject({
          ok: false,
          diagnostic: {
            code: "DRAFT_READ_FAILED",
            message: "Use an absolute scratch-file path for draft.",
          },
        });
      }),
  );

  it.effect(
    "checks installed dependencies during a draft attempt and withholds superseded output",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const draft = yield* f.draft(SOURCE);
        const read = f.app.vault.adapter.read.bind(f.app.vault.adapter);
        let changed = false;
        vi.spyOn(f.app.vault.adapter, "read").mockImplementation(
          async (path) => {
            if (changed && path.endsWith("citation.md"))
              throw new Error("Dependency unreadable");
            return read(path);
          },
        );
        const load = templateData.getMockImplementation()!;
        templateData.mockImplementation((...args) => {
          changed = true;
          return load(...args);
        });
        const result = yield* f.check({
          draft,
          key: "ABCD2345",
          output: "all",
        });
        expect(result).toMatchObject({
          ok: false,
          input: { origin: "draft" },
          diagnostic: { code: "SOURCE_SUPERSEDED" },
        });
        expect(result.outputs).toBeUndefined();
        expect(result.checks).toBeUndefined();
        const checkResult = yield* f.check({ draft });
        expect(checkResult).toMatchObject({
          ok: false,
          input: { origin: "draft" },
          diagnostic: { code: "SOURCE_READ_FAILED" },
        });
      }),
  );
  const existing = `---
personal: keep me
title: Old title
zotlit-profile: Books (Bk3Qn7XvT2Lp)
tags: [old]
---
My introduction.
%%zt-managed%%
Old generated text
%%/zt-managed%%
My conclusion.
`;

  it.effect(
    "checks a standalone draft update against an unresolved baseline stamp",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const draft = yield* f.draft(SOURCE);
        const result = yield* f.check({
          mode: "update",
          draft,
          key: "ABCD2345",
          existing: existing.replace("Bk3Qn7XvT2Lp", "Unk3Qn7XvT2L"),
          output: "body",
        });
        expect(result).toMatchObject({
          ok: true,
          input: { origin: "draft" },
          selectedProfile: { id: "Bk3Qn7XvT2Lp" },
          proposedProfileChange: true,
          operation: { outcome: "previewed" },
        });
        expect(result.outputs.body).toContain("My introduction.");
        expect(result.outputs.body).toContain("Managed");
        expect(result.outputs.body).not.toContain("Old generated text");
      }),
  );

  it.effect(
    "checks a scratch spread and body edit against a saved note in every output mode",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(SOURCE, { "Notes/Paper.md": existing });
        const before = new Map(f.vault.contents);
        const draft = yield* f.draft(
          SOURCE.replace(
            "  - value: { tags: [first] }",
            "  - value: { tags: [first], reviewed: true }",
          ).replace("%}Managed{%", "%}New generated paragraph{%"),
        );
        const params = {
          draft,
          mode: "update",
          key: "ABCD2345",
          note: "Notes/Paper.md",
          "expect-source": "fixture",
        };
        const compact = yield* f.check(params);
        const selected = yield* f.check({
          ...params,
          output: "body,frontmatter",
        });
        const all = yield* f.check({ ...params, output: "all" });
        for (const result of [compact, selected, all]) {
          expect(result).toMatchObject({
            ok: true,
            input: { origin: "draft" },
            baseline: { kind: "real", path: "Notes/Paper.md" },
            operation: { outcome: "previewed" },
          });
          expect(result.checks).toEqual(compact.checks);
        }
        expect(compact.outputs).toBeUndefined();
        expect(selected.outputs).toEqual({
          body: all.outputs.body,
          frontmatter: all.outputs.frontmatter,
        });
        expect(all.outputs.body).toBe(
          "My introduction.\n%%zt-managed%%\nNew generated paragraph\n\n%%/zt-managed%%\nMy conclusion.\n",
        );
        expect(parse(all.outputs.frontmatter)).toMatchObject({
          personal: "keep me",
          reviewed: true,
          title: "Paper",
        });
        expect(f.vault.contents).toEqual(before);
      }),
  );

  it.effect.each(["real", "supplied"] as const)(
    "updates the %s baseline through its stamp and keeps user text and key order",
    (kind) =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(
          SOURCE,
          kind === "real" ? { "Notes/Paper.md": existing } : {},
        );
        const before = new Map(f.vault.contents);
        const result = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          ...(kind === "supplied" ? { existing } : {}),
          output: "all",
        });
        expect(result).toMatchObject({
          ok: true,
          baseline: {
            kind,
            path: kind === "real" ? "Notes/Paper.md" : null,
            profile: { id: "Bk3Qn7XvT2Lp" },
          },
          selectedProfile: { id: "Bk3Qn7XvT2Lp" },
          proposedProfileChange: false,
          operation: { outcome: "previewed" },
          attemptContext: { mode: "update" },
        });
        expect(result.outputs.body).toBe(
          "My introduction.\n%%zt-managed%%\nManaged\n\n%%/zt-managed%%\nMy conclusion.\n",
        );
        expect(result.outputs.fold).toMatchObject({
          personal: "keep me",
          title: "Paper",
          tags: ["first", "second"],
        });
        expect(frontmatterKeys(result.outputs.frontmatter).slice(0, 4)).toEqual(
          ["personal", "title", "zotlit-profile", "tags"],
        );
        expect(f.vault.contents).toEqual(before);
        const retained = yield* f.check({
          attempt: result.attempt,
          output: "body",
        });
        expect(retained.outputs).toEqual({
          body: "My introduction.\n%%zt-managed%%\nManaged\n\n%%/zt-managed%%\nMy conclusion.\n",
        });
      }),
  );

  it.effect(
    "requires an explicit path for duplicate notes and reports a proposed Profile change",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(SOURCE, {
          "Notes/One.md": existing,
          "Notes/Two.md": existing,
        });
        const duplicate = yield* f.check({ mode: "update", key: "ABCD2345" });
        expect(duplicate).toMatchObject({
          ok: false,
          diagnostic: {
            code: "duplicate-literature-notes",
            candidates: ["Notes/One.md", "Notes/Two.md"],
          },
        });
        const result = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          note: "Notes/Two.md",
          profile: "default",
          output: "fold",
        });
        expect(result).toMatchObject({
          ok: true,
          baseline: { path: "Notes/Two.md", profile: { id: "Bk3Qn7XvT2Lp" } },
          selectedProfile: { id: "default" },
          proposedProfileChange: true,
        });
        expect(result.outputs.fold).not.toHaveProperty("zotlit-profile");
      }),
  );

  it.effect.each(["ABCD2345", "ATCH2345", "NATE2345"])(
    "uses the selected parent note in real loader output for %s",
    (key) =>
      Effect.gen(function* () {
        using stack = new DisposableStack();
        const client = stack.adopt(createClient(":memory:"), (value) =>
          value.sqlite.close(),
        );
        const sqlite = client.sqlite;
        createFixtureSchema(sqlite);
        sqlite.exec(`
      insert into libraries (libraryID, type) values (1, 'user');
      insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle'), (2, 'attachment'), (3, 'note');
      insert into items (itemID, itemTypeID, libraryID, key) values
        (1, 1, 1, 'ABCD2345'), (2, 2, 1, 'ATCH2345'), (3, 3, 1, 'NATE2345');
      update items set dateAdded = '2024-01-01 00:00:00', dateModified = '2024-01-01 00:00:00';
      insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
        values (2, 1, 0, 'application/pdf', 'storage:paper.pdf');
      insert into itemNotes (itemID, parentItemID, note, title) values (3, 1, '<p>Child</p>', 'Child');
      PRAGMA query_only = ON;
    `);
        templateData.mockImplementation(readTemplateData);
        noteContext.mockImplementation(readNoteContext);
        const f = yield* scopedFixture(
          SOURCE.replace("%}Managed{%", "%}{{ zt.notePath }}{%"),
          {
            "Notes/One.md": existing.replace("My introduction.", "First note."),
            "Notes/Two.md": existing.replace(
              "My introduction.",
              "Second note.",
            ),
          },
          client,
        );
        Object.assign(f.app.fileManager, {
          generateMarkdownLink: (file: { path: string }) => `[[${file.path}]]`,
        });
        const duplicate = yield* f.check({ mode: "update", key });
        expect(duplicate, JSON.stringify(duplicate)).toMatchObject({
          ok: false,
          diagnostic: {
            code: "duplicate-literature-notes",
            candidates: ["Notes/One.md", "Notes/Two.md"],
          },
        });
        const result = yield* f.check({
          mode: "update",
          key,
          note: "Notes/Two.md",
          output: "body",
        });
        expect(result, JSON.stringify(result)).toMatchObject({
          ok: true,
          baseline: {
            kind: "real",
            indexedKey: "ABCD2345",
            path: "Notes/Two.md",
          },
        });
        expect(result.outputs.body).toBe(
          "Second note.\n%%zt-managed%%\nNotes/Two.md\n\n%%/zt-managed%%\nMy conclusion.\n",
        );
      }),
  );

  it.effect(
    "resolves the item's Literature Note links under a supplied baseline",
    () =>
      Effect.gen(function* () {
        using stack = new DisposableStack();
        const client = stack.adopt(createClient(":memory:"), (value) =>
          value.sqlite.close(),
        );
        const sqlite = client.sqlite;
        createFixtureSchema(sqlite);
        sqlite.exec(`
      insert into libraries (libraryID, type) values (1, 'user');
      insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle');
      insert into items (itemID, itemTypeID, libraryID, key) values (1, 1, 1, 'ABCD2345');
      update items set dateAdded = '2024-01-01 00:00:00', dateModified = '2024-01-01 00:00:00';
      PRAGMA query_only = ON;
    `);
        templateData.mockImplementation(readTemplateData);
        noteContext.mockImplementation(readNoteContext);
        const f = yield* scopedFixture(
          SOURCE.replace(
            "%}Managed{%",
            "%}{{ zt.notePath }} {{ zt.noteLink }}{%",
          ),
          { "Notes/Paper.md": existing },
          client,
        );
        Object.assign(f.app.fileManager, {
          generateMarkdownLink: (file: { path: string }) => `[[${file.path}]]`,
        });
        const result = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          existing,
          output: "body",
        });
        expect(result, JSON.stringify(result)).toMatchObject({
          ok: true,
          baseline: { kind: "supplied", path: null },
        });
        expect(result.outputs.body).toBe(
          "My introduction.\n%%zt-managed%%\nNotes/Paper.md [[Notes/Paper.md]]\n\n%%/zt-managed%%\nMy conclusion.\n",
        );
      }),
  );

  it.effect("links a new note to itself at the file name of its Profile", () =>
    Effect.gen(function* () {
      templateData.mockImplementation(readTemplateData);
      noteContext.mockImplementation(readNoteContext);
      const real = yield* Effect.acquireDisposable(
        Effect.promise(() => twoAnnotations()),
      );
      const f = yield* scopedFixture(
        SOURCE.replace('"{{ zt.title }}"', '"Book {{ zt.key }}"').replace(
          "%}Managed{%",
          "%}{{ zt.noteLink }} at {{ zt.notePath }}{%",
        ),
        {},
        real.client,
      );
      Object.assign(f.app.fileManager, {
        generateMarkdownLink: (file: { path: string }) => `[[${file.path}]]`,
      });
      const settings = yield* f.settings.current;
      const folder =
        settings["note.default-profile"].bindings["note.literature-folder"];
      const path = `${folder}/Book MAIN2345.md`;

      const result = yield* f.check({
        profile: "Books",
        key: "MAIN2345",
        output: "body",
      });

      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result.outputs.body).toContain(`[[${path}]] at ${path}`);
    }),
  );

  it.effect(
    "gives a related item without a note the file name of the checked Profile",
    () =>
      Effect.gen(function* () {
        templateData.mockImplementation(readTemplateData);
        noteContext.mockImplementation(readNoteContext);
        const real = yield* Effect.acquireDisposable(
          Effect.promise(() => twoAnnotations()),
        );
        seedRelatedPaper(real);
        const f = yield* scopedFixture(RELATED_PATHS_SOURCE, {}, real.client);

        const result = yield* f.check({
          profile: "Paper",
          key: "MAIN2345",
          output: "body",
        });

        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result.outputs.body).toContain("Drafts/Paper RELP2345.md");
      }),
  );

  it.effect(
    "gives a related item in a Shared Partial the file name of the selected Profile",
    () =>
      Effect.gen(function* () {
        templateData.mockImplementation(readTemplateData);
        const real = yield* Effect.acquireDisposable(
          Effect.promise(() => twoAnnotations()),
        );
        seedRelatedPaper(real);
        const f = yield* scopedFixture(RELATED_PATHS_SOURCE, {}, real.client);
        const draft = yield* f.draft(
          `---\nlanguage: liquid\n---\n${RELATED_PATHS_PARTIAL}`,
        );

        const result = yield* f.check({
          document: "partial:new",
          draft,
          profile: "Paper",
          root: "note",
          key: "MAIN2345",
          output: "all",
        });

        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result.outputs.partial).toBe("Drafts/Paper RELP2345.md");
      }),
  );

  it.effect.each([
    {
      mode: "update",
      what: "the managed block reverses a list",
      source: reversingSource(),
    },
    ...["update", "create"].flatMap((mode) => [
      {
        mode,
        what: "a property and the managed block reverse a list",
        source: reversingSource("zt.annotations.reverse()[0].text"),
      },
      ...["reverse", "sort", "pop"].map((call) => ({
        mode,
        what: `the managed block calls .${call}() on a property's list`,
        source: listChangingSource(call),
      })),
    ]),
  ])(
    "shows the note that the real $mode writes when $what",
    ({ mode, source }) =>
      Effect.gen(function* () {
        templateData.mockImplementation(readTemplateData);
        noteContext.mockImplementation(readNoteContext);
        const real = yield* Effect.acquireDisposable(
          Effect.promise(() => twoAnnotations()),
        );
        const f = yield* scopedFixture(source, {}, real.client);
        yield* f.template.setJavascriptTemplatesEnabled(true);
        const result = yield* f.check({
          key: "MAIN2345",
          output: "all",
          ...(mode === "update"
            ? { mode, existing: STAMPED_NOTE }
            : { profile: "Paper" }),
        });
        const content = yield* Effect.promise(async () =>
          mode === "update"
            ? realUpdate(real, source, STAMPED_NOTE)
            : (await realCreate(real, source)).written!.content,
        );
        const note = splitNote(content);

        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(note.body).toContain(FIRST_QUOTE);
        expect(note.body).toContain(SECOND_QUOTE);
        expect(result.outputs.body).toBe(note.body);
        const written = parse(note.block) as Record<string, unknown>;
        expect(result.outputs.fold).toEqual(written);
        expect(parse(result.outputs.frontmatter)).toEqual(written);
        expect(result.outputs.properties).toEqual([
          matching(expect.objectContaining({ value: written.title })),
        ]);
      }),
  );

  it.effect.each(["update", "create"] as const)(
    "reports what the real %s does when only the file name cannot render",
    (mode) =>
      Effect.gen(function* () {
        templateData.mockImplementation(readTemplateData);
        noteContext.mockImplementation(readNoteContext);
        const real = yield* Effect.acquireDisposable(
          Effect.promise(() => twoAnnotations()),
        );
        const source = reversingSource().replace(
          "<%= zt.title %>",
          '<% throw new Error("Cannot render file name") %>',
        );
        const f = yield* scopedFixture(source, {}, real.client);
        yield* f.template.setJavascriptTemplatesEnabled(true);
        const result = yield* f.check({
          key: "MAIN2345",
          output: "all",
          ...(mode === "update"
            ? { mode, existing: STAMPED_NOTE }
            : { profile: "Paper" }),
        });
        expect(result).toMatchObject({
          ok: false,
          checks: { filename: { status: "failed" } },
        });
        if (mode === "create") {
          yield* Effect.promise(() =>
            expect(realCreate(real, source)).rejects.toThrow(
              "Cannot render file name",
            ),
          );
          return;
        }
        const content = yield* Effect.promise(() =>
          realUpdate(real, source, STAMPED_NOTE),
        );
        expect(content).not.toBe(STAMPED_NOTE);
        expect(result.outputs.body).toBe(splitNote(content).body);
        expect(result).toMatchObject({ operation: { outcome: "previewed" } });
      }),
  );

  it.effect.each(PARTS_THAT_AN_UPDATE_SKIPS)(
    "passes the note that an update writes when $part cannot render and the note $note",
    ({ existing: stamped, source }) =>
      Effect.gen(function* () {
        templateData.mockImplementation(readTemplateData);
        noteContext.mockImplementation(readNoteContext);
        const real = yield* Effect.acquireDisposable(
          Effect.promise(() => twoAnnotations()),
        );
        const f = yield* scopedFixture(source, {}, real.client);
        yield* f.template.setJavascriptTemplatesEnabled(true);
        const result = yield* f.check({
          mode: "update",
          key: "MAIN2345",
          existing: stamped,
          output: "all",
        });
        const content = yield* Effect.promise(() =>
          realUpdate(real, source, stamped),
        );
        const note = splitNote(content);

        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result.outputs.body).toBe(note.body);
        expect(result.outputs.managed !== null).toBe(
          stamped.includes("%%zt-managed%%"),
        );
        expect(result.checks).toMatchObject({
          body: {
            behavior: stamped.includes("%%zt-managed%%")
              ? "managed-region"
              : "static-body",
          },
        });
        expect(result.outputs.fold).toEqual(parse(note.block));
      }),
  );

  it.effect.each(["update", "create"])(
    "shows the date that the real %s writes for a frontmatter field of the settings",
    (mode) =>
      Effect.gen(function* () {
        templateData.mockImplementation(readTemplateData);
        noteContext.mockImplementation(readNoteContext);
        const real = yield* Effect.acquireDisposable(
          Effect.promise(() =>
            twoAnnotations({ frontmatterFields: DATE_ADDED_SETTINGS_FIELDS }),
          ),
        );
        const f = yield* scopedFixture(
          SOURCE_WITHOUT_FRONTMATTER_KEY,
          {},
          real.client,
        );
        yield* f.template.setJavascriptTemplatesEnabled(true);
        const applied = yield* Stream.runHead(f.template.settingsApplied).pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* f.settings.update({
          "note.frontmatter-fields": DATE_ADDED_SETTINGS_FIELDS,
        });
        yield* Fiber.join(applied);
        const result = yield* f.check({
          key: "MAIN2345",
          output: "all",
          ...(mode === "update"
            ? { mode, existing: STAMPED_NOTE }
            : { profile: "Paper" }),
        });
        const content = yield* Effect.promise(async () =>
          mode === "update"
            ? realUpdate(real, SOURCE_WITHOUT_FRONTMATTER_KEY, STAMPED_NOTE)
            : (await realCreate(real, SOURCE_WITHOUT_FRONTMATTER_KEY)).written!
                .content,
        );
        const note = splitNote(content);
        const written = parse(note.block) as Record<string, unknown>;

        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(written.added).toBe("2024-01-01T00:00:00Z");
        expect(result.outputs.fold).toEqual(written);
        expect(parse(result.outputs.frontmatter)).toEqual(written);
        expect(result.outputs.body).toBe(note.body);
      }),
  );

  describe("a file and an image that this device cannot give", () => {
    const printing = (text: string) =>
      reversingSource().replace("on <%= zt.text %>", `on <%= ${text} %>`);
    const unavailable = Effect.gen(function* () {
      templateData.mockImplementation(readTemplateData);
      noteContext.mockImplementation(readNoteContext);
      excerptImages.mockImplementation(() =>
        refusedExcerpts({ reason: "missing" }),
      );
      const real = yield* Effect.acquireDisposable(
        Effect.promise(() => twoAnnotations()),
      );
      real.client.sqlite.exec(
        "update itemAttachments set linkMode = 2, path = 'attachments:paper.pdf'",
      );
      return { ...real, excerptImages };
    });
    const checked = Effect.fnUntraced(function* (
      real: Effect.Success<typeof unavailable>,
      source: string,
      mode: "update" | "create",
    ) {
      const f = yield* scopedFixture(source, {}, real.client);
      yield* f.template.setJavascriptTemplatesEnabled(true);
      return yield* f.check({
        key: "MAIN2345",
        output: "all",
        ...(mode === "update"
          ? { mode, existing: STAMPED_NOTE }
          : { profile: "Paper" }),
      });
    });
    const written = async (
      real: Effect.Success<typeof unavailable>,
      source: string,
      mode: "update" | "create",
    ) =>
      mode === "update"
        ? realUpdate(real, source, STAMPED_NOTE)
        : (await realCreate(real, source)).written!.content;

    it.effect.each(
      (["update", "create"] as const).flatMap((mode) => [
        { mode, what: "file", source: printing("zt.fileLink()") },
        { mode, what: "image", source: printing("zt.imgLink()") },
      ]),
    )(
      "fails the note that the real $mode refuses because it prints the $what",
      ({ mode, source }) =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          const refusal = yield* Effect.promise(() =>
            written(real, source, mode).catch((error: unknown) => error),
          );
          const result = yield* checked(real, source, mode);

          assert(Schema.is(ZoteroFilesRefused)(refusal), String(refusal));
          const refused = {
            code: "zotero-files-refused",
            message: refusal.message,
          };
          expect(result, JSON.stringify(result)).toMatchObject({
            ok: false,
            checks: {
              body: { status: "failed", diagnostics: [refused] },
              annotations: {
                status: "failed",
                diagnostics: [
                  { ...refused, annotation: { key: "ANNA2345" } },
                  { ...refused, annotation: { key: "ANNB2345" } },
                ],
              },
            },
            ...(mode === "update" ? { operation: { outcome: "refused" } } : {}),
          });
          expect(result.outputs.body).toContain("> beta on");
        }),
    );

    it.effect.each(["update", "create"] as const)(
      "fails the body of the note that the real %s refuses because a property prints the file",
      (mode) =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          const source = reversingSource("zt.annotations[0].fileLink()");
          const refusal = yield* Effect.promise(() =>
            written(real, source, mode).catch((error: unknown) => error),
          );
          const result = yield* checked(real, source, mode);

          assert(Schema.is(ZoteroFilesRefused)(refusal), String(refusal));
          expect(result, JSON.stringify(result)).toMatchObject({
            ok: false,
            checks: {
              properties: { status: "passed" },
              body: {
                status: "failed",
                diagnostics: [
                  { code: "zotero-files-refused", message: refusal.message },
                ],
              },
              annotations: { status: "passed" },
            },
            ...(mode === "update" ? { operation: { outcome: "refused" } } : {}),
          });
        }),
    );

    it.effect.each(["update", "create"] as const)(
      "passes the note that the real %s writes when it prints neither",
      (mode) =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          const source = reversingSource();
          const content = yield* Effect.promise(() =>
            written(real, source, mode),
          );
          const result = yield* checked(real, source, mode);

          expect(result.ok, JSON.stringify(result)).toBe(true);
          expect(result.outputs.body).toBe(splitNote(content).body);
        }),
    );

    it.effect(
      "previews the update that the real one writes when only the text of an annotation prints the file",
      () =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          const source = printing("zt.fileLink()").replace(
            /(?<=\{% managed %\}).*(?=\{% endmanaged %\})/,
            "<%= zt.title %>",
          );
          const content = yield* Effect.promise(() =>
            written(real, source, "update"),
          );
          const result = yield* checked(real, source, "update");

          expect(result.outputs.body).toBe(splitNote(content).body);
          expect(result, JSON.stringify(result)).toMatchObject({
            ok: false,
            checks: {
              body: { status: "passed" },
              annotations: {
                status: "failed",
                diagnostics: [
                  { code: "zotero-files-refused" },
                  { code: "zotero-files-refused" },
                ],
              },
            },
            operation: { outcome: "previewed" },
          });
        }),
    );

    it.effect(
      "passes the body of a new note whose property removes the annotations that print the file",
      () =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          const source = printing("zt.fileLink()").replace(
            "js: zt.title",
            "js: (zt.annotations.splice(0), zt.title)",
          );
          const content = yield* Effect.promise(() =>
            written(real, source, "create"),
          );
          const result = yield* checked(real, source, "create");

          expect(result.checks, JSON.stringify(result)).toMatchObject({
            body: { status: "passed" },
            annotations: { status: "failed" },
          });
          expect(result.outputs.body).toBe(splitNote(content).body);
        }),
    );

    it.effect(
      "reports new images that the update preview did not draw or save",
      () =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          real.client.sqlite.exec("update itemAnnotations set type = 3");
          excerptImages.mockImplementation(plannedExcerpts);
          const unused = yield* checked(real, reversingSource(), "update");
          expect(unused.ok).toBe(true);
          const result = yield* checked(
            real,
            printing("zt.imgLink()"),
            "update",
          );
          const unchecked = { code: "excerpt-images-unchecked" };
          expect(result).toMatchObject({
            ok: true,
            operation: { outcome: "previewed" },
            checks: {
              body: {
                status: "not-checked",
                diagnostics: [],
                warnings: [
                  {
                    ...unchecked,
                    message: matching(expect.stringContaining("page 3")),
                  },
                ],
              },
              annotations: {
                status: "not-checked",
                diagnostics: [],
                warnings: [
                  { ...unchecked, annotation: { key: "ANNA2345" } },
                  { ...unchecked, annotation: { key: "ANNB2345" } },
                ],
              },
            },
          });
        }),
    );

    it.effect(
      "warns about image and ink annotations without failing Default",
      () =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          real.client.sqlite.exec(
            "update itemAnnotations set type = case pageLabel when '2' then 3 else 4 end",
          );
          excerptImages.mockImplementation(plannedExcerpts);
          const f = yield* scopedFixture(SOURCE, {}, real.client);
          const result = yield* f.check({
            profile: "default",
            mode: "update",
            key: "MAIN2345",
          });

          expect(result).toMatchObject({
            ok: true,
            operation: { outcome: "previewed" },
            checks: {
              body: { status: "passed" },
              annotations: {
                status: "not-checked",
                warnings: [
                  { message: matching(expect.stringContaining("page 2")) },
                  { message: matching(expect.stringContaining("page 3")) },
                ],
              },
            },
          });
        }),
    );

    it.effect(
      "previews an unchecked property image when only standalone annotations fail",
      () =>
        Effect.gen(function* () {
          const real = yield* unavailable;
          real.client.sqlite.exec("update itemAnnotations set type = 3");
          excerptImages.mockImplementation(plannedExcerpts);
          const source = reversingSource("zt.annotations[0].imgLink()")
            .replace("on <%= zt.text %>", "on <%= zt.fileLink() %>")
            .replace(
              /(?<=\{% managed %\}).*(?=\{% endmanaged %\})/,
              "<%= zt.title %>",
            );
          const result = yield* checked(real, source, "update");

          expect(result).toMatchObject({
            ok: false,
            operation: { outcome: "previewed" },
            checks: {
              body: {
                status: "not-checked",
                warnings: [{ code: "excerpt-images-unchecked" }],
              },
              annotations: { status: "failed" },
            },
          });
        }),
    );

    it.effect("fails a partial only when it prints the file", () =>
      Effect.gen(function* () {
        const real = yield* unavailable;
        const f = yield* scopedFixture(SOURCE, {}, real.client);
        const check = Effect.fnUntraced(function* (text: string) {
          const draft = yield* f.draft(`---\nlanguage: liquid\n---\n${text}`);
          return yield* f.check({
            document: "partial:new",
            draft,
            root: "annotation",
            key: "ANNA2345",
            output: "all",
          });
        });
        const prints = yield* check("Link {{ zt.fileLink }}.");
        const without = yield* check("{{ zt.text }}");

        expect(prints, JSON.stringify(prints)).toMatchObject({
          ok: false,
          checks: {
            partial: {
              status: "failed",
              diagnostics: [
                {
                  code: "zotero-files-refused",
                  message: matching(expect.stringContaining("paper.pdf")),
                },
              ],
            },
          },
          outputs: { partial: "Link ." },
        });
        expect(without, JSON.stringify(without)).toMatchObject({
          ok: true,
          outputs: { partial: "Use readable figures." },
        });
      }),
    );
  });

  it.effect(
    "retains the selected baseline identity and recovery when reading its bytes fails",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(SOURCE, {
          "Notes/Unreadable.md": existing,
        });
        vi.spyOn(f.app.vault, "cachedRead").mockRejectedValue(
          new Error("Permission denied"),
        );
        const result = yield* f.check({ mode: "update", key: "ABCD2345" });
        expect(result).toMatchObject({
          ok: false,
          baseline: {
            kind: "real",
            path: "Notes/Unreadable.md",
            indexedKey: "ABCD2345",
            revision: null,
          },
          diagnostic: {
            code: "BASELINE_READ_FAILED",
            hint: "Restore access to 'Notes/Unreadable.md' and correct its frontmatter, then run the check again with note=Notes/Unreadable.md.",
          },
        });
      }),
  );

  it.effect.each(["real", "supplied"] as const)(
    "retains the %s baseline identity and recovery for invalid frontmatter",
    (kind) =>
      Effect.gen(function* () {
        const malformed = "---\ntags: [broken\n---\nMy note";
        const f = yield* scopedFixture(
          SOURCE,
          kind === "real" ? { "Notes/Broken.md": malformed } : {},
        );
        const result = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          ...(kind === "supplied" ? { existing: malformed } : {}),
        });
        expect(result).toMatchObject({
          ok: false,
          baseline: {
            kind,
            path: kind === "real" ? "Notes/Broken.md" : null,
            revision: matching(expect.any(String)),
          },
          diagnostic: {
            code: "BASELINE_READ_FAILED",
            hint:
              kind === "real"
                ? "Restore access to 'Notes/Broken.md' and correct its frontmatter, then run the check again with note=Notes/Broken.md."
                : "Correct the supplied existing=<text> frontmatter and run the check again.",
          },
        });
      }),
  );

  it.effect(
    "labels a synthetic baseline and preserves a supplied static body",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const synthetic = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          profile: "Books",
          output: "body",
        });
        expect(synthetic).toMatchObject({
          ok: true,
          baseline: { kind: "synthetic", path: null, revision: null },
          outputs: {
            body: "# Paper\n%%zt-managed%%\nManaged\n\n%%/zt-managed%%\n",
          },
        });
        const result = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          existing: "My static note.\n",
          profile: "Books",
          output: "body",
        });
        expect(result.outputs.body).toBe("My static note.\n");
      }),
  );

  it.effect(
    "reports append conflicts, keep/replace, spread omission and static deletion against the baseline",
    () =>
      Effect.gen(function* () {
        const source = `---
id: Bk3Qn7XvT2Lp
name: Books
version: 1.0.0
contract: 5
filename: Paper
frontmatter:
  - key: tags
    merge: append
    value: [new]
  - key: personal
    merge: keep
    value: ignored
  - key: title
    value: Changed
  - key: remove
    value: { $if: 'false', then: value }
  - value: { $if: 'false', then: { untouched: no } }
---
Static template
--- zotlit:annotation ---
Annotation`;
        const f = yield* scopedFixture(source);
        const result = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          profile: "Books",
          existing:
            "---\npersonal: Mine\ntags: conflict\nremove: old\nuntouched: retained\n---\nPersonal body",
          output: "all",
        });
        expect(result, JSON.stringify(result)).toMatchObject({
          ok: true,
          checks: {
            body: { behavior: "static-body" },
            fold: {
              diagnostics: [{ code: "property-append-conflict", position: 1 }],
            },
          },
        });
        expect(result.outputs.body).toBe("Personal body");
        expect(result.outputs.fold).toMatchObject({
          personal: "Mine",
          tags: "conflict",
          untouched: "retained",
          title: "Changed",
        });
        expect(result.outputs.fold).not.toHaveProperty("remove");
        expect(result.outputs.properties).toEqual(
          expect.arrayContaining([
            {
              key: "remove",
              position: 4,
              missing: true,
              merge: "replace",
              omission: "static-key-deleted",
            },
            {
              position: 5,
              missing: true,
              omission: "spread-omitted",
              merge: "replace",
            },
          ]),
        );
      }),
  );

  it.effect.each([
    {
      part: "the managed section",
      note: "has a managed region",
      draft: '{% managed %}{% render "absent" with zt as zt %}',
      supplied: existing,
      managed: "failed",
    },
    {
      part: "the text before the managed section",
      note: "does not exist",
      draft: '{% render "absent" with zt as zt %}{% managed %}',
      supplied: null,
      managed: "passed",
    },
  ])(
    "fails the body of an update when $part cannot render and the note $note",
    ({ draft, supplied, managed }) =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(SOURCE.replace("{% managed %}", draft));
        const result = yield* f.check({
          mode: "update",
          key: "ABCD2345",
          profile: "Books",
          output: "all",
          ...(supplied === null ? {} : { existing: supplied }),
        });
        expect(result, JSON.stringify(result)).toMatchObject({
          ok: false,
          checks: {
            body: {
              status: "failed",
              diagnostics: [{ code: "missing-partial" }],
            },
            managed: { status: managed },
          },
        });
        expect(result.outputs).not.toHaveProperty("body");
      }),
  );

  it.effect("refuses failed properties without presenting a partial fold", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture(
        SOURCE.replace(
          'value: "${zt.title}"',
          'value: { $eval: "missing.value" }',
        ),
      );
      const result = yield* f.check({
        mode: "update",
        key: "ABCD2345",
        existing,
        output: "all",
      });
      expect(result).toMatchObject({
        ok: false,
        operation: { outcome: "refused" },
        checks: {
          properties: { status: "failed" },
          fold: { status: "not-checked" },
          frontmatter: { status: "not-checked" },
        },
      });
      expect(result.outputs).not.toHaveProperty("fold");
    }),
  );

  it.effect(
    "checks all create components, folds independent contributions, and discloses complete output",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const result = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          output: "all",
        });
        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result.freshness.state).toBe("current");
        expect(result.outputs.filename).toBe("Paper");
        expect(result.outputs.body).toContain("# Paper");
        expect(result.outputs.managed).toContain("Managed");
        expect(result.outputs.properties).toMatchObject([
          { key: "title", value: "Paper", position: 1 },
          { key: "tags", value: ["first"], position: 2 },
          { key: "tags", value: ["second"], position: 3 },
        ]);
        expect(result.outputs.fold).toMatchObject({
          title: "Paper",
          tags: ["first", "second"],
          "zotero-key": "ABCD2345",
        });
        expect(parse(result.outputs.frontmatter)).toEqual(result.outputs.fold);
        expect(result.outputs.annotations).toMatchObject([
          {
            key: "ANNQ2345",
            check: { status: "passed", output: "An observation" },
          },
        ]);
        const compact = yield* f.check({ attempt: result.attempt });
        expect(compact.checks).toEqual(result.checks);
        expect(compact.outputs).toBeUndefined();
        const selected = yield* f.check({
          attempt: result.attempt,
          output: "filename,managed",
        });
        expect(Object.keys(selected.outputs)).toEqual(["filename", "managed"]);
        expect(selected.checks).toEqual(compact.checks);
      }),
  );

  it.effect(
    "validates saved and built-in Profiles structurally without loading an item",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        for (const profile of ["Books", "default"]) {
          const result = yield* f.check({ profile });
          expect(result).toMatchObject({
            ok: true,
            rendering: "not-checked",
            checks: {
              structure: { status: "passed" },
              body: { status: "not-checked" },
            },
          });
        }
        expect(templateData).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "fails an undisclosed annotation and keeps the failed attempt evidence after a new run",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(
          SOURCE.replace(
            "{{ zt.comment }}",
            '{% render "absent" with zt as zt %}',
          ),
        );
        const failed = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          output: "filename",
        });
        expect(failed).toMatchObject({
          ok: false,
          outputs: { filename: "Paper" },
          checks: {
            body: { status: "passed" },
            annotations: {
              status: "failed",
              diagnostics: [{ code: "missing-partial" }],
            },
          },
        });
        expect(
          failed.checks.annotations.diagnostics[0].evidence,
        ).toBeUndefined();
        const evidence = yield* f.check({
          attempt: failed.attempt,
          evidence: "full",
          output: "all",
        });
        expect(
          evidence.checks.annotations.diagnostics[0].evidence,
        ).toBeDefined();
        const rerun = yield* f.check({ profile: "Books", key: "ABCD2345" });
        expect(rerun.attempt).not.toBe(failed.attempt);
        const checkResult = yield* f.check({
          attempt: failed.attempt,
          evidence: "full",
          output: "all",
        });
        expect(checkResult).toEqual(evidence);
      }),
  );

  it.effect("runs independent components when a body partial fails", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture(
        SOURCE.replace(
          "# {{ zt.title }}",
          '{% render "absent" with zt as zt %}',
        ),
      );
      const checkResult = yield* f.check({ profile: "Books", key: "ABCD2345" });
      expect(checkResult).toMatchObject({
        ok: false,
        checks: {
          body: { status: "failed" },
          filename: { status: "passed" },
          fold: { status: "passed" },
          annotations: { status: "passed" },
        },
      });
    }),
  );

  it.effect("reports JSON-e entry errors with their key and position", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture(
        SOURCE.replace(
          'value: "\u0024{zt.title}"',
          "value: { $eval: missing.property }",
        ),
      );
      const result = yield* f.check({
        profile: "Books",
        key: "ABCD2345",
        output: "filename",
      });
      expect(result).toMatchObject({
        ok: false,
        checks: {
          properties: {
            status: "failed",
            diagnostics: [{ key: "title", position: 1 }],
          },
          filename: { status: "passed" },
        },
      });
    }),
  );

  it.effect("refuses an inert JS spread before compilation", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture(
        SOURCE.replace(
          "  - key: tags\n    merge: append\n    value: [second]",
          '  - js: "invalid javascript !!!"',
        ),
      );
      const compile = vi.spyOn(
        f.template,
        "prepareLiteratureNoteTemplateSource",
      );
      const result = yield* f.check({ profile: "Books", key: "ABCD2345" });
      expect(result).toMatchObject({
        ok: false,
        diagnostic: { code: "ETA_OPT_IN_REQUIRED" },
        checks: {
          properties: {
            status: "failed",
            entries: [{ position: 3, status: "failed" }],
            diagnostics: [{ code: "property-javascript", position: 3 }],
          },
        },
      });
      const evidence = yield* f.check({
        attempt: result.attempt,
        evidence: "full",
      });
      expect(evidence.diagnostic.evidence).toMatchObject({
        kind: "javascript-gate",
        enabled: false,
        entries: [{ position: 3, expression: "invalid javascript !!!" }],
      });
      expect(compile).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    "uses the native annotation root and retains Citation Template failure reports",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(
          SOURCE.replace("{{ zt.comment }}", "{{ zt.citation }}"),
        );
        const load = templateData.getMockImplementation()!;
        let broken = false;
        templateData.mockImplementation((key, root) =>
          root === "annotation"
            ? Effect.succeed({
                kind: "data",
                data: withAnnotationCitation(
                  annotationOf({ indexedKey: key }),
                  () => {
                    if (broken)
                      throw new TemplateError("Citation failed", "citation");
                    return "(Citation present)";
                  },
                ),
              })
            : load(key, root),
        );
        const checkResult = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          output: "annotations",
        });
        expect(checkResult).toMatchObject({
          ok: true,
          outputs: {
            annotations: [{ check: { output: "(Citation present)" } }],
          },
        });
        broken = true;
        const failed = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          evidence: "full",
        });
        expect(failed).toMatchObject({
          ok: false,
          checks: {
            annotations: {
              status: "failed",
              diagnostics: [
                {
                  report: {
                    context: {
                      selection: "ANNQ2345",
                      root: "annotation",
                      zotlitVersion: "test",
                      hostVersion: "Obsidian 1.0.0-test",
                    },
                    identity: {
                      previewMode: "create",
                      snapshotRevision: failed.attemptContext.dataRevision,
                    },
                  },
                },
              ],
            },
          },
        });
        expect(failed.attemptContext.dataRevision).toHaveLength(64);
      }),
  );

  it.effect(
    "binds two annotation failure reports to their own loaded roots and revisions",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        const load = templateData.getMockImplementation()!;
        let firstComment = "First revision";
        templateData.mockImplementation((key, root) =>
          Effect.gen(function* () {
            if (root === "annotation")
              return {
                kind: "data" as const,
                data: withAnnotationCitation(
                  annotationOf({
                    indexedKey: key,
                    comment:
                      key === "ANNQ2345" ? firstComment : "Second annotation",
                  }),
                  () => {
                    throw new TemplateError(
                      `Citation failed for ${key}`,
                      "citation",
                    );
                  },
                ),
              };
            return yield* load(key, root);
          }),
        );
        noteContext.mockReturnValue(
          Effect.succeed(
            contextOf({
              ...LOADED_NOTE,
              annotations: [
                { indexedKey: "ANNQ2345" },
                { indexedKey: "1:ANNO6789" },
              ],
            }),
          ),
        );
        const failed = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          evidence: "full",
        });
        const diagnostics = failed.checks.annotations.diagnostics;
        expect(diagnostics).toMatchObject([
          {
            evidence: { message: "Citation failed for ANNQ2345" },
            report: {
              section: "annotation",
              context: { root: "annotation", selection: "ANNQ2345" },
              identity: { annotationId: "ANNQ2345" },
            },
          },
          {
            evidence: { message: "Citation failed for 1:ANNO6789" },
            report: {
              section: "annotation",
              context: { root: "annotation", selection: "1:ANNO6789" },
              identity: { annotationId: "1:ANNO6789" },
            },
          },
        ]);
        const firstRevision = diagnostics[0].report.identity.annotationRevision;
        const secondRevision =
          diagnostics[1].report.identity.annotationRevision;
        expect(firstRevision).toHaveLength(64);
        expect(secondRevision).toHaveLength(64);
        expect(firstRevision).not.toBe(secondRevision);
        firstComment = "Changed annotation data";
        const rerun = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          evidence: "full",
        });
        expect(
          rerun.checks.annotations.diagnostics[0].report.identity
            .annotationRevision,
        ).not.toBe(firstRevision);
        expect(
          rerun.checks.annotations.diagnostics[1].report.identity
            .annotationRevision,
        ).toBe(secondRevision);
        const checkResult = yield* f.check({
          attempt: failed.attempt,
          evidence: "full",
        });
        expect(checkResult).toEqual(failed);
      }),
  );

  it.effect(
    "preserves authored evidence properties in selected and full output",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture(
          SOURCE.replace(
            'value: "\u0024{zt.title}"',
            "value: { evidence: authored, nested: { evidence: retained } }",
          ),
        );
        const result = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          output: "fold",
        });
        expect(result.outputs.fold.title).toEqual({
          evidence: "authored",
          nested: { evidence: "retained" },
        });
        const checkResult = yield* f.check({
          attempt: result.attempt,
          output: "all",
        });
        expect(checkResult).toMatchObject({
          outputs: { fold: { title: { evidence: "authored" } } },
        });
      }),
  );

  it.effect(
    "withholds completed checks and outputs when post-check source identity fails",
    () =>
      Effect.gen(function* () {
        const f = yield* scopedFixture();
        let reads = 0;
        Object.defineProperty(f.zoteroPref, "sourceId", {
          get: () => (++reads === 1 ? "fixture" : "changed"),
        });
        const result = yield* f.check({
          profile: "Books",
          key: "ABCD2345",
          output: "all",
          "expect-source": "fixture",
        });
        expect(result).toMatchObject({
          ok: false,
          diagnostic: { code: "SOURCE_SUPERSEDED" },
        });
        expect(result.checks).toBeUndefined();
        expect(result.outputs).toBeUndefined();
      }),
  );

  it.effect("treats empty rendered outputs as success", () =>
    Effect.gen(function* () {
      const f = yield* scopedFixture(
        SOURCE.replace(
          'filename: "{{ zt.title }}"',
          'filename: "{{ zt.missing }}"',
        )
          .replace(
            "# {{ zt.title }}\n{% managed %}Managed{% endmanaged %}\n",
            "",
          )
          .replace("{{ zt.comment }}", ""),
      );
      const result = yield* f.check({
        profile: "Books",
        key: "ABCD2345",
        output: "all",
      });
      expect(result).toMatchObject({
        ok: true,
        outputs: {
          filename: "",
          body: "\n",
          annotations: [{ check: { status: "passed", output: "" } }],
        },
      });
    }),
  );
});
