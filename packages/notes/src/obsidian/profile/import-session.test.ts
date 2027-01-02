import type { ProfileNoteDraft } from "#obsidian/note-feature/service.ts";
import type {
  PreparedProfileImport,
  ProfileImport,
  ProfileImportOptions,
} from "#obsidian/profile/service.ts";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";

import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { ZoteroFilesRefused } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { ImportProfileModal } from "./import-profile-modal.ts";
import type { ProfileImportPorts } from "./import-session.ts";
import { ProfileImportSession } from "./import-session.ts";

import { profileReader } from "#__fixtures__/profile/reader.ts";
import { profileServiceFixture } from "#__fixtures__/profile/service.ts";

const id = "Ry4Ua8Nv2Mx6" as ProfileId;
function draft(note: Partial<ProfileNoteDraft> = {}): ProfileNoteDraft {
  return {
    path: "Reading/Paper.md",
    properties: {},
    body: "Preview",
    create: cannotFail(
      "The import test does not create the preview",
      "create was called",
    ),
    ...note,
  };
}

function fixture() {
  const save = vi.fn(async () => ({
    id,
    label: "Shared",
    path: "templates/zotlit-profile.shared.md",
    document: "zotlit-profile.shared.md",
    bindings: {},
    match: {
      state: "absent" as const,
      summary: "No match",
    },
  }));
  const plan: PreparedProfileImport = {
    kind: "fresh",
    manifest: {
      id,
      name: "Shared",
      version: "2.0.0",
      contract: 2,
      author: "Research group",
      description: "Reading notes",
      filename: "{{ zt.title }}",
      language: "liquid",
      folder: "Sender",
      citationStyle: "missing-style",
      partials: [
        { name: "summary", language: "liquid", source: "Summary" },
        { name: "authors", language: "liquid", source: "Authors" },
      ],
    },
    partials: [
      { name: "summary", verdict: "write", document: "Summary" },
      { name: "authors", verdict: "conflict", document: "Authors" },
    ],
    source: "Shared source",
    path: "templates/zotlit-profile.shared.md",
    profile: {
      ...profileReader().resolveProfile("default")!,
      bindings: {
        ...profileReader().resolveProfile("default")!.bindings,
        "citation.references-style": "missing-style",
      },
    },
    previewSource: ({ replacePartials = [] } = {}) =>
      replacePartials.includes("authors")
        ? "Preview with authors"
        : "Preview without authors",
    import: save,
  };
  const prepareImport = vi.fn<ProfileImportPorts["prepareImport"]>(
    async () => plan,
  );
  const previewNote = vi.fn<NonNullable<ProfileImportPorts["previewNote"]>>(
    async (_profile, source) => draft({ body: source }),
  );
  const session = new ProfileImportSession(
    { prepareImport, previewNote },
    { source: "IMPORTED SOURCE", plan, styles: [] },
  );
  return { session, prepareImport, previewNote, save };
}

it("offers the import after a preview, without the Citation Style that this computer lacks", async () => {
  const { session, prepareImport, save } = fixture();
  expect(session.missingStyle).toBe("missing-style");
  expect(session.canImport).toBe(false);

  await session.check();
  expect(session.canImport).toBe(true);
  expect(session.state).toMatchObject({
    kind: "ready",
    preview: { body: "Preview without authors" },
  });
  await session.setFolder("Reading");
  expect(prepareImport).toHaveBeenLastCalledWith("IMPORTED SOURCE", {
    folder: "Reading",
    citationStyle: null,
    includeMatch: true,
  });
  await session.inheritCitationStyle();
  expect(prepareImport).toHaveBeenLastCalledWith("IMPORTED SOURCE", {
    folder: "Reading",
    inheritCitationStyle: true,
    includeMatch: true,
  });
  expect(save).not.toHaveBeenCalled();

  await expect(session.save()).resolves.toMatchObject({ id });
  expect(save).toHaveBeenCalledWith({
    includeMatch: true,
    replacePartials: [],
  });
});

it("previews and imports a conflicting partial as the reader chose", async () => {
  const { session, save } = fixture();
  await session.check();
  expect(session.replacesPartial("authors")).toBe(false);

  await session.replacePartial("authors", true);
  expect(session.state).toMatchObject({
    kind: "ready",
    preview: { body: "Preview with authors" },
  });
  await session.save();
  expect(save).toHaveBeenCalledWith({
    includeMatch: true,
    replacePartials: ["authors"],
  });
});

