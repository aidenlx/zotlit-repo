import type { ObsidianOpenableAttachment } from "#core/attachment-open/resolve.ts";
import type { LiteratureNoteAttachmentsHandle } from "#obsidian/attachment-open/handle.ts";
import { Effect } from "effect";
import type {
  App,
  CachedMetadata,
  Command,
  MetadataCache,
  Workspace,
} from "obsidian";
import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  Menu,
  Notice,
  SuggestModal,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { AttachmentOpenDeps } from "./actions.ts";
import {
  addAttachmentOpenActions,
  openGesture,
  pdfPickerReader,
} from "./actions.ts";
import type { TargetOpener } from "./open-target.ts";

import { openOpener } from "#__fixtures__/attachment-open.ts";

beforeEach(() => {
  Menu.instances.length = 0;
  Notice.instances.length = 0;
});

const OPENABLE_FIXTURE: ObsidianOpenableAttachment[] = [
  {
    indexedKey: "ATCH2345",
    label: "Doe 2024.pdf",
    openPath: "file:/data/storage/ATCH2345/Doe 2024.pdf",
    absolutePath: "/data/storage/ATCH2345/Doe 2024.pdf",
  },
  {
    indexedKey: "ATCH6789",
    label: "Doe 2024 (supplement).pdf",
    openPath: "file:/data/storage/ATCH6789/Doe 2024 (supplement).pdf",
    absolutePath: "/data/storage/ATCH6789/Doe 2024 (supplement).pdf",
  },
];

const fixtureAttachments: LiteratureNoteAttachmentsHandle = {
  literatureNoteAttachments: (indexedKey) =>
    Promise.resolve({
      attachments: indexedKey === "ABCD2345" ? OPENABLE_FIXTURE : [],
      filesUnavailable: false,
    }),
};

function appWith(
  active: TFile | null = null,
  cache: CachedMetadata | null = null,
): App {
  return stubService<App>("App", {
    workspace: stubService<Workspace>("Workspace", {
      getActiveFile: () => active,
    }),
    metadataCache: stubService<MetadataCache>("MetadataCache", {
      getFileCache: () => cache,
    }),
  });
}

const unusedOpener = stubService<Pick<TargetOpener["Service"], "open">>(
  "TargetOpener",
  {},
);

function lookupDeps(
  attachments: LiteratureNoteAttachmentsHandle,
  overrides: Partial<AttachmentOpenDeps> = {},
): AttachmentOpenDeps {
  return {
    app: appWith(),
    attachments,
    bridge: { runAndForget: () => {} },
    opener: unusedOpener,
    ...overrides,
  };
}

describe("open-pdf command", () => {
  function register(deps: AttachmentOpenDeps): Command {
    let command: Command | undefined;
    addAttachmentOpenActions(
      {
        addCommand(value) {
          command = value;
          return value;
        },
      },
      deps,
    );
    if (!command) throw new Error("Command was not registered");
    return command;
  }

  it("opens the resolved Attachments through the Suggest modal picker once run", async () => {
    const file = new TFile();
    using shown = vi.spyOn(SuggestModal.prototype, "open");
    const open = vi.fn<TargetOpener["Service"]["open"]>(() =>
      Effect.succeed({ kind: "reader" }),
    );

    const app = appWith(file, { frontmatter: { "zotero-key": "ABCD2345" } });
    const deps = lookupDeps(fixtureAttachments, { app, opener: { open } });

    const command = register(deps);
    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);

    await vi.waitFor(() => expect(shown).toHaveBeenCalledOnce());
    const picker = shown.mock
      .contexts[0] as SuggestModal<ObsidianOpenableAttachment>;
    expect(picker.app).toBe(app);
    expect(picker.getSuggestions("")).toEqual(OPENABLE_FIXTURE);
    expect(Menu.instances).toEqual([]);
    expect(open).not.toHaveBeenCalled();

    picker.onChooseSuggestion(OPENABLE_FIXTURE[1]!, {} as KeyboardEvent);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      { kind: "attachment", attachmentKey: "ATCH6789" },
      false,
    );
  });

  it("finds a PDF in the Suggest modal picker by its name without accents", async () => {
    const file = new TFile();
    using shown = vi.spyOn(SuggestModal.prototype, "open");
    const accented: ObsidianOpenableAttachment[] = [
      { ...OPENABLE_FIXTURE[0]!, label: "Müller 2024 Łódź.pdf" },
      { ...OPENABLE_FIXTURE[1]!, label: "Doe 2024.pdf" },
    ];
    const app = appWith(file, { frontmatter: { "zotero-key": "ABCD2345" } });
    const deps = lookupDeps(
      {
        literatureNoteAttachments: () =>
          Promise.resolve({ attachments: accented, filesUnavailable: false }),
      },
      { app },
    );
    register(deps).checkCallback?.(false);

    await vi.waitFor(() => expect(shown).toHaveBeenCalledOnce());
    const picker = shown.mock
      .contexts[0] as SuggestModal<ObsidianOpenableAttachment>;
    expect(picker.getSuggestions("muller lodz")).toEqual([accented[0]]);
  });
});

describe("pdfPickerReader", () => {
  it("stays silent when unload ends an open that waits for the index", async () => {
    const { opener, bridge, gate, close, opened, handed, notices } =
      await openOpener({ prime: false });
    const read = gate();

    pdfPickerReader(openGesture(opener, bridge.runAndForget), {
      filesUnavailable: false,
    }).open(OPENABLE_FIXTURE[0]!, false);
    await read.waiting;
    const closing = close();
    read.release();
    await closing;

    expect(opened).toEqual([]);
    expect(handed).toEqual([]);
    expect(notices).toEqual([]);
  });
});
