import { Effect } from "effect";
import type { Menu as ObsidianMenu, MenuItem, WorkspaceLeaf } from "obsidian";
import { TFile } from "obsidian";
import { afterAll, describe, expect, it, vi } from "vitest";

import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { MenuItem as MockMenuItem } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { fileMenuHandler } from "@zotlit/plugin-services/__fixtures__/file-menu.ts";

import type { HistorySurface } from "./actions.ts";
import type { HistoryDirection } from "./history.ts";
import { annotationHistoryFileMenu } from "./menu.ts";

const bridge = openTestBridge();
afterAll(() => bridge[Symbol.asyncDispose]());

interface Surface extends HistorySurface {
  readonly stepped: readonly HistoryDirection[];
}

function surface(historyAttachment: string | null): Surface {
  const stepped: HistoryDirection[] = [];
  return {
    historyAttachment,
    stepped,
    stepHistory: (direction) => stepped.push(direction),
  };
}

const LEAF = stubService<WorkspaceLeaf>("WorkspaceLeaf", { id: "pdf-leaf" });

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

function setup({
  active = surface("RGRPDF24"),
  undo = true,
  redo = true,
}: {
  active?: HistorySurface | null;
  undo?: boolean;
  redo?: boolean;
} = {}) {
  const surfaceFor = vi.fn(() => active);
  const registered = fileMenuHandler([
    annotationHistoryFileMenu({
      annotations: {
        canUndo: () => Effect.succeed(undo),
        canRedo: () => Effect.succeed(redo),
      },
      bridge,
      surfaceFor,
    }),
  ]);
  const pdf = new TFile();
  pdf.extension = "pdf";
  return {
    surfaceFor,
    open: (source = "more-options", leaf: WorkspaceLeaf | null = LEAF) => {
      const menu = new Menu();
      registered(obsidianMenu(menu), pdf, source, leaf ?? undefined);
      return menu;
    },
  };
}

describe("the Annotation History file menu", () => {
  it("steps the view the menu was opened over", () => {
    const active = surface("RGRPDF24");
    const menu = setup({ active }).open();

    menu.items[0]!.click();
    menu.items[1]!.click();

    expect(active.stepped).toEqual(["undo", "redo"]);
  });
});