it("keeps the answer of the last edit when an earlier check ends after it", async () => {
  const { session, previewNote } = fixture();
  const slow = Promise.withResolvers<ProfileNoteDraft>();
  const previewed = Promise.withResolvers<void>();
  previewNote.mockImplementationOnce(() => {
    previewed.resolve();
    return slow.promise;
  });
  const first = session.check();
  await previewed.promise;
  await session.setFolder("Reading");
  slow.resolve(draft({ body: "Stale" }));
  await first;
  expect(session.state).toMatchObject({
    kind: "ready",
    preview: { body: "Preview without authors" },
  });
});

const missingFile = ZoteroFilesRefused.make({
  refusals: [
    {
      subject: { kind: "file", key: "IMAGE123", name: "Figure.png" },
      problem: { reason: "missing" },
    },
  ],
});

it("warns about a missing file in the preview and still imports the Profile", async () => {
  const { session, previewNote } = fixture();
  previewNote.mockResolvedValueOnce(draft({ refused: missingFile }));
  await session.check();
  expect(session.status).toEqual({
    tone: "muted",
    message: missingFile.message,
  });
  expect(session.canImport).toBe(true);
  await expect(session.save()).resolves.toMatchObject({ id });
});

it("refuses the import that has no preview, and names the problem", async () => {
  const { session, previewNote, save } = fixture();
  previewNote.mockRejectedValueOnce(new Error("The Profile cannot render"));
  await session.check();
  expect(session.state).toEqual({ kind: "refused" });
  expect(session.status).toEqual({
    tone: "error",
    message: "The Profile cannot render",
  });
  await expect(session.save()).resolves.toBeUndefined();
  expect(save).not.toHaveBeenCalled();
});

it("saves one time, and again after a failed write", async () => {
  const { session, save } = fixture();
  await session.check();
  const failed = Promise.withResolvers<never>();
  save.mockImplementationOnce(() => failed.promise);
  const first = session.save();
  expect(session.canImport).toBe(false);
  await expect(session.save()).resolves.toBeUndefined();
  expect(save).toHaveBeenCalledOnce();

  failed.reject(new Error("The disk is full"));
  await expect(first).resolves.toBeUndefined();
  expect(session.state.kind).toBe("ready");
  expect(session.status).toEqual({
    tone: "error",
    message: "The disk is full",
  });
  await expect(session.save()).resolves.toMatchObject({ id });
});

const incomingMatch = 'library == "group:987654"';
const incomingPrefix = `---
# Sender's layout
id: Ry4Ua8Nv2Mx6
name: Shared
version: 2.0.0
contract: 2
filename: '{{ zt.title }}'
`;
const incomingSuffix = `# Body stays intact
---
{% managed %}Incoming body{% endmanaged %}
--- zotlit:annotation ---
Annotation`;
const incoming = `${incomingPrefix}match: '${incomingMatch}'\n${incomingSuffix}`;
const importedPath = "templates/zotlit-profile.shared.md";

