import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { COMPANION_ADDON_ID } from "@zotlit/plugin-kernel/constants.ts";
import { ANNOTATIONS, DEMO_ITEMS, ITEMS } from "@zotlit/scripts/fixture";

import { companionLabel, recordZoteroLinks } from "./companion-journey.ts";
import { obsidianLaunch } from "./container-obsidian.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { cliCommand, obRun, obRunUntil } from "./obsidian-cli.ts";
import {
  authorizationFixture,
  baseUrl,
  debuggerPort,
  openZoteroReader,
  registerPairedRun,
  restorePairedFixture,
  vaultId,
} from "./paired-run-fixture.ts";
import * as walk from "./walk/walk.ts";
import {
  zoteroClick,
  zoteroGone,
  zoteroPress,
  zoteroRightClick,
  zoteroSees,
} from "./walk/zotero.ts";

const itemOf = (key: string) =>
  [...DEMO_ITEMS, ...ITEMS].find((item) => item.key === key)!;
const PAPER = itemOf("RUGIER24");
const NOTED = itemOf("BUSH45AA");
const UNNOTED = itemOf("DMTUFBKT");
const ANNOTATION = ANNOTATIONS.find(({ key }) => key === "PUPR5FG5")!;

const PAGE_TEXT = { any: true, sel: ".textLayer span", text: "Editorial" };
const HIGHLIGHTED_TEXT = {
  any: true,
  sel: ".textLayer span",
  textIncludes: ANNOTATION.text!,
};

const rdp = () => authorizationFixture!.rdp;
const menuEntry = async (message: Parameters<typeof companionLabel>[1]) => ({
  role: "menuitem",
  name: await companionLabel(rdp(), message),
});

const selectInZotero = (itemID: number) =>
  rdp().json(`(async () => {
    Zotero_Tabs.select("zotero-pane");
    await Zotero.getActiveZoteroPane().selectItem(${itemID});
    return true;
  })()`);

const zoteroRow = (title: string) => ({
  role: "treeitem",
  textIncludes: title,
});

const activeNoteKey = (key: string) =>
  obRunUntil(
    vaultId!,
    ({ app }) => {
      const file = app.workspace.getActiveFile();
      const matter = file && app.metadataCache.getFileCache(file)?.frontmatter;
      return (matter?.["zotero-key"] as string | undefined) ?? null;
    },
    undefined,
    {
      ready: (active) => active === key,
      what: `the literature note of ${key} in front`,
    },
  );

