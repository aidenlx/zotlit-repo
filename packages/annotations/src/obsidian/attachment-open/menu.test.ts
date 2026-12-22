import type { ObsidianOpenableAttachment } from "#core/attachment-open/resolve.ts";
import { Effect } from "effect";
import type { App, Menu as ObsidianMenu, MenuItem, Workspace } from "obsidian";
import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Menu, Notice } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { MenuItem as MockMenuItem } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { fileMenuHandler as handlerFor } from "@zotlit/plugin-services/__fixtures__/file-menu.ts";

import type { AttachmentOpenDeps } from "./actions.ts";
import { attachmentOpenFileMenu } from "./menu.ts";
import type { TargetOpener } from "./open-target.ts";

let resolved: ObsidianOpenableAttachment[] = [];

function obsidianMenu(menu: Menu): ObsidianMenu {
  const typed = Object.assign(stubService<ObsidianMenu>("Menu", {}), {
    addItem(callback: (item: MenuItem) => unknown): ObsidianMenu {
      menu.addItem((item) => callback(obsidianMenuItem(item)));
      return typed;
    },
  });
  return typed;
}

function obsidianMenuItem(item: MockMenuItem): MenuItem {
  const typed = Object.assign(stubService<MenuItem>("MenuItem", {}), {
    setSection(section: string): MenuItem {
      item.setSection(section);
      return typed;
    },
    setTitle(title: string): MenuItem {
      item.setTitle(title);
      return typed;
    },
    setIcon(icon: string): MenuItem {
      item.setIcon(icon);
      return typed;
    },
    setDisabled(disabled: boolean): MenuItem {
      item.setDisabled(disabled);
      return typed;
    },
    onClick(
      callback: (event: MouseEvent | KeyboardEvent) => unknown,
    ): MenuItem {
      item.onClick(callback);
      return typed;
    },
  });
  return typed;
}

beforeEach(() => {
  resolved = [];
  Menu.instances.length = 0;
  Notice.instances.length = 0;
});

function fileMenuHandler(
  deps: Partial<AttachmentOpenDeps> = {},
  frontmatter: Record<string, unknown> = { "zotero-key": "ABCD2345" },
) {
  const app = stubService<App>("App", {
    workspace: stubService<Workspace>("Workspace", {
      trigger: () => {},
    }),
  });
  return handlerFor(
    [
      attachmentOpenFileMenu({
        app,
        attachments: {
          literatureNoteAttachments: (indexedKey) =>
            Promise.resolve({
              attachments: indexedKey === "ABCD2345" ? resolved : [],
              filesUnavailable: false,
            }),
        },
        opener: stubService<Pick<TargetOpener["Service"], "open">>(
          "TargetOpener",
          {},
        ),
        bridge: { runAndForget: () => {} },
        ...deps,
      }),
    ],
    frontmatter,
  );
}

function markdownFile(): TFile {
  const file = new TFile();
  file.extension = "md";
  return file;
}

describe("Literature Note attachment-open file menu", () => {
  it("opens the resolved Attachments on click", async () => {
    const openable: ObsidianOpenableAttachment[] = [
      {
        indexedKey: "ATCH1",
        label: "Alpha.pdf",
        openPath: "Alpha.pdf",
        absolutePath: "/vault/Alpha.pdf",
      },
    ];
    resolved = openable;
    const open = vi.fn<TargetOpener["Service"]["open"]>(() =>
      Effect.succeed({ kind: "reader" }),
    );

    const menu = new Menu();
    fileMenuHandler({ opener: { open } })(
      obsidianMenu(menu),
      markdownFile(),
      "more-options",
    );
    menu.items[0]!.click();

    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledExactlyOnceWith(
        { kind: "attachment", attachmentKey: "ATCH1" },
        false,
      ),
    );
    expect(Menu.instances).toEqual([menu]);
  });
});
