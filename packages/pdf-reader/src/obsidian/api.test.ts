import type { ShownPlace } from "#test/reader.ts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { ApiReport } from "./api.browser-test.ts";
import type { RestoreTrialReport } from "./restore.browser-test.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "api.browser-test.ts");

it.skipIf(!testElectron)(
  "gives the registration's ReaderApi: live extensions on mounted embeds, documents with a reason on failure, a source with no vault file in a view of its own with the extensions that attach to a source, and close listeners before the layer goes, past one that throws",
  async () => {
    const provenance = JSON.parse(
      await readFile(
        resolve(
          await getWorkspaceRoot(import.meta.dirname),
          "packages/pdfjs/provenance.json",
        ),
        "utf8",
      ),
    ) as { readonly commit: string };
    const report = (await runInElectron({
      entry,
      name: "pdfReaderApiTrial",
      marker: "PDF_READER_API_RESULT",
      plugins: [binaryAssets, obsidianSetup(entry)],
      alias: { ...readerAlias, ...obsidianStandIn },
      timeoutMs: 90_000,
    })) as ApiReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.identity).toEqual({
      api: { major: 1, minor: 11 },
      readerVersion: "9.9.9-trial",
      pdfjsBuild: provenance.commit,
      viewType: "trial-pdf",
      readerOfNull: true,
    });
    expect(report.attached).toEqual([
      { id: "option", subpath: "#page=2", restored: false, kind: "embed" },
      { id: "early", subpath: "#page=2", restored: false, kind: "embed" },
      { id: "late", subpath: null, restored: true, kind: "embed" },
      { id: "option", subpath: null, restored: false, kind: "embed" },
      { id: "early", subpath: null, restored: false, kind: "embed" },
      { id: "late", subpath: null, restored: false, kind: "embed" },
    ]);
    expect(report.lateNodes).toEqual({ before: 2, after: 0 });
    expect(report.lateDisposed).toBe(2);
    expect(report.twinNodes).toEqual({
      before: 4,
      afterFirst: 2,
      afterBoth: 0,
    });
    expect(report.loaded).toEqual({ pages: 8 });
    expect(report.unlocked.pages).toBeGreaterThan(0);
    expect(report.rejected).toEqual({ reason: "invalid" });
    expect(report.openedSource).toMatchObject({
      status: "ready",
      pages: 8,
      title: "navigation.pdf",
      returned: true,
    });
    expect(report.openedSource.reads).toBeGreaterThan(0);
    expect(report.pending).toEqual({
      opened: true,
      waiting: {
        phase: "resolving",
        lines: [
          "Loading this PDF from Trial Cloud…",
          "2.50\u00A0MB of 13.00\u00A0MB",
        ],
        buttons: ["Stop"],
      },
      reported: {
        phase: "shown",
        lines: ["Loading this PDF from Trial Cloud…", "1\u00A0KB received"],
        buttons: ["Stop"],
      },
      ready: {
        phase: "shown",
        lines: [
          "Loading this PDF from Trial Cloud…",
          expect.stringMatching(/^\d+\u00A0KB received$/),
        ],
        buttons: ["Stop"],
      },
      title: "navigation.pdf",
      pages: 8,
    });
    expect(report.sourceExtensions.events).toEqual([
      "attach:source-option:cloud/navigation.pdf:navigation.pdf:owner=cloud:view:trial-pdf-source:restored=false",
      "attach:source-option:slow/navigation.pdf:navigation.pdf:owner=slow:view:trial-pdf-source:restored=false",
      "dispose:source-option:slow/navigation.pdf:unloading=false",
      "attach:source-early:cloud/navigation.pdf:navigation.pdf:owner=cloud:view:trial-pdf-source:restored=true",
      "attach:source-gone:cloud/navigation.pdf:navigation.pdf:owner=cloud:view:trial-pdf-source:restored=true",
      "attach:source-option:shelf.pdf:shelf.pdf:owner=null:view:trial-pdf-source:restored=false",
      "attach:source-early:shelf.pdf:shelf.pdf:owner=null:view:trial-pdf-source:restored=false",
      "attach:source-gone:shelf.pdf:shelf.pdf:owner=null:view:trial-pdf-source:restored=false",
      "attach:source-late:cloud/navigation.pdf:navigation.pdf:owner=cloud:view:trial-pdf-source:restored=true",
      "attach:source-late:shelf.pdf:shelf.pdf:owner=null:view:trial-pdf-source:restored=true",
      "dispose:source-gone:cloud/navigation.pdf:unloading=false",
      "dispose:source-gone:shelf.pdf:unloading=false",
      "dispose:source-late:shelf.pdf:unloading=false",
      "dispose:source-early:shelf.pdf:unloading=false",
      "dispose:source-option:shelf.pdf:unloading=false",
      "dispose:source-late:cloud/navigation.pdf:unloading=true",
      "dispose:source-early:cloud/navigation.pdf:unloading=true",
      "dispose:source-option:cloud/navigation.pdf:unloading=true",
    ]);
    expect(report.sourceExtensions.marks).toEqual({
      open: 2,
      afterClose: 1,
      afterUnload: 0,
    });
    expect(report.sourceAfterUnload).toEqual({ connected: false });
    expect(report.unload).toEqual([
      "close:throws",
      "close",
      "dispose:early:true",
      "dispose:early:true",
      "dispose:option:true",
      "dispose:option:true",
    ]);
    expect(report.reports).toEqual(["close"]);
  },
  120_000,
);

