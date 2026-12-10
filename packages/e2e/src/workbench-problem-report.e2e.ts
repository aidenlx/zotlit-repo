import { expect, it, describe } from "vitest";

import {
  captureRenderReport,
  formatRenderReport,
} from "@zotlit/notes/core/template/render-report.ts";

import { reachable, annotationItem } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Workbench problem reports", () => {
  registerEndToEndRunHooks();
  it("keeps the original problem report available to copy after a successful render", async () => {
    const path = "templates/Problem report fixture.md";
    const source = `---
id: rp5Cx2Ok7Qv4
name: Report fixture
version: 1.0.0
contract: 2
filename: paper
---
Repaired note
--- zotlit:annotation ---
Repaired annotation.`;
    // The report crosses to Obsidian as JSON; it holds no engine evidence.
    const { evidence: _evidence, ...report } = captureRenderReport({
      diagnostic: {
        code: "missing-partial",
        part: "render",
        params: { name: "venue-line" },
      },
      identity: { sourceRevision: "original", snapshotRevision: "" },
      trigger: "explicit",
      sequence: 0,
      capturedAt: "2026-09-13T00:00:00Z",
      context: { document: path },
    });
    const expected = formatRenderReport(report);
    const ok = await obRun(
      run.vaultId,
      async (
        { app, page, require },
        { path, source, report, item, missing, copy, expected },
      ) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(await app.vault.create(path, source), (f) =>
          app.vault.delete(f),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          active: true,
          state: { file: file.path },
        });
        await app.workspace.revealLeaf(leaf);
        const view =
          leaf.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        view.setItem(item);
        await page.until(
          "the preview item to be available",
          () => view.registry.get(view.model.read).status === "ready",
        );
        view.explainArrival({
          diagnostic: {
            code: "missing-partial",
            part: "render",
            params: { name: "venue-line" },
            report,
          },
        });
        await page.until("the incoming problem", () =>
          view.contentEl.textContent.includes(missing),
        );
        view.registry.set(view.workbench.scheduler.run, undefined);
        const button = await page.until(
          "Copy last report after a successful render",
          () =>
            [...view.contentEl.querySelectorAll("button")].find(
              (b) => b.textContent === copy,
            ),
        );
        const { clipboard } = require("electron");
        clipboard.writeText("");
        page.press(button, copy);
        return await page.until(
          "the original report on the clipboard",
          () => clipboard.readText() === expected,
        );
      },
      {
        path,
        source,
        report,
        item: { id: annotationItem.key, title: annotationItem.title },
        missing: run.m.workbench_problems_object_partial({
          name: "venue-line",
        }),
        copy: run.m.workbench_problems_copy_last(),
        expected,
      },
      { timeoutMs: 30000 },
    );
    expect(ok).toBe(true);
  });
  it("copies a report that masks the Item data an engine message quotes", async () => {
    const path = "templates/Report with data-driven partial.md";
    const source = `---
id: tm4Rq8Lx2Wn6
name: Data-driven partial
version: 1.0.0
contract: 2
filename: paper
---
{% render zt.title %}
--- zotlit:annotation ---
Annotation.`;
    const copied = await obRun(
      run.vaultId,
      async ({ app, page, require }, { path, source, item, copy }) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(await app.vault.create(path, source), (f) =>
          app.vault.delete(f),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          active: true,
          state: { file: file.path },
        });
        await app.workspace.revealLeaf(leaf);
        const view =
          leaf.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        view.setItem(item);
        await page.until(
          "the preview item to be available",
          () => view.registry.get(view.model.read).status === "ready",
        );
        view.registry.set(view.workbench.scheduler.run, undefined);
        const button = await page.until("Copy error report", () =>
          [...view.contentEl.querySelectorAll("button")].find(
            (b) => b.textContent === copy,
          ),
        );
        const { clipboard } = require("electron");
        clipboard.writeText("");
        page.press(button, copy);
        return await page.until("the report on the clipboard", () => {
          const text = clipboard.readText();
          return text === "" ? undefined : text;
        });
      },
      {
        path,
        source,
        item: { id: annotationItem.key, title: annotationItem.title },
        copy: run.m.workbench_problems_copy(),
      },
      { timeoutMs: 30000 },
    );
    expect(copied).toContain(
      'Template "[a template name from your data]" not found',
    );
    expect(copied).not.toContain(annotationItem.title);
    expect(copied).toContain(
      "Template document: Report with data-driven partial.md",
    );
  });
  it("keeps an engine message that quotes Item data on this computer", async () => {
    const path = "templates/Report with data in a property.md";
    const source = `---
id: vb3Nq7Kd2Rm5
name: Data in a property
version: 1.0.0
contract: 2
filename: paper
frontmatter:
  - key: probe
    value: { $eval: 'zt.title(1)' }
---
Note
--- zotlit:annotation ---
Annotation.`;
    const shown = await obRun(
      run.vaultId,
      async ({ app, page, require }, { path, source, item, copy }) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(await app.vault.create(path, source), (f) =>
          app.vault.delete(f),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          active: true,
          state: { file: file.path },
        });
        await app.workspace.revealLeaf(leaf);
        const view =
          leaf.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        view.setItem(item);
        await page.until(
          "the preview item to be available",
          () => view.registry.get(view.model.read).status === "ready",
        );
        view.registry.set(view.workbench.scheduler.run, undefined);
        const button = await page.until("Copy error report", () =>
          [...view.contentEl.querySelectorAll("button")].find(
            (b) => b.textContent === copy,
          ),
        );
        const { clipboard } = require("electron");
        clipboard.writeText("");
        page.press(button, copy);
        const copied = await page.until("the report on the clipboard", () => {
          const text = clipboard.readText();
          return text === "" ? undefined : text;
        });
        const localPart = view.contentEl.querySelector(
          '[data-part="problems-local-evidence"]',
        );
        const reportPart = view.contentEl.querySelector(
          '[data-part="problems-report"]',
        );
        const reportFirst =
          localPart !== null &&
          reportPart !== null &&
          (reportPart.compareDocumentPosition(localPart) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0;
        return { copied, local: localPart?.textContent ?? "", reportFirst };
      },
      {
        path,
        source,
        item: { id: annotationItem.key, title: annotationItem.title },
        copy: run.m.workbench_problems_copy(),
      },
      { timeoutMs: 30000 },
    );
    expect(shown.copied).toContain("Engine message: left out of this copy");
    expect(shown.copied).not.toContain(annotationItem.title);
    expect(shown.local).toContain(annotationItem.title);
    expect(shown.reportFirst).toBe(true);
  });
  it("keeps the message of a JSON-e syntax error in the plugin build", async () => {
    const path = "templates/Report with a JSON-e syntax error.md";
    const source = `---
id: jq6Wn3Rt8Hc4
name: JSON-e syntax error
version: 1.0.0
contract: 2
filename: paper
frontmatter:
  - key: probe
    value: { $eval: 'zt.title )' }
---
Note
--- zotlit:annotation ---
Annotation.`;
    const shown = await obRun(
      run.vaultId,
      async ({ app, page, require }, { path, source, item, copy }) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(await app.vault.create(path, source), (f) =>
          app.vault.delete(f),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          active: true,
          state: { file: file.path },
        });
        await app.workspace.revealLeaf(leaf);
        const view =
          leaf.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        view.setItem(item);
        await page.until(
          "the preview item to be available",
          () => view.registry.get(view.model.read).status === "ready",
        );
        view.registry.set(view.workbench.scheduler.run, undefined);
        const button = await page.until("Copy error report", () =>
          [...view.contentEl.querySelectorAll("button")].find(
            (b) => b.textContent === copy,
          ),
        );
        const { clipboard } = require("electron");
        clipboard.writeText("");
        page.press(button, copy);
        const copied = await page.until("the report on the clipboard", () => {
          const text = clipboard.readText();
          return text === "" ? undefined : text;
        });
        const localPart = view.contentEl.querySelector(
          '[data-part="problems-local-evidence"]',
        );
        const reportPart = view.contentEl.querySelector(
          '[data-part="problems-report"]',
        );
        const reportFirst =
          localPart !== null &&
          reportPart !== null &&
          (reportPart.compareDocumentPosition(localPart) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0;
        return { copied, local: localPart?.textContent ?? "", reportFirst };
      },
      {
        path,
        source,
        item: { id: annotationItem.key, title: annotationItem.title },
        copy: run.m.workbench_problems_copy(),
      },
      { timeoutMs: 30000 },
    );
    // The plugin bundles json-e itself: its error classes must be the ones the report checks.
    expect(shown.copied).toContain("Engine message:\nFound: ) token");
    expect(shown.copied).toContain("Cause:\nJSON-e SyntaxError");
  });
  it("resolves the incoming Annotation error and opens the remaining Property error", async () => {
    const path = "templates/Report with broken property.md";
    const source = `---
id: sc8Gj2Kq7Lv1
name: Broken property
version: 1.0.0
contract: 2
filename: paper
frontmatter:
  - key: title
    value: { $eval: 'zt.nowhere.deep' }
---
Repaired note
--- zotlit:annotation ---
Repaired annotation.`;
    const opened = await obRun(
      run.vaultId,
      async (
        { app, page },
        { path, source, item, next, property, resolved },
      ) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(await app.vault.create(path, source), (f) =>
          app.vault.delete(f),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: file.path },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        const view =
          leaf.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        view.setItem(item);
        await page.until(
          "the Item is ready",
          () => view.registry.get(view.model.read).status === "ready",
        );
        view.explainArrival({
          diagnostic: {
            code: "render-error",
            part: "annotation",
            message: "Old format failure",
          },
        });
        await page.until("the incoming Annotation problem is open", () =>
          view.contentEl.textContent.includes("Old format failure"),
        );
        view.registry.set(view.workbench.scheduler.run, undefined);
        await page.until("the incoming problem resolves", () =>
          view.contentEl.textContent.includes(resolved),
        );
        const button = await page.until("Next problem", () =>
          [...view.contentEl.querySelectorAll("button")].find(
            (b) => b.textContent === next,
          ),
        );
        page.press(button, next);
        return await page.until(
          "the remaining Property problem is selected",
          () => view.contentEl.textContent.includes(property),
        );
      },
      {
        path,
        source,
        item: { id: annotationItem.key, title: annotationItem.title },
        next: run.m.workbench_problems_next(),
        property: run.m.workbench_problems_object_property({ key: "title" }),
        resolved: run.m.workbench_problems_resolved(),
      },
      { timeoutMs: 30000 },
    );
    expect(opened).toBe(true);
  });
});
