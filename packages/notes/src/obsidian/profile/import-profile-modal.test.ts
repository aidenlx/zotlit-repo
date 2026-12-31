import type { ProfileNoteDraft } from "#obsidian/note-feature/service.ts";
import type {
  PreparedProfileImport,
  ProfileImport,
  ProfileImportOptions,
} from "#obsidian/profile/service.ts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
// @vitest-environment happy-dom
import type { App } from "obsidian";
import { ButtonComponent, TextComponent } from "obsidian";
import { expect, vi } from "vitest";

import {
  ToggleComponent,
  controlsOf,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { anything } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ImportProfileDeps } from "./import-profile-modal.ts";
import { ImportProfileModal } from "./import-profile-modal.ts";

import { profileReader } from "#__fixtures__/profile/reader.ts";
import { profileServiceFixture } from "#__fixtures__/profile/service.ts";

const id = "Ry4Ua8Nv2Mx6" as ProfileId;
function replaceToggle(container: HTMLElement, name: string) {
  const label = m.profile_import_partial_replace({ name });
  const row = [...container.querySelectorAll<HTMLElement>("*")].find(
    (element) =>
      element.textContent === label &&
      controlsOf(element).some((control) => control instanceof ToggleComponent),
  )!;
  return controlsOf(row).find((control) => control instanceof ToggleComponent)!;
}
function observeButtons() {
  using stack = new DisposableStack();
  const primary = stack.use(vi.spyOn(ButtonComponent.prototype, "setCta"));
  const destructive = stack.use(
    vi.spyOn(ButtonComponent.prototype, "setDestructive"),
  );
  const clicks = stack.use(vi.spyOn(ButtonComponent.prototype, "onClick"));
  const disabled = stack.use(
    vi.spyOn(ButtonComponent.prototype, "setDisabled"),
  );
  const cleanup = stack.move();
  const instance = () =>
    destructive.mock.instances.at(-1) ?? primary.mock.instances.at(-1);
  return {
    click() {
      return clicks.mock.calls[
        clicks.mock.instances.lastIndexOf(instance())
      ]![0]({} as MouseEvent);
    },
    disabled() {
      const button = instance();
      if (!button) return true;
      const index = disabled.mock.instances.lastIndexOf(button);
      return disabled.mock.calls[index]?.[0] ?? false;
    },
    replacing: () => destructive.mock.instances.length > 0,
    [Symbol.dispose]: () => cleanup.dispose(),
  };
}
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

function fixture(
  kind: "fresh" | "replace" = "fresh",
  partials: PreparedProfileImport["partials"][number][] = [
    { name: "summary", verdict: "write", document: "Summary" },
    { name: "authors", verdict: "conflict", document: "Authors" },
    { name: "venue-line", verdict: "unchanged", document: "Venue" },
  ],
) {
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
    kind,
    held: {
      label: "Held",
      version: "1.0.0",
      literatureNotes: 2,
      importedNotes: 1,
      keptFolders: [],
    },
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
        { name: "venue-line", language: "liquid", source: "Venue" },
      ],
    },
    partials,
    source: "Shared source",
    path: "templates/zotlit-profile.shared.md",
    profile: {
      ...profileReader().resolveProfile("default")!,
      bindings: {
        ...profileReader().resolveProfile("default")!.bindings,
        "citation.references-style": "missing-style",
      },
    },
    previewSource: () => "Shared source",
    import: save,
  };
  const prepareImport = vi.fn<ImportProfileDeps["prepareImport"]>(
    async () => plan,
  );
  const deps: ImportProfileDeps = {
    app: stubService<App>("App", {}),
    base: profileReader().resolveProfile("default")!,
    prepareImport,
    previewNote: async () =>
      draft({
        properties: { "zotlit-profile": "Shared (Ry4Ua8Nv2Mx6)" },
        body: "Recipient item",
      }),
  };
  const modal = new ImportProfileModal(deps, {
    source: "IMPORTED SOURCE",
    plan,
    styles: [],
  });
  modal.contentEl = document.createElement("div");
  modal.modalEl = document.createElement("div");
  return { modal, prepareImport, save, deps, plan };
}

it("opens fresh consent with metadata, recipient preview, editable bindings and one-file effects", async () => {
  using buttons = observeButtons();
  using text = vi.spyOn(TextComponent.prototype, "onChange");
  const f = fixture();
  f.modal.onOpen();
  expect(f.modal.contentEl.querySelector("textarea")).toBeNull();
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
  expect(f.prepareImport).toHaveBeenCalledWith("IMPORTED SOURCE", {
    citationStyle: null,
    includeMatch: true,
  });
  text.mock.calls[0]![0]("Reading");
  expect(f.prepareImport).toHaveBeenLastCalledWith("IMPORTED SOURCE", {
    folder: "Reading",
    citationStyle: null,
    includeMatch: true,
  });
  expect(f.save).not.toHaveBeenCalled();
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
  buttons.click();
  await expect(f.modal.result).resolves.toMatchObject({ id });
  expect(f.save).toHaveBeenCalledWith({
    includeMatch: true,
    replacePartials: [],
  });
});

it("keeps a partial the reader leaves alone and replaces the one they approve", async () => {
  using buttons = observeButtons();
  const f = fixture();
  f.modal.onOpen();
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
  const toggle = replaceToggle(f.modal.contentEl, "authors");
  expect(toggle.getValue()).toBe(false);
  toggle.toggle(true);
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
  buttons.click();
  await expect(f.modal.result).resolves.toMatchObject({ id });
  expect(f.save).toHaveBeenCalledWith({
    includeMatch: true,
    replacePartials: ["authors"],
  });
});