async function realImportFixture({
  held,
  source = incoming,
  files = {},
  previewNote = async () => draft(),
}: {
  held: boolean;
  source?: string;
  files?: Record<string, string>;
  previewNote?: NonNullable<ProfileImportPorts["previewNote"]>;
}) {
  await using stack = new AsyncDisposableStack();
  const f = stack.use(
    await profileServiceFixture({
      ...files,
      ...(held ? { [importedPath]: incoming.replace("2.0.0", "1.0.0") } : {}),
    }),
  );
  const importOn = (plan: ProfileImport): PreparedProfileImport => ({
    ...plan,
    previewSource: (preview) => f.bridge.runSync(plan.previewSource(preview)),
    import: (choice) => f.bridge.runPromise(plan.import(choice)),
  });
  const prepareImport = (text: string, options?: ProfileImportOptions) =>
    f.bridge.runPromise(
      f.profileService
        .prepareImport(text, options)
        .pipe(Effect.map((next) => importOn(next))),
    );
  const session = new ProfileImportSession(
    { prepareImport, previewNote },
    { source, plan: await prepareImport(source), styles: [] },
  );
  await session.check();
  const cleanup = stack.move();
  return {
    ...f,
    session,
    prepareImport,
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}

const fresh = { held: false };
const replace = { held: true };
it.each([
  { ...fresh, includeMatch: true },
  { ...replace, includeMatch: false },
])(
  "writes consented match bytes for held=$held and includeMatch=$includeMatch",
  async ({ held, includeMatch }) => {
    await using f = await realImportFixture({ held });
    expect(f.session.includesMatch).toBe(true);
    await f.session.includeMatch(includeMatch);
    await expect(f.session.save()).resolves.toMatchObject({ id });
    expect(f.vault.contents.get(importedPath)).toBe(
      includeMatch ? incoming : incomingPrefix + incomingSuffix,
    );
  },
);

it("retains unchecked consent when a fresh ID becomes Replace", async () => {
  await using f = await realImportFixture({ held: false });
  expect(f.session.state.kind).toBe("ready");
  f.vault.createFile(importedPath, incoming.replace("2.0.0", "1.0.0"));
  await f.session.includeMatch(false);
  expect(f.session.state).toMatchObject({
    kind: "replace",
    plan: { held: { version: "1.0.0" } },
  });
  expect(f.session.includesMatch).toBe(false);
  await f.session.save();
  expect(f.vault.contents.get(importedPath)).toBe(
    incomingPrefix + incomingSuffix,
  );
});

it("clears the preview warning when the import switches to Replace", async () => {
  await using f = await realImportFixture({
    held: false,
    previewNote: async () => draft({ refused: missingFile }),
  });
  expect(f.session.status?.message).toBe(missingFile.message);
  f.vault.createFile(importedPath, incoming.replace("2.0.0", "1.0.0"));
  await f.session.includeMatch(false);
  expect(f.session.state.kind).toBe("replace");
  expect(f.session.status).toBeUndefined();
  const saving = f.session.save();
  expect(f.session.status).toBeUndefined();
  await expect(saving).resolves.toMatchObject({ id });
});

it("leaves the local Profile untouched when the reader cancels Replace", async () => {
  await using f = await realImportFixture({ held: false });
  f.vault.createFile(importedPath, incoming.replace("2.0.0", "1.0.0"));
  await f.session.includeMatch(false);
  const { state } = f.session;
  if (state.kind !== "replace") throw new Error("Expected Replace");
  const before = new Map(f.vault.contents);
  using write = vi.spyOn(state.plan, "import");
  const modal = new ImportProfileModal(
    {
      app: f.app,
      base: profileReader().resolveProfile("default")!,
      prepareImport: f.prepareImport,
    },
    { source: incoming, plan: state.plan, styles: [] },
  );
  modal.contentEl.empty = () => {};
  modal.onClose();
  await expect(modal.result).resolves.toBeUndefined();
  expect(write).not.toHaveBeenCalled();
  expect(f.vault.contents).toEqual(before);
});

it("refuses to replace a Profile that changed after the reader saw it, also after an edit", async () => {
  await using f = await realImportFixture({ held: true });
  const changed = incoming
    .replace("2.0.0", "3.0.0")
    .replace("Incoming body", "New local body");
  f.vault.modifyFile(importedPath, changed);
  await f.session.includeMatch(false);
  await expect(f.session.save()).resolves.toBeUndefined();
  expect(f.session.status?.tone).toBe("error");
  expect(f.session.status?.message).toBeTruthy();
  expect(f.vault.contents.get(importedPath)).toBe(changed);
});

const keptPartialSource = `---
id: Ry4Ua8Nv2Mx6
name: Shared
version: 2.0.0
contract: 2
filename: '{{ zt.title }}'
partials:
  - name: summary
    language: liquid
    source: Their summary
  - name: authors
    language: liquid
    source: Their authors
---
{% managed %}{% render "summary" %} {% render "authors" %}{% endmanaged %}
--- zotlit:annotation ---
Annotation`;

function savedProfile(f: Awaited<ReturnType<typeof realImportFixture>>) {
  return f.bridge.runSync(
    f.template.getLiteratureNoteTemplate("zotlit-profile.shared.md"),
  )!;
}

it("previews and imports a partial left in the Profile beside an identical one", async () => {
  await using f = await realImportFixture({
    held: false,
    source: keptPartialSource,
    files: {
      "templates/zotlit-partial.Authors.md": "Mine",
      "templates/zotlit-partial.summary.md":
        "---\nlanguage: liquid\n---\nTheir summary",
    },
    previewNote: async (_profile, preview) => draft({ body: preview }),
  });
  const { state } = f.session;
  if (state.kind !== "ready") throw new Error(f.session.status?.message);
  expect(
    f.bridge
      .runSync(
        f.template.prepareLiteratureNoteTemplateSource(state.preview.body),
      )
      .renderForCreate({ title: "First" }),
  ).toContain("Their summary Their authors");
  await expect(f.session.save()).resolves.toMatchObject({ id });
  expect(savedProfile(f).renderForCreate({ title: "First" })).toContain(
    "Their summary Their authors",
  );
});

it("replaces a held Profile with one that keeps a partial, and the result creates and updates notes", async () => {
  await using f = await realImportFixture({
    held: true,
    source: keptPartialSource,
    files: {
      "templates/zotlit-partial.Authors.md": "Mine",
    },
  });
  await expect(f.session.save()).resolves.toMatchObject({ id });
  const saved = savedProfile(f);
  expect(saved.renderForCreate({ title: "First" })).toContain(
    "Their summary Their authors",
  );
  expect(JSON.stringify(saved.renderForUpdate({ title: "First" }))).toContain(
    "Their summary Their authors",
  );
});