let restoreRun: Promise<RestoreTrialReport> | null = null;

const restoreEntry = resolve(import.meta.dirname, "restore.browser-test.ts");

function restoreTrial(): Promise<RestoreTrialReport> {
  restoreRun ??= runInElectron({
    entry: restoreEntry,
    name: "pdfReaderRestoreTrial",
    marker: "PDF_READER_RESTORE_RESULT",
    plugins: [binaryAssets, obsidianSetup(restoreEntry)],
    alias: { ...readerAlias, ...obsidianStandIn },
    timeoutMs: 90_000,
  }) as Promise<RestoreTrialReport>;
  return restoreRun;
}

it.skipIf(!testElectron)(
  "brings a source tab back after a restart through the resolver of its owner, at the page the reader kept for the document",
  async () => {
    const report = await restoreTrial();
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.saved).toEqual({
      source: {
        owner: "cloud",
        ownerName: "Cloud",
        key: "cloud/navigation.pdf",
        name: "navigation.pdf",
      },
    });
    expect(report.before).toEqual({ pageIndex: 4 });
    expect(report.after).toEqual({
      status: "ready",
      pageIndex: 4,
      title: "navigation.pdf",
      resolved: ["cloud/navigation.pdf"],
      restored: [false, true],
    });
  },
  120_000,
);

it.skipIf(!testElectron)(
  "brings each of two tabs of one PDF back from Back and Forward at the zoom and the place inside the page where that tab was left, with a history entry that holds its page and its place; an entry with a page and no place opens its page over the position the reader kept",
  async () => {
    const { history } = await restoreTrial();
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(history, null, 2)}\n`);
    });
    const near = (place: ShownPlace, to: ShownPlace) =>
      expect(Math.abs(place.top - to.top)).toBeLessThan(2);
    const { left, returned, other } = history;
    expect(left).toMatchObject({ pageIndex: 2, zoom: 1.6 });
    expect(left.pageTop - left.top).toBeGreaterThan(20);
    expect(other.left).toMatchObject({ pageIndex: 14, zoom: "page-width" });
    expect(returned).toMatchObject({ pageIndex: 2, zoom: 1.6 });
    near(returned, left);
    expect(other.returned).toMatchObject({
      pageIndex: 14,
      zoom: "page-width",
    });
    near(other.returned, other.left);
    expect(history.entry).toMatchObject({
      subpath: "#page=3",
      place: { pageIndex: 2, zoom: 1.6 },
    });
    expect(Object.keys(history.entry)).toEqual(["subpath", "place"]);
    expect(Object.keys(history.entry.place as object)).toEqual([
      "pageIndex",
      "left",
      "top",
      "zoom",
    ]);
    expect(history.pageEntry).toMatchObject({
      pageIndex: 11,
      zoom: "page-width",
    });
    expect(
      Math.abs(history.pageEntry.top - history.pageEntry.pageTop),
    ).toBeLessThan(2);
  },
  120_000,
);

it.skipIf(!testElectron)(
  "keeps a restored source tab on screen with a status whatever its owner's resolver does: throws, answers no source, is added later and throws, or never answers",
  async () => {
    const { resolvers } = await restoreTrial();
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(resolvers, null, 2)}\n`);
    });
    const tab = (phase: string, text: string) => ({
      open: true,
      rejected: null,
      title: "n.pdf",
      status: { phase, text },
      reader: false,
    });
    const refused = tab("refused", "This PDF cannot be opened now.");
    const waiting = tab(
      "waiting",
      "Waiting for Trial. If it is turned off, turn it on.",
    );
    expect(resolvers.throws).toEqual(refused);
    expect(resolvers.answersNull).toEqual(refused);
    expect(resolvers.answersShapeless).toEqual(refused);
    expect(resolvers.lateThrowing).toEqual({
      waiting,
      addError: null,
      after: refused,
    });
    expect(resolvers.neverAnswers).toEqual(
      tab("resolving", "Opening this PDF…"),
    );
    expect(resolvers.unhandled).toEqual([]);
  },
  120_000,
);

it.skipIf(!testElectron)(
  "records at debug why a restored source tab shows a refusal, with the owner of the resolver",
  async () => {
    const { resolvers } = await restoreTrial();
    expect(resolvers.refusals).toEqual([
      { owner: "throws", reason: null, error: "Error" },
      { owner: "null", reason: "no-source", error: null },
      { owner: "shapeless", reason: "no-source", error: null },
      { owner: "late-throw", reason: null, error: "Error" },
    ]);
  },
  120_000,
);

it.skipIf(!testElectron)(
  "restores a source tab before its owner adds a resolver, and shows the PDF when the resolver comes",
  async () => {
    const { resolvers } = await restoreTrial();
    expect(resolvers.restoredFirst).toEqual({
      waiting: {
        open: true,
        rejected: null,
        title: "n.pdf",
        status: {
          phase: "waiting",
          text: "Waiting for Trial. If it is turned off, turn it on.",
        },
        reader: false,
      },
      after: {
        open: true,
        rejected: null,
        title: "navigation.pdf",
        status: null,
        reader: true,
      },
      asked: ["k"],
    });
  },
  120_000,
);

it.skipIf(!testElectron)(
  "asks the last resolver added for an owner, and the one before it once the last is removed",
  async () => {
    const { resolvers } = await restoreTrial();
    expect(resolvers.sameOwner.asked).toEqual(["second", "first"]);
    expect(resolvers.sameOwner.afterBoth.status?.phase).toBe("waiting");
  },
  120_000,
);
