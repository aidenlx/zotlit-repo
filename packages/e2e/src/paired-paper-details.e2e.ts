import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { obRun, obRunUntil } from "./obsidian-cli.ts";
import {
  attachmentPath,
  ATTACHMENT_ITEM,
  authorizationFixture,
  baseUrl,
  debuggerPort,
  m,
  prepareAuthorizationFixture,
  registerPairedRun,
  restorePairedFixture,
  vaultId,
} from "./paired-run-fixture.ts";
import { openPdfWithAnnotationView } from "./reader-gestures.ts";
import * as walk from "./walk/walk.ts";

const PAPER = "RUGIER24";
const COLLECTION = "To sort";
const TITLE = "Draft of the figure rules";
const DOI = "10.1371/journal.pcbi.1003833";

const inZotero = <T>(body: string) =>
  authorizationFixture!.rdp.json<T>(`(async () => {
    const file = ${ATTACHMENT_ITEM};
    ${body}
  })()`);

const placeOfFile = () =>
  inZotero<{ paper: string | null; collections: string[] }>(`
    return {
      paper: file.parentItem ? file.parentItem.getField("title") : null,
      collections: file.getCollections()
        .map((id) => Zotero.Collections.get(id).name),
    };`);

const openPdfHasPaper = (paper: string | null) =>
  obRunUntil(
    vaultId!,
    ({ zotlit }, { attachmentPath }) => {
      const { bridge, pdfAnnotationEditor } = zotlit.services;
      return (
        bridge
          .runSync(pdfAnnotationEditor.bindings)
          .find(({ filePath }) => filePath === attachmentPath)?.session.target
          ?.itemKey ?? null
      );
    },
    { attachmentPath },
    { ready: (key) => key === paper, what: `the open PDF under ${paper}` },
  );

const whenCommandOffered = (id: string) =>
  obRunUntil(
    vaultId!,
    ({ app }, commandId) =>
      app.commands.commands[commandId]?.checkCallback?.(true) === true,
    id,
    { what: `the command ${id} to be offered` },
  );

const zotero9Journey = async (undo: { role: string; name: string }) => {
  const ways = await obRun(vaultId!, () =>
    [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map(
      ({ value, disabled }) => ({ value, disabled }),
    ),
  );
  expect(ways).toEqual([
    { value: "recognize", disabled: false },
    { value: "identifier", disabled: false },
    { value: "existing", disabled: true },
    { value: "title", disabled: true },
  ]);
  await walk.sees(vaultId!, {
    any: true,
    textIncludes: m.paper_details_block_zotero_too_old(),
  });
  await walk.click(vaultId!, {
    role: "radio",
    name: m.paper_details_identifier_option(),
  });
  await walk.fill(
    vaultId!,
    { role: "textbox", name: m.paper_details_identifier_label() },
    DOI,
  );
  await walk.click(vaultId!, {
    role: "button",
    name: m.paper_details_identifier_submit(),
  });
  await walk.sees(vaultId!, undo, 120_000);
  expect(await placeOfFile()).toEqual({
    paper: "Ten Simple Rules for Better Figures",
    collections: [],
  });

  await walk.reload(vaultId!);
  await whenCommandOffered("zotlit:complete-paper-details");
  await walk.command(vaultId!, "zotlit:complete-paper-details");
  await walk.sees(vaultId!, undo);
  await walk.click(vaultId!, undo);
  await walk.sees(vaultId!, {
    any: true,
    textIncludes: m.paper_details_block_zotero_too_old(),
  });
  expect(await placeOfFile()).toEqual({
    paper: null,
    collections: [COLLECTION],
  });
  await walk.click(vaultId!, {
    role: "button",
    name: m.paper_details_cancel(),
  });
};

describe.skipIf(!baseUrl || debuggerPort === null || debuggerPort === 0)(
  "a PDF with no paper in Zotero",
  () => {
    registerPairedRun();

    let cleanup: AsyncDisposableStack;
    beforeAll(async () => {
      cleanup = new AsyncDisposableStack();
      await prepareAuthorizationFixture();
      await openPdfWithAnnotationView(vaultId!, { attachmentPath, cleanup });
      await inZotero(`
        const collection = new Zotero.Collection();
        collection.libraryID = file.libraryID;
        collection.name = ${JSON.stringify(COLLECTION)};
        await collection.saveTx();
        file.parentID = false;
        await file.saveTx();
        file.addToCollection(collection.id);
        await file.saveTx();
        return true;`);
    }, 120_000);
    afterAll(async () => {
      await inZotero(`
        file.parentKey = ${JSON.stringify(PAPER)};
        await file.saveTx();
        return true;`);
      await cleanup.disposeAsync();
      await restorePairedFixture();
    }, 120_000);

    it("gets a new paper by its title, leaves it again after a restart of Obsidian, and moves under a paper of the library", async () => {
      await openPdfHasPaper(null);
      await walk.command(vaultId!, "zotlit:complete-paper-details");
      const undo = { role: "button", name: m.paper_details_undo() };
      const version =
        await authorizationFixture!.rdp.json<string>("Zotero.version");
      if (version.startsWith("9.")) {
        await zotero9Journey(undo);
        return;
      }
      await walk.click(vaultId!, {
        role: "radio",
        name: m.paper_details_title_option(),
      });
      await walk.fill(
        vaultId!,
        { role: "textbox", name: m.paper_details_title_label() },
        TITLE,
      );
      await walk.click(vaultId!, {
        role: "button",
        name: m.paper_details_title_submit(),
      });
      await walk.sees(vaultId!, undo);
      expect(await placeOfFile()).toEqual({ paper: TITLE, collections: [] });

      await walk.reload(vaultId!);
      await whenCommandOffered("zotlit:complete-paper-details");
      await walk.command(vaultId!, "zotlit:complete-paper-details");
      await walk.sees(vaultId!, undo);
      await walk.click(vaultId!, undo);
      const choose = {
        role: "radio",
        name: m.paper_details_existing_option(),
      };
      await walk.sees(vaultId!, choose);
      expect(await placeOfFile()).toEqual({
        paper: null,
        collections: [COLLECTION],
      });
      await openPdfHasPaper(null);

      await walk.click(vaultId!, choose);
      await walk.type(vaultId!, "Ten Simple Rules for Better Figures Rougier");
      await walk.sees(vaultId!, {
        any: true,
        sel: ".suggestion-item",
        textIncludes: "Better Figures",
      });
      await walk.press(vaultId!, "Enter");
      await walk.click(vaultId!, {
        role: "button",
        name: m.paper_details_existing_submit(),
      });
      await walk.sees(vaultId!, undo);
      expect(await inZotero(`return file.parentKey;`)).toBe(PAPER);
      await openPdfHasPaper(PAPER);
    }, 180_000);
  },
);
