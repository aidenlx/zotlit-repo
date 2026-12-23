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
  it("copies a report that leaves out the Item data an engine message quotes", async () => {
    const template = (id: string, name: string, body: string) => `---
id: ${id}
name: ${name}
version: 1.0.0
contract: 2
filename: paper
${body}
--- zotlit:annotation ---
Annotation.`;
    const copyReport = (path: string, source: string) =>
      obRun(
        run.vaultId,
        async ({ app, page, require }, { path, source, item }) => {
          await using cleanup = new AsyncDisposableStack();
          const file = cleanup.adopt(
            await app.vault.create(path, source),
            (f) => app.vault.delete(f),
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
            view.contentEl.querySelector<HTMLButtonElement>(
              '[data-part="problems-copy"]',
            ),
          );
          const { clipboard } = require("electron");
          clipboard.writeText("");
          page.press(button, "Copy error report");
          return await page.until("the report on the clipboard", () => {
            const text = clipboard.readText();
            return text === "" ? undefined : text;
          });
        },
        {
          path,
          source,
          item: { id: annotationItem.key, title: annotationItem.title },
        },
        { timeoutMs: 30000 },
      );
    const partial = await copyReport(
      "templates/Report with data-driven partial.md",
      template(
        "tm4Rq8Lx2Wn6",
        "Data-driven partial",
        "---\n{% render zt.title %}",
      ),
    );
    expect(partial).toContain(
      'Template "[a template name from your data]" not found',
    );
    expect(partial).not.toContain(annotationItem.title);
    expect(partial).toContain(
      "Template document: Report with data-driven partial.md",
    );
    const runtime = await copyReport(
      "templates/Report with data in a property.md",
      template(
        "vb3Nq7Kd2Rm5",
        "Data in a property",
        "frontmatter:\n  - key: probe\n    value: { $eval: 'zt.title(1)' }\n---\nNote",
      ),
    );
    expect(runtime).toContain("Engine message: left out of this copy");
    expect(runtime).not.toContain(annotationItem.title);
    // The plugin bundles json-e itself: its error classes must be the ones the report checks.
    const syntax = await copyReport(
      "templates/Report with a JSON-e syntax error.md",
      template(
        "jq6Wn3Rt8Hc4",
        "JSON-e syntax error",
        "frontmatter:\n  - key: probe\n    value: { $eval: 'zt.title )' }\n---\nNote",
      ),
    );
    expect(syntax).toContain("Engine message:\nFound: ) token");
    expect(syntax).toContain("Cause:\nJSON-e SyntaxError");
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
        { app, page, require },
        { path, source, item, next, resolved },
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
        const nextButton = () =>
          view.contentEl.querySelector<HTMLButtonElement>(
            '[data-part="problems-next"]',
          );
        page.press(await page.until("Next problem", nextButton), next);
        await page.until("the next problem is selected", () => !nextButton());
        const copy = await page.until("Copy error report", () =>
          view.contentEl.querySelector<HTMLButtonElement>(
            '[data-part="problems-copy"]',
          ),
        );
        const { clipboard } = require("electron");
        clipboard.writeText("");
        page.press(copy, "Copy error report");
        return await page.until("the Property report on the clipboard", () => {
          const text = clipboard.readText();
          return text === "" ? undefined : text;
        });
      },
      {
        path,
        source,
        item: { id: annotationItem.key, title: annotationItem.title },
        next: run.m.workbench_problems_next(),
        resolved: run.m.workbench_problems_resolved(),
      },
      { timeoutMs: 30000 },
    );
    expect(opened).toContain("Problem code: property-error");
    expect(opened).not.toContain("Old format failure");
  });
});
