import type { ReaderPlatform } from "#/obsidian/layer.ts";
import type {
  ClosingViewStateResult,
  EmbedCreator,
  EmbedRegistry,
  ViewRegistry,
} from "#/obsidian/private.ts";
import type {
  App,
  ItemView,
  View,
  ViewCreator,
  ViewState,
  WorkspaceLeaf,
} from "obsidian";
import { Plugin } from "obsidian";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";

import { TEST_PLATFORM } from "#test/data.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { pdfDataUrl } from "#test/pdf.ts";
import { addStyle } from "#test/reader.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");

export const TRIAL_PLATFORM: ReaderPlatform = {
  ...TEST_PLATFORM,
  isMobile: false,
  isPhone: false,
  isDesktopApp: true,
};

export class TrialPlugin extends Plugin {
  readonly views = new Map<string, ViewCreator>();

  registerView(type: string, creator: ViewCreator): void {
    this.views.set(type, creator);
  }
}

export function trialApp(): App {
  const views: ViewRegistry & {
    typeByExtension: Record<string, string>;
  } = {
    typeByExtension: { pdf: "pdf" },
    registerExtensions(extensions, viewType) {
      for (const extension of extensions)
        this.typeByExtension[extension] = viewType;
    },
    unregisterExtensions(extensions) {
      for (const extension of extensions)
        delete this.typeByExtension[extension];
    },
  };
  const embeds: EmbedRegistry & {
    embedByExtension: Record<string, EmbedCreator>;
  } = {
    embedByExtension: {},
    registerExtension(extension, creator) {
      this.embedByExtension[extension] = creator;
    },
    unregisterExtension(extension) {
      delete this.embedByExtension[extension];
    },
  };
  const device = new MemoryDeviceStorage();
  const app = {
    viewRegistry: views,
    embedRegistry: embeds,
    workspace: {
      requestSaveLayout: () => Promise.resolve(),
      getActiveViewOfType: () => null,
      getLeavesOfType: () => [],
      on: () => ({}),
      offref: () => {},
    },
    vault: {
      adapter: {
        stat: async () => ({
          type: "file",
          size: NAVIGATION.byteLength,
          mtime: 0,
          ctime: 0,
        }),
        getResourcePath: () => pdfDataUrl(NAVIGATION),
      },
      on: () => ({}),
      offref: () => {},
    },
    fileManager: { generateMarkdownLink: () => "" },
    loadLocalStorage: (key: string) => device.loadLocalStorage(key),
    saveLocalStorage: (key: string, value: unknown) =>
      device.saveLocalStorage(key, value),
  };
  return Object.assign({} satisfies Partial<App> as App, app);
}

export async function runOnClose(view: View): Promise<void> {
  const onClose = Reflect.get(view, "onClose") as () => Promise<void>;
  await onClose.call(view);
}

export function trialLeaf(
  app: App,
  plugin: TrialPlugin,
  host: HTMLElement,
): WorkspaceLeaf {
  const leaf = {} satisfies Partial<WorkspaceLeaf> as WorkspaceLeaf;
  const show = (view: View | null) => Object.assign(leaf, { view });
  Object.assign(leaf, {
    app,
    setViewState: async (state: ViewState, eState?: unknown) => {
      const shown: View | undefined = leaf.view;
      const view = (
        shown?.getViewType() === state.type
          ? shown
          : plugin.views.get(state.type)!(leaf)
      ) as ItemView;
      addStyle(view.contentEl, "width: 100%; height: 100%;");
      host.append(view.contentEl);
      const result: ClosingViewStateResult = { history: false };
      await view.setState(state.state ?? {}, result);
      if (result.close) {
        view.contentEl.remove();
        show(null);
        return;
      }
      show(view);
      if (eState) view.setEphemeralState(eState);
    },
  });
  return leaf;
}
