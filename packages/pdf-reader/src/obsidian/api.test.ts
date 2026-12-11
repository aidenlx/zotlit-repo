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
      api: { major: 1, minor: 7 },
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
    expect(report.rejected).toEqual({ reason: "invalid" });
    expect(report.openedSource).toMatchObject({
      status: "ready",
      pages: 8,
      title: "navigation.pdf",
      returned: true,
    });
    expect(report.openedSource.reads).toBeGreaterThan(0);
    expect(report.sourceExtensions.events).toEqual([
      "attach:source-option:cloud/navigation.pdf:navigation.pdf:view:trial-pdf-source:restored=false",
      "attach:source-early:cloud/navigation.pdf:navigation.pdf:view:trial-pdf-source:restored=true",
      "attach:source-gone:cloud/navigation.pdf:navigation.pdf:view:trial-pdf-source:restored=true",
      "attach:source-option:shelf.pdf:shelf.pdf:view:trial-pdf-source:restored=false",
      "attach:source-early:shelf.pdf:shelf.pdf:view:trial-pdf-source:restored=false",
      "attach:source-gone:shelf.pdf:shelf.pdf:view:trial-pdf-source:restored=false",
      "attach:source-late:cloud/navigation.pdf:navigation.pdf:view:trial-pdf-source:restored=true",
      "attach:source-late:shelf.pdf:shelf.pdf:view:trial-pdf-source:restored=true",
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

it.skipIf(!testElectron)(
  "brings a source tab back after a restart through the resolver of its owner, at the page the reader kept for the document",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "restore.browser-test.ts"),
      name: "pdfReaderRestoreTrial",
      marker: "PDF_READER_RESTORE_RESULT",
      plugins: [binaryAssets, obsidianSetup(entry)],
      alias: { ...readerAlias, ...obsidianStandIn },
      timeoutMs: 90_000,
    })) as RestoreTrialReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.saved).toEqual({
      source: {
        owner: "cloud",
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
