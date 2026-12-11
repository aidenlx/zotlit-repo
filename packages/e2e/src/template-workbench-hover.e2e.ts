import { describe, expect, it } from "vitest";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { CodeMirrorElement } from "./page-notes-types.ts";
import { withWorkbenchSurfaces } from "./workbench-surfaces.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("keeps one delayed Template Hover through token visits and closes it from the editor", async () => {
    const path = "templates/Hover profile.md";
    const etaPath = "templates/Eta Hover profile.md";
    const source = `---
id: hover-profile
name: Hover profile
version: 1.0.0
contract: 2
language: liquid
filename: hover
---
{{ zt.title }} outside
--- zotlit:annotation ---
Annotation.
`;
    const etaSource = `---
id: eta-hover-profile
name: Eta Hover profile
version: 1.0.0
contract: 2
language: eta
filename: eta-hover
---
<%= zt.title %>
--- zotlit:annotation ---
Annotation.
`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { paths }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          for (const path of paths) {
            const file = app.vault.getFileByPath(path);
            if (file) await app.vault.delete(file);
          }
        },
        { paths: [path, etaPath] },
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app }, { path, source, etaPath, etaSource }) => {
        const file = await app.vault.create(path, source);
        await app.vault.create(etaPath, etaSource);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: file.path },
          active: true,
        });
      },
      { path, source, etaPath, etaSource },
    );
    await withWorkbenchSurfaces(
      run.vaultId,
      obRunUntil(
        run.vaultId,
        ({ page }, { path, propertyHook }) =>
          !!page
            .workbench({ path })
            ?.contentEl.querySelector(`.${propertyHook}`),
        { path, propertyHook: themeHook.templateProperty },
        { what: "the Hover Profile's Title field" },
      ),
    );

    const liquid = await obRun(
      run.vaultId,
      async ({ page }, { path, hooks }) => {
        const view = page.workbench({ path })!;
        const variable = view.contentEl.querySelector<HTMLElement>(
          `.${hooks.templateVariable}`,
        )!;
        const operator = view.contentEl.querySelector<HTMLElement>(
          `.${hooks.templateOperator}`,
        )!;
        const property = view.contentEl.querySelector<HTMLElement>(
          `.${hooks.templateProperty}`,
        )!;
        const delimiter = view.contentEl.querySelector<HTMLElement>(
          `.${hooks.templateDelimiter}`,
        )!;
        const content = property.closest(".cm-content") as CodeMirrorElement;
        const line = property.closest<HTMLElement>(".cm-line")!;
        const editor = content.cmTile!.root.view;
        const win = property.win;
        let pointer: HTMLElement | null = null;
        const title = () =>
          view.hoverPopover?.hoverEl.isConnected
            ? (view.hoverPopover.hoverEl.querySelector("strong")?.textContent ??
              null)
            : null;
        const move = (target: HTMLElement, position?: number) => {
          const box =
            position === undefined
              ? target.getBoundingClientRect()
              : editor.coordsAtPos(position, 1)!;
          const at = {
            clientX: Math.round((box.left + box.right) / 2),
            clientY: Math.round((box.top + box.bottom) / 2),
          };
          if (pointer !== target) {
            pointer?.dispatchEvent(
              new MouseEvent("mouseout", {
                bubbles: true,
                relatedTarget: target,
                ...at,
              }),
            );
            target.dispatchEvent(
              new MouseEvent("mouseover", {
                bubbles: true,
                relatedTarget: pointer,
                ...at,
              }),
            );
            pointer = target;
          }
          target.dispatchEvent(
            new MouseEvent("mousemove", { bubbles: true, ...at }),
          );
        };
        const away = () => move(line, editor.state.doc.length);
        const opened = (expected: string) =>
          page.until(`the ${expected} Template Hover`, () =>
            title() === expected ? view.hoverPopover : null,
          );
        const closed = () =>
          page.until(
            "the Template Hover to close",
            () => view.hoverPopover === null,
          );

        move(variable);
        await page.observeFor(
          100,
          "the pointer rests on zt for less than the 300 ms open delay",
        );
        move(delimiter);
        await page.observeFor(
          350,
          "past the open delay, the delimiter keeps the hover that zt started closed",
        );
        const cancelledBeforeOpen = view.hoverPopover === null;

        move(property);
        await page.observeFor(
          100,
          "zt.title waits its own open delay after the cancelled visit",
        );
        const freshDelay = view.hoverPopover === null;
        const first = await opened("zt.title");
        for (let swap = 0; swap < 2; swap++) {
          move(variable);
          await opened("zt");
          move(property);
          await opened("zt.title");
        }
        const oneCardThroughSwaps = view.hoverPopover === first;

        move(variable);
        await opened("zt");
        const beforeDot = view.hoverPopover;
        move(operator);
        await page.observeFor(
          50,
          "the zt hover holds while the pointer crosses the dot",
        );
        const heldAcrossDot =
          view.hoverPopover === beforeDot && title() === "zt";

        move(property);
        await opened("zt.title");
        const beforeWhitespace = view.hoverPopover;
        away();
        await page.observeFor(
          100,
          "the pointer crosses whitespace faster than the hover closes",
        );
        move(property);
        await page.observeFor(
          350,
          "past the 300 ms swap delay, the hover keeps zt.title after the return",
        );
        const returnedAcrossWhitespace =
          view.hoverPopover === beforeWhitespace && title() === "zt.title";

        away();
        await closed();
        const whitespaceClosed = view.hoverPopover === null;
        move(property);
        await opened("zt.title");

        move(delimiter);
        await closed();
        move(delimiter);
        await page.observeFor(
          350,
          "past the open delay, the delimiter opens no hover",
        );
        const delimiterOpensNothing = view.hoverPopover === null;

        move(property);
        await opened("zt.title");
        content.dispatchEvent(
          new MouseEvent("mouseleave", { relatedTarget: win.document.body }),
        );
        await closed();
        move(property);
        await page.observeFor(
          100,
          "after the pointer leaves the editor, zt.title waits a full open delay",
        );
        const freshAfterLeave = view.hoverPopover === null;
        await opened("zt.title");

        const closeEvents: Record<string, boolean> = {};
        for (const event of ["mousedown", "keydown", "scroll"] as const) {
          content.dispatchEvent(new Event(event, { bubbles: true }));
          await closed();
          closeEvents[event] = true;
          move(property);
          await opened("zt.title");
        }

        content.dispatchEvent(new Event("keydown", { bubbles: true }));
        await closed();
        move(variable);
        await opened("zt");
        move(property);
        await page.observeFor(
          100,
          "the pointer rests on zt.title for less than the 300 ms swap delay",
        );
        away();
        await page.observeFor(
          50,
          "the pointer crosses whitespace on its way back to zt.title",
        );
        move(property);
        await page.observeFor(
          100,
          "the swap delay starts again on the return, so the zt card stays",
        );
        const oldCardDuringRestartedSwap = title() === "zt";
        await opened("zt.title");

        content.dispatchEvent(new Event("keydown", { bubbles: true }));
        await closed();
        move(variable);
        await opened("zt");
        move(property);
        await page.observeFor(
          100,
          "the pointer rests on zt.title for less than the 300 ms swap delay",
        );
        move(delimiter);
        const oldCardBeforeDelimiterClose = title() === "zt";
        await closed();

        move(property);
        await opened("zt.title");
        editor.dispatch({ changes: { from: 0, insert: "Edited " } });
        await closed();
        const editClosed = view.hoverPopover === null;

        return {
          cancelledBeforeOpen,
          closeEvents,
          delimiterOpensNothing,
          editClosed,
          freshAfterLeave,
          freshDelay,
          heldAcrossDot,
          oldCardBeforeDelimiterClose,
          oldCardDuringRestartedSwap,
          oneCardThroughSwaps,
          returnedAcrossWhitespace,
          whitespaceClosed,
        };
      },
      { path, hooks: themeHook },
    );

    await obRun(
      run.vaultId,
      async ({ app }, { etaPath }) => {
        const leaf = app.workspace.getLeavesOfType(
          "zotlit-template-workbench",
        )[0]!;
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: etaPath },
          active: true,
        });
      },
      { etaPath },
    );
    await withWorkbenchSurfaces(
      run.vaultId,
      obRunUntil(
        run.vaultId,
        ({ page }, { etaPath }) =>
          !!page
            .workbench({ path: etaPath })
            ?.contentEl.querySelector(".cm-content"),
        { etaPath },
        { what: "the Eta Hover Profile editor" },
      ),
    );
    const etaTitle = await obRun(
      run.vaultId,
      async ({ page }, { etaPath }) => {
        const view = page.workbench({ path: etaPath })!;
        const content = view.contentEl.querySelector(
          ".cm-content",
        ) as CodeMirrorElement;
        const editor = content.cmTile!.root.view;
        const line = content.querySelector<HTMLElement>(".cm-line")!;
        const box = editor.coordsAtPos(7, 1)!;
        const next = editor.coordsAtPos(8, -1)!;
        line.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: Math.round((box.left + next.right) / 2),
            clientY: Math.round((box.top + box.bottom) / 2),
          }),
        );
        return await page.until("the Eta Template Hover facts", () =>
          view.hoverPopover?.hoverEl.isConnected
            ? view.hoverPopover.hoverEl.querySelector("strong")?.textContent
            : null,
        );
      },
      { etaPath },
    );

    expect(liquid).toEqual({
      cancelledBeforeOpen: true,
      closeEvents: { keydown: true, mousedown: true, scroll: true },
      delimiterOpensNothing: true,
      editClosed: true,
      freshAfterLeave: true,
      freshDelay: true,
      heldAcrossDot: true,
      oldCardBeforeDelimiterClose: true,
      oldCardDuringRestartedSwap: true,
      oneCardThroughSwaps: true,
      returnedAcrossWhitespace: true,
      whitespaceClosed: true,
    });
    expect(etaTitle).toBe("zt.title");
  });
});