describe.skipIf(!baseUrl || debuggerPort === null || debuggerPort === 0)(
  "the Zotero Companion",
  () => {
    registerPairedRun();

    const restoreFixture = () =>
      restorePairedFixture({ prepareAuthorization: false });

    beforeAll(async () => {
      await restoreFixture();
      await obRun(vaultId!, ({ page }) => page.activateMainWindow());
    }, 60_000);
    afterAll(restoreFixture, 60_000);

    it("opens a paper, a PDF page and an annotation of Zotero in Obsidian from their context menus, and leaves Zotero its item menu once it is off", async () => {
      await using stack = new AsyncDisposableStack();
      const { binary, args } = obsidianLaunch();
      const links = stack.use(
        await recordZoteroLinks(rdp(), ["obsidian"], [binary, ...args]),
      );
      const lastLink = async () => (await links.opened()).at(-1);

      const openNote = await menuEntry("zotlit-menu-item-open");
      await selectInZotero(UNNOTED.itemID);
      await zoteroRightClick(vaultId!, zoteroRow(UNNOTED.title));
      await zoteroClick(vaultId!, openNote);
      await activeNoteKey(UNNOTED.key);
      expect(await lastLink()).toContain(`open?item=${UNNOTED.itemID}&`);

      await openZoteroReader(rdp());
      await zoteroSees(vaultId!, PAGE_TEXT, 30_000);
      await zoteroRightClick(vaultId!, PAGE_TEXT);
      await zoteroClick(
        vaultId!,
        await menuEntry("zotlit-menu-reader-page-open"),
      );
      await activeNoteKey(PAPER.key);
      expect(await lastLink()).toContain(`open?item=${PAPER.itemID}&`);

      await zoteroRightClick(vaultId!, HIGHLIGHTED_TEXT);
      await zoteroClick(vaultId!, {
        any: true,
        text: await companionLabel(rdp(), "zotlit-menu-reader-annot-explore"),
      });
      await obRunUntil(
        vaultId!,
        ({ app }) =>
          app.workspace
            .getLeavesOfType("zotlit-template-data-explorer")
            .map((leaf) => leaf.view.getDisplayText()),
        undefined,
        {
          ready: (titles) =>
            titles.some((title) => title.includes(ANNOTATION.text!)),
          what: "the template fields of the annotation",
        },
      );
      expect(await lastLink()).toContain(`annotation=${ANNOTATION.key}`);

      await zoteroRightClick(vaultId!, HIGHLIGHTED_TEXT);
      await zoteroClick(vaultId!, {
        any: true,
        text: await companionLabel(rdp(), "zotlit-menu-reader-annot-copy-key"),
      });
      await expect
        .poll(() =>
          rdp().json<string | false>(
            `Zotero.Utilities.Internal.getClipboard("text/plain")`,
          ),
        )
        .toBe(ANNOTATION.key);

      const setCompanion = (method: "enable" | "disable") =>
        rdp().json(`(async () => {
        const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
        const addon = await AddonManager.getAddonByID(${JSON.stringify(COMPANION_ADDON_ID)});
        await addon.${method}();
        return addon.isActive;
      })()`);
      stack.defer(async () => {
        await setCompanion("enable");
        await companionLabel(rdp(), "zotlit-menu-item-open");
      });
      await selectInZotero(UNNOTED.itemID);
      expect(await setCompanion("disable")).toBe(false);
      await zoteroRightClick(vaultId!, zoteroRow(UNNOTED.title));
      await zoteroSees(vaultId!, { role: "menuitem", name: "Add Note" });
      await zoteroGone(vaultId!, openNote);
      await zoteroPress(vaultId!, "Escape");
    }, 240_000);

    it("marks a paper in the note column of Zotero once Obsidian has a literature note for it", async () => {
      await using stack = new AsyncDisposableStack();
      const toggleColumn = async () => {
        await zoteroRightClick(vaultId!, {
          any: true,
          sel: ".virtualized-table-header .cell.title",
        });
        await zoteroClick(
          vaultId!,
          await menuEntry("zotlit-column-obsidian-note"),
        );
      };
      const refresh = async () => {
        await zoteroClick(vaultId!, { role: "menu", name: "Tools" });
        await zoteroClick(
          vaultId!,
          await menuEntry("zotlit-menu-tools-refresh-note-status"),
        );
      };
      const marked = async ({ itemID, title }: typeof NOTED) => {
        await selectInZotero(itemID);
        return rdp().json<boolean | null>(`(() => {
        const row = [...Zotero.getMainWindow().document
          .querySelectorAll("#zotero-items-tree .row")]
          .find((row) => row.textContent.includes(${JSON.stringify(title)}));
        const cell = row?.querySelector('[class*="obsidian-note"]');
        return cell ? cell.childElementCount > 0 : null;
      })()`);
      };
      await selectInZotero(NOTED.itemID);
      await toggleColumn();
      stack.defer(toggleColumn);
      await refresh();
      await expect.poll(() => marked(NOTED)).toBe(true);
      await expect.poll(() => marked(UNNOTED)).toBe(false);

      await walk.command(vaultId!, "zotlit:open-library-view");
      await walk.fill(
        vaultId!,
        { sel: "[data-library-search] input" },
        UNNOTED.title,
      );
      await walk.click(vaultId!, {
        sel: `[data-query-item-row="${UNNOTED.key}"]`,
      });
      await walk.click(vaultId!, { sel: '[data-library-card-action="note"]' });
      await activeNoteKey(UNNOTED.key);

      await refresh();
      await expect.poll(() => marked(UNNOTED), { timeout: 15_000 }).toBe(true);
    }, 180_000);

    it("carries a change of a paper to an Obsidian that reads only the database file, when the researcher writes the file from Database Status", async () => {
      const REVISED = "The Visual Display, second edition";
      await using stack = new AsyncDisposableStack();
      const saveTitle = (title: string) =>
        rdp().json(`(async () => {
        const item = Zotero.Items.get(${UNNOTED.itemID});
        item.setField("title", ${JSON.stringify(title)});
        await item.saveTx();
        return true;
      })()`);
      const automaticWrites = (on: boolean) =>
        rdp().json(
          `(Zotero.Prefs.set("extensions.zotlit.wal-checkpoint", ${on}, true), true)`,
        );
      const writeNow = async () => {
        await zoteroClick(vaultId!, {
          any: true,
          sel: "[data-action=zotlit-database-status]",
        });
        await zoteroClick(
          vaultId!,
          await menuEntry("zotlit-database-status-write-now"),
        );
      };
      const refreshObsidian = () =>
        obRun(vaultId!, async ({ zotlit }) => {
          const { bridge, zoteroReads } = zotlit.services;
          await bridge.runPromise(zoteroReads.refresh);
          return bridge.runSync(zoteroReads.current).activeReadMode;
        });
      const titleInObsidian = async () => {
        const report = JSON.parse(
          await cliCommand(vaultId!, "zotlit:query", {
            args: { filter: `indexedKey == "${UNNOTED.key}"`, fields: "title" },
          }),
        ) as ItemQueryReport;
        return report.rows?.[0]?.values.title;
      };

      const readMode = await obRun(vaultId!, ({ zotlit }) => {
        const { bridge, settings } = zotlit.services;
        return bridge.runSync(settings.current)["zotero.read-mode"];
      });
      const setReadMode = (mode: typeof readMode) =>
        obRun(
          vaultId!,
          async ({ zotlit }, { mode }) => {
            const { bridge, settings, zoteroReads } = zotlit.services;
            bridge.runSync(settings.update({ "zotero.read-mode": mode }));
            const settingDelivered = zoteroReads.reads.SourceIdentity({});
            await bridge.runPromise(settingDelivered);
          },
          { mode },
        );
      stack.defer(() => setReadMode(readMode));
      await setReadMode("immutable");
      expect(await refreshObsidian()).toBe("immutable");
      expect(await titleInObsidian()).toBe(UNNOTED.title);
      await automaticWrites(false);
      stack.defer(async () => {
        await saveTitle(UNNOTED.title);
        await automaticWrites(true);
        await writeNow();
      });
      await selectInZotero(UNNOTED.itemID);
      await saveTitle(REVISED);
      await refreshObsidian();
      expect(await titleInObsidian()).toBe(UNNOTED.title);

      await writeNow();
      await expect.poll(titleInObsidian, { timeout: 15_000 }).toBe(REVISED);
    }, 180_000);
  },
);
