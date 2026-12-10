// @vitest-environment happy-dom

import type { PluginSettings } from "#obsidian/settings/service.ts";
import { compile } from "@tailwindcss/node";
import { Effect } from "effect";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { App } from "obsidian";
import { beforeEach, expect, it, onTestFailed } from "vitest";

import { regex } from "@zotlit/config/regex";
import { makeItem } from "@zotlit/db/item-options-fixture";
import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { OBSIDIAN_RUNTIME_VERSION } from "@zotlit/scripts/obsidian-runtime";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type {
  RenderHitLayoutInput,
  RenderHitLayoutReport,
} from "./render-hit.browser-test.ts";
import { renderSuggestion } from "./render-hit.ts";
import { ItemSearchModal } from "./search-modal.ts";
import type { SearchHit } from "./service.ts";

import { platformDefaults as defaults } from "#__fixtures__/platform-settings.ts";

const settings = stubService<Pick<PluginSettings["Service"], "current">>(
  "PluginSettings",
  { current: Effect.succeed(defaults) },
);
const bridge = { runSync: Effect.runSync };

class LayoutModal extends ItemSearchModal {
  override onChooseSuggestion(): void {}
}

const HITS: SearchHit[] = [
  {
    item: makeItem({
      key: "AAAAAAAA",
      title: "Ten Simple Rules for Better Figures in Scientific Publications",
    }),
    matches: [],
    fieldMatches: [],
    library: {
      selector: { type: "group", groupID: 100 },
      libraryID: 100,
      name: "Lab group",
    },
    cited: true,
  },
  {
    item: makeItem({ key: "BBBBBBBB", title: "Reading the Archive" }),
    matches: [],
    fieldMatches: [],
    library: null,
    cited: false,
  },
];

function rows(render: (hit: SearchHit, el: HTMLElement) => void): string[] {
  return HITS.map((hit) => {
    const el = document.createElement("div");
    el.className = "suggestion-item";
    render(hit, el);
    return el.outerHTML;
  });
}

function instructions(): string {
  const el = document.createElement("div");
  el.className = "prompt-instructions";
  for (const [command, purpose] of [
    ["↑↓", m.instruction_navigate()],
    ["↵", m.instruction_insert_citation()],
    ["/ ↵", m.instruction_insert_alternate_citation()],
    ["⇧↵", m.instruction_insert_alternate_citation()],
    ["esc", m.instruction_dismiss()],
  ]) {
    const item = el.createDiv({ cls: "prompt-instruction" });
    item.createSpan({ cls: "prompt-instruction-command", text: command });
    item.createSpan({ text: purpose });
  }
  return el.outerHTML;
}

async function tailwind(html: string): Promise<string> {
  const theme = fileURLToPath(
    import.meta.resolve("@zotlit/obsidian-kit/theme.css"),
  );
  const compiler = await compile(`@import "${theme}";`, {
    base: dirname(theme),
    onDependency: () => {},
  });
  const candidates = [...html.matchAll(regex('class="([^"]*)"', "g"))].flatMap(
    ([, value]) => value!.split(/\s+/),
  );
  return compiler.build(candidates);
}

beforeEach(() => {
  HTMLElement.prototype.appendText = function (this: HTMLElement, text) {
    this.append(text);
  };
  return () => {
    Reflect.deleteProperty(HTMLElement.prototype, "appendText");
  };
});

it.skipIf(!testElectron)(
  "sizes the Citation Suggester popup by its rows on a phone, and keeps the desktop popup and the modal flairs",
  async () => {
    const popupRows = rows((hit, el) =>
      renderSuggestion(settings, bridge, hit, el),
    );
    const modal = new LayoutModal({
      app: stubService<App>("App", {}),
      lookup: { openSession: () => undefined as never, open: () => {} },
      settings,
      bridge,
    });
    const modalRows = rows((hit, el) => modal.renderSuggestion(hit, el));
    const input: RenderHitLayoutInput = {
      obsidianCss: pathToFileURL(
        resolve(
          await getWorkspaceRoot(import.meta.dirname),
          `node_modules/.ob-rev-${OBSIDIAN_RUNTIME_VERSION}/app.css`,
        ),
      ).href,
      tailwindCss: await tailwind([...popupRows, ...modalRows].join("")),
      instructions: instructions(),
      popupRows,
      modalRows,
    };
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "render-hit.browser-test.ts"),
      name: "renderHitLayoutTrial",
      marker: "RENDER_HIT_LAYOUT_RESULT",
      define: { __RENDER_HIT_LAYOUT__: JSON.stringify(input) },
      timeoutMs: 60_000,
    })) as RenderHitLayoutReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.phonePopup.width).toBe(370);
    expect(report.desktopPopup.width).toBe(500);
    for (const popup of [report.phonePopup, report.desktopPopup]) {
      expect(popup).toMatchObject({ trailingFlairs: 0, inlineFlairs: 2 });
    }
    expect(report.wideModal).toMatchObject({
      trailingFlairs: 2,
      inlineFlairs: 0,
    });
    expect(report.narrowModal).toMatchObject({
      trailingFlairs: 0,
      inlineFlairs: 2,
    });
  },
  120_000,
);