it("previews a conflicting partial with the reader's keep-or-replace choice", async () => {
  const f = fixture();
  Object.assign(f.plan, {
    previewSource: ({ replacePartials = [] }: { replacePartials?: string[] }) =>
      replacePartials.includes("authors")
        ? "Bundled authors preview"
        : "Local authors preview",
  });
  const previewNote = vi.fn<NonNullable<ImportProfileDeps["previewNote"]>>(
    async (_profile, source) => draft({ body: source }),
  );
  f.deps.previewNote = previewNote;

  f.modal.onOpen();
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() =>
    expect(previewNote).toHaveBeenLastCalledWith(
      anything(),
      "Local authors preview",
    ),
  );
  replaceToggle(f.modal.contentEl, "authors").toggle(true);
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() =>
    expect(previewNote).toHaveBeenLastCalledWith(
      anything(),
      "Bundled authors preview",
    ),
  );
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

function matchToggle(modal: ImportProfileModal) {
  return [
    modal.contentEl,
    ...modal.contentEl.querySelectorAll<HTMLElement>("*"),
  ]
    .flatMap(controlsOf)
    .findLast((component) => component instanceof ToggleComponent);
}

async function realImportFixture(
  held: boolean,
  source = incoming,
  files: Record<string, string> = {},
) {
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
  const prepareImport = vi.fn((text: string, options?: ProfileImportOptions) =>
    f.bridge.runPromise(
      f.profileService
        .prepareImport(text, options)
        .pipe(Effect.map((next) => importOn(next))),
    ),
  );
  const deps: ImportProfileDeps = {
    app: f.app,
    base: f.bridge.runSync(f.profile.resolveProfile("default"))!,
    prepareImport,
    previewNote: async () => draft(),
  };
  const plan = await prepareImport(source);
  const modal = new ImportProfileModal(deps, { source, plan, styles: [] });
  modal.contentEl = document.createElement("div");
  modal.modalEl = document.createElement("div");
  const cleanup = stack.move();
  return {
    ...f,
    modal,
    deps,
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
    await using f = await realImportFixture(held);
    using buttons = observeButtons();
    f.modal.onOpen();
    expect(matchToggle(f.modal)?.getValue()).toBe(true);
    await f.prepareImport.mock.results.at(-1)!.value;
    await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
    matchToggle(f.modal)!.toggle(includeMatch);
    await f.prepareImport.mock.results.at(-1)!.value;
    await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
    await buttons.click();
    await expect(f.modal.result).resolves.toMatchObject({ id });
    expect(f.vault.contents.get(importedPath)).toBe(
      includeMatch ? incoming : incomingPrefix + incomingSuffix,
    );
  },
);

it("retains unchecked consent when a fresh ID becomes Replace, and cancels without writes", async () => {
  await using f = await realImportFixture(false);
  using buttons = observeButtons();
  f.modal.onOpen();
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
  f.vault.createFile(importedPath, incoming.replace("2.0.0", "1.0.0"));
  matchToggle(f.modal)!.toggle(false);
  await f.prepareImport.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(buttons.replacing()).toBe(true));
  expect(matchToggle(f.modal)?.getValue()).toBe(false);
  const before = new Map(f.vault.contents);
  f.modal.onClose();
  await expect(f.modal.result).resolves.toBeUndefined();
  expect(f.vault.contents).toEqual(before);
});

it.each(["3.0.0"])(
  "keeps Replace consent stale after the local file changes to %s and Match is toggled",
  async (version) => {
    await using f = await realImportFixture(true);
    using buttons = observeButtons();
    f.modal.onOpen();
    const changed = incoming
      .replace("2.0.0", version)
      .replace("Incoming body", "New local body");
    f.vault.modifyFile(importedPath, changed);
    matchToggle(f.modal)!.toggle(false);
    await f.prepareImport.mock.results.at(-1)!.value;
    await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
    await buttons.click();
    expect(f.vault.contents.get(importedPath)).toBe(changed);
    f.modal.onClose();
  },
);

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
  await using f = await realImportFixture(false, keptPartialSource, {
    "templates/zotlit-partial.Authors.md": "Mine",
    "templates/zotlit-partial.summary.md":
      "---\nlanguage: liquid\n---\nTheir summary",
  });
  let previewBody: string | undefined;
  f.deps.previewNote = async (_profile, preview) => {
    previewBody = f.bridge
      .runSync(f.template.prepareLiteratureNoteTemplateSource(preview))
      .renderForCreate({ title: "First" });
    return draft({ body: previewBody });
  };
  using buttons = observeButtons();
  f.modal.onOpen();
  await vi.waitFor(() => expect(buttons.disabled()).toBe(false));
  expect(previewBody).toContain("Their summary Their authors");
  await buttons.click();
  await expect(f.modal.result).resolves.toMatchObject({ id });
  expect(savedProfile(f).renderForCreate({ title: "First" })).toContain(
    "Their summary Their authors",
  );
});

it("replaces a held Profile with one that keeps a partial, and the result creates and updates notes", async () => {
  await using f = await realImportFixture(true, keptPartialSource, {
    "templates/zotlit-partial.Authors.md": "Mine",
  });
  using buttons = observeButtons();
  f.modal.onOpen();
  await buttons.click();
  await expect(f.modal.result).resolves.toMatchObject({ id });
  const saved = savedProfile(f);
  expect(saved.renderForCreate({ title: "First" })).toContain(
    "Their summary Their authors",
  );
  expect(JSON.stringify(saved.renderForUpdate({ title: "First" }))).toContain(
    "Their summary Their authors",
  );
});
