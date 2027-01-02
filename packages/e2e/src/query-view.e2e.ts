import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";

import { markupToPlainText } from "@zotlit/db/annotation-markup";
import {
  anyNumber,
  anyString,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";

import { reachable } from "./e2e-run-fixture.ts";
import { annotationItem, workspaceRoot } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { byItem } from "./e2e-run-query-types.ts";
import { wideWindow } from "./e2e-run-suite-helpers.ts";
import type { NoteQueryView, QueryViewTarget } from "./note-query-view.ts";
import { readQueryViewUntil, revealQueryView } from "./note-query-view.ts";
import { obRun } from "./obsidian-cli.ts";
import { obRunUntil } from "./obsidian-cli.ts";
import { cliCommand, waitFor } from "./obsidian-cli.ts";
import { messagePattern } from "./online-library.ts";
import type { QueryViewElement } from "./page-helpers.ts";
import type { CodeMirrorContent } from "./page-query-types.ts";
import type { QueryPrintModal, PrintedQueryPage } from "./page-query-types.ts";
import * as walk from "./walk/walk.ts";

const activeLeaf = ".workspace-leaf.mod-active";
const blockRow = `${activeLeaf} .block-language-zotquery tr[data-query-table-row="item"]`;

const queryBlock = ({ limit, more = "" }: { limit: number; more?: string }) =>
  `\`\`\`zotquery\nviews:\n  - type: table\n    name: Papers\n    from: items\n    limit: ${limit}\n    order:\n      - title\n${more}\`\`\`\n`;

const sortedByTitle =
  "    sort:\n      - property: title\n        direction: ASC\n";

async function openScratchNote(
  path: string,
  text: string,
): Promise<AsyncDisposable> {
  await obRun(
    run.vaultId,
    async ({ app }, { path, text }) => {
      const leaf = app.workspace.getLeaf("tab");
      await leaf.openFile(await app.vault.create(path, text), {
        state: { mode: "source", source: false },
      });
      app.workspace.setActiveLeaf(leaf, { focus: true });
    },
    { path, text },
  );
  return {
    [Symbol.asyncDispose]: () =>
      obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          const file = app.vault.getFileByPath(path)!;
          for (const leaf of app.workspace.getLeavesOfType("markdown"))
            if ((leaf.view as import("obsidian").MarkdownView).file === file)
              leaf.detach();
          await app.vault.delete(file);
        },
        { path },
      ),
  };
}

/** The first call for the second tab opens it, and only that call uses `open`. */
const showTab = (
  path: string,
  tab: "first" | "second",
  open: "to the right" | "in Reading view" = "to the right",
) =>
  obRun(
    run.vaultId,
    async ({ app }, { path, isFirst, isReading }) => {
      const [first, second] = app.workspace
        .getLeavesOfType("markdown")
        .filter(
          ({ view }) =>
            (view as import("obsidian").MarkdownView).file?.path === path,
        );
      let leaf = isFirst ? first! : second;
      if (!leaf) {
        leaf = app.workspace.getLeaf(isReading ? "tab" : "split");
        await leaf.openFile(app.vault.getFileByPath(path)!, {
          state: { mode: isReading ? "preview" : "source", source: false },
        });
      }
      app.workspace.setActiveLeaf(leaf, { focus: true });
    },
    { path, isFirst: tab === "first", isReading: open === "in Reading view" },
  );

const fileBecomes = (path: string, expected: string | { end: string }) =>
  obRunUntil(
    run.vaultId,
    ({ app }, { path }) => app.vault.adapter.read(path),
    { path },
    {
      ready: (text) =>
        typeof expected === "string"
          ? text === expected
          : text.endsWith(expected.end),
      what: `${path} to hold ${JSON.stringify(expected)}`,
    },
  );

/** Types into the note that has the focus, and clicks a column head of the first shown `block`. Obsidian draws the block again after it saves the note. One callback sends both, so that the click comes before that. */
const typeThenSort = (
  block: string,
  edit: { at: number; typed: string; edited: string },
) =>
  obRun(
    run.vaultId,
    async ({ app, page }, { block, at, typed, edited }) => {
      const { editor } = app.workspace.getMostRecentLeaf()!
        .view as import("obsidian").MarkdownView;
      const shown = [
        ...document.querySelectorAll<QueryViewElement>(block),
      ].find((el) => el.isShown())!;
      const title = shown.querySelector<HTMLElement>(
        'th[data-query-column="title"]',
      )!;
      const input = page.trusted(title.win);
      title.scrollIntoView({ block: "center" });
      editor.focus();
      editor.setCursor(editor.offsetToPos(at));
      page.input.sendKey(typed, { char: true, win: title.win });
      await page.until(
        "the edit in the note",
        () => editor.getValue() === edited,
      );
      await input.click(title);
      await page.until(
        "a sort in the note, or the view that tells that it saved nothing",
        () =>
          editor.getValue().includes("sort:") ||
          shown.zotlitQueryView!.state.getState().saveFailed,
      );
    },
    { block, ...edit },
  );

/** Types into the note that has the focus, and presses `header`. The press makes Obsidian save the note. The release comes before Obsidian draws the block again. */
const typeThenPress = (header: string, edit: { at: number; typed: string }) =>
  obRun(
    run.vaultId,
    async ({ app, page }, { header, at, typed }) => {
      const { editor } = app.workspace.getMostRecentLeaf()!
        .view as import("obsidian").MarkdownView;
      const title = document.querySelector<HTMLElement>(header)!;
      const before = editor.getValue();
      editor.focus();
      editor.setCursor(editor.offsetToPos(at));
      page.input.sendKey(typed, { char: true, win: title.win });
      await page.until(
        "the edit in the note",
        () => editor.getValue() !== before,
      );
      const indexed = new Promise<void>((resolve) => {
        const event = app.metadataCache.on("changed", () => {
          app.metadataCache.offref(event);
          resolve();
        });
      });
      await page.trusted(title.win).hold(title, () => indexed);
    },
    { header, ...edit },
  );

const showReadingView = () =>
  obRun(run.vaultId, async ({ app }) => {
    const leaf = app.workspace.getMostRecentLeaf()!;
    await leaf.setViewState({
      type: "markdown",
      state: { ...leaf.view.getState(), mode: "preview" },
    });
  });

const limitBecomes = (block: string, limit: number) =>
  obRunUntil(
    run.vaultId,
    (_, { block }) =>
      [...document.querySelectorAll<QueryViewElement>(block)]
        .find((el) => el.isShown())
        ?.zotlitQueryView?.state.getState().saved?.limit ?? null,
    { block },
    {
      ready: (shown) => shown === limit,
      what: `the block to show limit ${limit}`,
    },
  );

const writeNote = (path: string, text: string) =>
  obRun(
    run.vaultId,
    ({ app }, { path, text }) =>
      app.vault.modify(app.vault.getFileByPath(path)!, text),
    { path, text },
  );

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("marks the argument at the caret in the Signature Hint of the Filter popover and the Formula page, in a pop-out window", async () => {
    const path = "query-files/Signature hint popout.zotquery";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { layout, path }) => {
          pageHelpers.scratch.zotlitE2EHint?.detach();
          delete pageHelpers.scratch.zotlitE2EHint;
          await app.workspace.changeLayout(JSON.parse(layout));
          const file = app.vault.getFileByPath(path)!;
          if (file != null) await app.vault.delete(file);
        },
        { layout, path },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, fileContent }) => {
        const { until } = pageHelpers;
        const file = await app.vault.create(path, fileContent);
        const leaf = app.workspace.getLeaf("tab");
        pageHelpers.scratch.zotlitE2EHint = leaf;
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        app.workspace.moveLeafToPopout(leaf);
        await until(
          "view in the popout",
          () =>
            (leaf.view as import("obsidian").ItemView).contentEl
              .ownerDocument !== document,
          10000,
        );
        await pageHelpers.activateLeafWindow(leaf);
      },
      {
        path,
        fileContent: [
          "views:",
          "  - type: table",
          "    name: Hint",
          "    from: items",
          '    filters: title.slice(0, 1) != ""',
          "    order:",
          "      - title",
          "    limit: 10",
          "",
        ].join("\n"),
      },
    );
    const expected = { active: 1, marks: 1, inSurface: true, closed: true };

    const inFilter = await obRun(
      run.vaultId,
      async (
        { page: pageHelpers },
        { shouldSelect, undefined: insertText, cursorAnchor },
      ) => {
        const { until } = pageHelpers;
        const el = (
          pageHelpers.scratch.zotlitE2EHint!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        try {
          const content = await until(
            "expression field",
            () =>
              popover
                .querySelector<HTMLElement>(
                  '[data-filter-section="view"] [data-condition-row]',
                )
                ?.querySelector<CodeMirrorContent>(".cm-content"),
            5000,
          );
          const root = content.closest<HTMLElement>(".zt-pinned-popover-body")!;
          const doc = content.ownerDocument;
          const view = content.cmTile.root.view;
          if (!shouldSelect) {
            view.dispatch({
              changes: {
                from: 0,
                to: view.state.doc.length,
                insert: insertText,
              },
              userEvent: "input.type",
            });
          }
          view.dispatch({ selection: { anchor: cursorAnchor } });
          content.focus();
          const hint = await until(
            "Signature Hint",
            () => {
              const shown =
                doc.querySelector<HTMLElement>(".zt-signature-hint")!;
              return (
                shown != null &&
                shown.checkVisibility({ visibilityProperty: true }) &&
                shown
              );
            },
            5000,
          );
          const domSelection = doc.getSelection();
          const out = {
            closed: false,
            caret: view.state.selection.main.head,
            domCaret:
              domSelection!.anchorNode &&
              content.contains(domSelection!.anchorNode)
                ? view.posAtDOM(
                    domSelection!.anchorNode,
                    domSelection!.anchorOffset,
                  )
                : null,
            active: ((mark) =>
              mark === null
                ? null
                : ([...mark.parentNode!.childNodes].indexOf(mark) - 1) / 2)(
              hint.querySelector("mark"),
            ),
            marks: hint.querySelectorAll("mark").length,
            inSurface:
              hint.closest<HTMLElement>(".zt-pinned-popover-body")! === root,
          };
          view.dispatch({ selection: { anchor: view.state.doc.length } });
          out.closed = await until(
            "hint closes",
            () => doc.querySelector<HTMLElement>(".zt-signature-hint") == null,
            5000,
          );
          return out;
        } finally {
          await pageHelpers.closeToolbarPopover(el, "filter");
        }
      },
      {
        shouldSelect: true,
        undefined,
        cursorAnchor: "title.slice(0, ".length,
      },
    );
    expect(inFilter).toMatchObject({
      ...expected,
      caret: "title.slice(0, ".length,
      domCaret: "title.slice(0, ".length,
    });

    const inFormula = await obRun(
      run.vaultId,
      async (
        { page: pageHelpers },
        { buttonLabel, shouldClear, insertText, cursorAnchor },
      ) => {
        const { press, until } = pageHelpers;
        const el = (
          pageHelpers.scratch.zotlitE2EHint!.view as import("obsidian").ItemView
        ).contentEl;
        press(
          el.querySelector<HTMLElement>("[data-query-properties]"),
          "Properties",
        );
        const popup = await until("Properties popover", () =>
          el.ownerDocument
            .querySelector<HTMLElement>(
              "[data-query-properties-popup] [data-query-property]",
            )
            ?.closest<HTMLElement>("[data-query-properties-popup]"),
        );
        press(
          [...popup.querySelectorAll<HTMLElement>('[role="option"]')].find(
            (n) => n.textContent === buttonLabel,
          ),
          "Add formula",
        );
        try {
          const content = await until(
            "expression field",
            () =>
              popup
                .querySelector<HTMLElement>(
                  "[data-chooser-page] [data-query-formula-expression]",
                )
                ?.querySelector<CodeMirrorContent>(".cm-content"),
            5000,
          );
          const root = content.closest<HTMLElement>(".zt-pinned-popover-body")!;
          const doc = content.ownerDocument;
          const view = content.cmTile.root.view;
          if (!shouldClear) {
            view.dispatch({
              changes: {
                from: 0,
                to: view.state.doc.length,
                insert: insertText,
              },
              userEvent: "input.type",
            });
          }
          view.dispatch({ selection: { anchor: cursorAnchor } });
          content.focus();
          const hint = await until(
            "Signature Hint",
            () => {
              const shown =
                doc.querySelector<HTMLElement>(".zt-signature-hint")!;
              return (
                shown != null &&
                shown.checkVisibility({ visibilityProperty: true }) &&
                shown
              );
            },
            5000,
          );
          const domSelection = doc.getSelection();
          const out = {
            closed: false,
            caret: view.state.selection.main.head,
            domCaret:
              domSelection!.anchorNode &&
              content.contains(domSelection!.anchorNode)
                ? view.posAtDOM(
                    domSelection!.anchorNode,
                    domSelection!.anchorOffset,
                  )
                : null,
            active: ((mark) =>
              mark === null
                ? null
                : ([...mark.parentNode!.childNodes].indexOf(mark) - 1) / 2)(
              hint.querySelector("mark"),
            ),
            marks: hint.querySelectorAll("mark").length,
            inSurface:
              hint.closest<HTMLElement>(".zt-pinned-popover-body")! === root,
          };
          view.dispatch({ selection: { anchor: view.state.doc.length } });
          out.closed = await until(
            "hint closes",
            () => doc.querySelector<HTMLElement>(".zt-signature-hint") == null,
            5000,
          );
          return out;
        } finally {
          pageHelpers.closePopovers(popup.ownerDocument);
        }
      },
      {
        buttonLabel: run.m.query_view_formula_add(),
        shouldClear: false,
        insertText: "title.slice(1, )",
        cursorAnchor: "title.slice(1, ".length,
      },
    );
    expect(inFormula).toMatchObject({
      ...expected,
      caret: "title.slice(1, ".length,
      domCaret: "title.slice(1, ".length,
    });
  }, 120000);

  it("keeps one Signature Hint, shown in each frame, with the same argument marked as the caret moves inside that argument", async () => {
    const path = "query-files/Steady signature hint.zotquery";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { path }) => {
          pageHelpers.scratch.zotlitE2EHint?.detach();
          delete pageHelpers.scratch.zotlitE2EHint;
          const file = app.vault.getFileByPath(path)!;
          if (file != null) await app.vault.delete(file);
        },
        { path },
      );
    });
    const expression = 'creators.contains("Lena Collator") != false';
    const steady = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, fileContent, offsets }) => {
        const { until } = pageHelpers;
        const file = await app.vault.create(path, fileContent);
        const leaf = app.workspace.getLeaf("tab");
        pageHelpers.scratch.zotlitE2EHint = leaf;
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const fileView =
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
        await fileView.query.settled;
        const el = fileView.contentEl;
        await until(
          "Filter button",
          () => el.querySelector<HTMLElement>('[data-query-toolbar="filter"]')!,
          5000,
        );
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        try {
          const content = await until(
            "expression field",
            () =>
              popover
                .querySelector<HTMLElement>(
                  '[data-filter-section="view"] [data-condition-row]',
                )
                ?.querySelector<CodeMirrorContent>(".cm-content"),
            5000,
          );
          const doc = content.ownerDocument;
          const view = content.cmTile.root.view;
          view.dispatch({ selection: { anchor: offsets[0]! } });
          const frames: boolean[] = [];
          const opened: { hint?: HTMLElement } = {};
          let sampling = true;
          const sample = () => {
            const shown = doc.querySelector<HTMLElement>(".zt-signature-hint");
            const showing =
              shown !== null &&
              shown.checkVisibility({ visibilityProperty: true });
            if (showing) opened.hint ??= shown;
            if (opened.hint) frames.push(showing && shown === opened.hint);
            if (sampling) doc.defaultView!.requestAnimationFrame(sample);
          };
          doc.defaultView!.requestAnimationFrame(sample);
          content.focus();
          const first = await until("Signature Hint", () => opened.hint!, 5000);
          const active = () => {
            const mark = first.querySelector("mark");
            return mark === null
              ? null
              : ([...mark.parentNode!.childNodes].indexOf(mark) - 1) / 2;
          };
          const actives: (number | null)[] = [];
          for (const anchor of offsets.slice(1)) {
            view.dispatch({
              selection: { anchor },
              userEvent: "select.pointer",
            });
            await pageHelpers.measure(view);
            actives.push(active());
          }
          sampling = false;
          return {
            frames: frames.length,
            replaced: frames.filter((same) => !same).length,
            actives: [...new Set(actives)],
            arrow: first.querySelector(".cm-tooltip-arrow") !== null,
          };
        } finally {
          await pageHelpers.closeToolbarPopover(el, "filter");
        }
      },
      {
        path,
        fileContent: [
          "views:",
          "  - type: table",
          "    name: Hint",
          "    from: items",
          `    filters: '${expression}'`,
          "    order:",
          "      - title",
          "    limit: 10",
          "",
        ].join("\n"),
        offsets: ["Lena", "Lena Co", "Le", "Lena Collator", "L"].map(
          (text) => 'creators.contains("'.length + text.length,
        ),
      },
    );
    expect(steady.frames).toBeGreaterThan(0);
    expect(steady).toMatchObject({ replaced: 0, actives: [0], arrow: true });
  }, 120000);

  it("offers Expression Completion in a Formula and a filter condition, and writes the chosen entry, in a pop-out window", async () => {
    const path =
      "query-files/Expression completion in the popout window.zotquery";
    const source = `views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 5\n    filters:\n      and:\n        - title.length > 0\n`;

    const { formula, filter } = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, source, buttonLabel }) => {
        const { press, until } = pageHelpers;
        const listOf = async (
          root: HTMLElement,
          content: import("./page-query-types.ts").CodeMirrorContent,
          text: string,
        ) => {
          const doc = content.ownerDocument;
          const field = content.cmTile.root.view;
          field.focus();
          await until(
            "focus in the field",
            () => doc.activeElement === content && doc.hasFocus(),
          );
          pageHelpers.input.insertText(doc, text);
          const list = await until("list opens", () =>
            root
              .closest<HTMLElement>(".zt-pinned-popover-body")!
              .querySelector<HTMLElement>(".cm-tooltip-autocomplete")!,
          );
          await until(
            "list placed and measured",
            () => list.checkVisibility(),
            5000,
          );
          return { list };
        };
        const { trusted } = pageHelpers;
        const picked = (list: HTMLElement) =>
          [...list.querySelectorAll<HTMLElement>("li")].findIndex(
            (li) => li.getAttribute("aria-selected") === "true",
          );
        const completionInteractionDelay = 75;
        const ready = async (
          input: ReturnType<
            import("./page-context.ts").ObsidianContext["page"]["trusted"]
          >,
          list: HTMLElement,
        ) => {
          await pageHelpers.observeFor(
            completionInteractionDelay,
            "CodeMirror ignores keys on a list that just opened",
          );
          await until("the list takes keys", async () => {
            await input.key("Down");
            return picked(list) > 0;
          });
          await input.key("Up");
          await until("first row picked again", () => picked(list) === 0);
        };
        await using cleanup = new AsyncDisposableStack();
        const layout = app.workspace.getLayout();
        cleanup.defer(() => app.workspace.changeLayout(layout));
        const file = cleanup.adopt(
          await app.vault.create(path, source),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        cleanup.defer(() => {
          pageHelpers.closePopovers(
            (leaf.view as import("obsidian").ItemView)?.contentEl?.doc ??
              document,
          );
        });
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        app.workspace.moveLeafToPopout(leaf);
        await until(
          "view in the popout",
          () =>
            (leaf.view as import("obsidian").ItemView).contentEl
              .ownerDocument !== document,
          10000,
        );
        await pageHelpers.activateLeafWindow(leaf);
        const formula = await (async () => {
          const view = leaf.view;
          const el = (view as import("obsidian").ItemView).contentEl;
          const input = trusted(el.win);
          await until("the window takes keys", () => activeWindow === el.win);
          press(
            await until("Properties button", () =>
              el.querySelector<HTMLElement>("[data-query-properties]")!,
            ),
            "Properties",
          );
          const popup = await until("Properties popover", () =>
            el.doc.querySelector<HTMLElement>("[data-query-properties-popup]")!,
          );
          press(
            await until("Add formula", () =>
              [...popup.querySelectorAll<HTMLElement>('[role="option"]')].find(
                (n) => n.textContent === buttonLabel,
              ),
            ),
            "Add formula",
          );
          const page = await until("formula page", () =>
            popup.querySelector<HTMLElement>(
              "[data-chooser-page] [data-query-formula-page]",
            )!,
          );
          const content = await until("editor", () =>
            page.querySelector<CodeMirrorContent>(
              "[data-query-formula-expression] .cm-content",
            )!,
          );
          const editor = content.cmTile.root.view;
          const offered = await listOf(popup, content, "mi");
          await ready(input, offered.list);
          await input.key("Return");
          await until(
            "Enter writes the entry",
            () => editor.state.doc.toString() !== "mi",
          );
          const accepted = {
            doc: editor.state.doc.toString(),
            caret: editor.state.selection.main.head,
          };
          await listOf(popup, content, "ti");
          await pageHelpers.observeFor(
            completionInteractionDelay,
            "CodeMirror ignores keys on a list that just opened",
          );
          await input.key("Tab");
          await until(
            "Tab writes the entry",
            () => editor.state.doc.toString() !== "min(ti)",
          );
          const tabbed = {
            doc: editor.state.doc.toString(),
            list:
              popup
                .closest<HTMLElement>(".zt-pinned-popover-body")!
                .querySelector<HTMLElement>(".cm-tooltip-autocomplete") != null,
            focus: el.doc.activeElement === content,
          };
          await listOf(popup, content, ", ti");
          await input.key("Escape");
          await until(
            "Escape closes the list",
            () =>
              popup
                .closest<HTMLElement>(".zt-pinned-popover-body")!
                .querySelector<HTMLElement>(".cm-tooltip-autocomplete") == null,
          );
          const first = {
            page:
              popup.querySelector<HTMLElement>("[data-chooser-page]") != null,
            hint:
              popup
                .closest<HTMLElement>(".zt-pinned-popover-body")!
                .querySelector<HTMLElement>(".zt-signature-hint") != null,
          };
          await input.key("Escape");
          await until(
            "Escape closes the hint",
            () =>
              popup
                .closest<HTMLElement>(".zt-pinned-popover-body")!
                .querySelector<HTMLElement>(".zt-signature-hint") == null,
          );
          const second = {
            page:
              popup.querySelector<HTMLElement>("[data-chooser-page]") != null,
          };
          await input.key("Escape");
          await until(
            "Escape leaves the page",
            () =>
              popup.querySelector<HTMLElement>("[data-chooser-page]") == null,
          );
          const third = { open: popup.isConnected };
          pageHelpers.closePopovers(popup.ownerDocument);
          return {
            accepted,
            tabbed,
            first,
            second,
            third,
          };
        })();
        const filter = await (async () => {
          const el = (leaf.view as import("obsidian").ItemView).contentEl;
          const input = trusted(el.win);
          const popup = await pageHelpers.openToolbarPopover(el, "filter");
          const content = await until("expression row", () =>
            popup.querySelector<CodeMirrorContent>(
              '[data-filter-section="view"] [data-condition-row] .cm-content',
            )!,
          );
          const editor = content.cmTile.root.view;
          editor.dispatch({
            selection: { anchor: editor.state.doc.length },
          });
          const offered = await listOf(popup, content, " && max(tit");
          await until("Signature Hint", () =>
            popup
              .closest<HTMLElement>(".zt-pinned-popover-body")!
              .querySelector<HTMLElement>(".zt-signature-hint"),
          );
          // CodeMirror keeps a new list far above the window until it knows its place.
          const row = await pageHelpers.stands(
            () =>
              [...offered.list.querySelectorAll<HTMLElement>("li")].find(
                (li) =>
                  li.querySelector<HTMLElement>(".cm-completionLabel")
                    ?.textContent === "title",
              ),
            "the title row of the list",
          );
          const describe = (node: EventTarget | null) =>
            node instanceof Element
              ? `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}.${[...node.classList].join(".")}`
              : (node?.constructor.name ?? "none");
          const rectOf = (node: Element | null | undefined) => {
            const box = node?.getBoundingClientRect();
            return box && [box.left, box.top, box.right, box.bottom];
          };
          const box = row.getBoundingClientRect();
          const point = {
            x: box.left + box.width / 2,
            y: box.top + box.height / 2,
          };
          const atPoint = describe(el.doc.elementFromPoint(point.x, point.y));
          const pressed: string[] = [];
          const record = (event: MouseEvent) =>
            pressed.push(describe(event.target));
          el.doc.addEventListener("mousedown", record, { capture: true });
          await input.click(row);
          el.doc.removeEventListener("mousedown", record, { capture: true });
          await until("the click writes the entry", () =>
            editor.state.doc.toString().endsWith("(title"),
          ).catch((error: unknown) => {
            const body = popup.closest<HTMLElement>(".zt-pinned-popover-body");
            throw new Error(
              `${String(error)}: ${JSON.stringify({
                doc: editor.state.doc.toString(),
                row: { id: row.id, connected: row.isConnected, point },
                atPoint,
                pressed,
                list: rectOf(body?.querySelector(".cm-tooltip-autocomplete")),
                labels: [
                  ...(body?.querySelectorAll(".cm-completionLabel") ?? []),
                ].map((label) => label.textContent),
                hint: rectOf(body?.querySelector(".zt-signature-hint")),
                focus: describe(el.doc.activeElement),
              })}`,
            );
          });
          const after = {
            doc: editor.state.doc.toString(),
            open: popup.isConnected,
          };
          await pageHelpers.closeToolbarPopover(el, "filter");
          return { after };
        })();
        return { formula, filter };
      },
      {
        path,
        source,
        buttonLabel: run.m.query_view_formula_add(),
      },
    );
    expect(formula).toEqual({
      accepted: { doc: "min()", caret: 4 },
      tabbed: { doc: "min(title)", list: false, focus: true },
      first: { page: true, hint: true },
      second: { page: true },
      third: { open: true },
    });

    expect(filter).toEqual({
      after: { doc: "title.length > 0 && max(title", open: true },
    });
  }, 120000);

  it("closes only a chooser page's menu on Escape, and then steps back from the page", async () => {
    const escapes = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { until } = pageHelpers;
        const { trusted } = pageHelpers;
        await using cleanup = new AsyncDisposableStack();
        const layout = app.workspace.getLayout();
        cleanup.defer(() => app.workspace.changeLayout(layout));
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        cleanup.defer(() => {
          pageHelpers.closePopovers(
            (leaf.view as import("obsidian").ItemView)?.contentEl?.doc ??
              document,
          );
        });
        await leaf.openFile(
          app.vault.getFileByPath("query-files/Reading list.zotquery")!,
        );
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        const el = (leaf.view as import("obsidian").ItemView).contentEl;
        const input = trusted(el.win);
        await until("the window takes keys", () => activeWindow === el.win);
        await input.click(
          await until("View menu", () =>
            el.querySelector<HTMLElement>("[data-query-view-menu]")!,
          ),
        );
        const popup = await until("view menu opens", () =>
          el.doc.querySelector<HTMLElement>("[data-query-view-list]")!,
        );
        const row = await until("a view row", () =>
          popup.querySelector<HTMLElement>("[data-query-view-row]")!,
        );
        row.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 200,
            clientY: 200,
          }),
        );
        const page = await until("Configure view", () =>
          popup
            .querySelector<HTMLElement>("[data-query-configure-view]")
            ?.closest<HTMLElement>("[data-chooser-page]"),
        );
        await input.click(
          page.querySelector<HTMLElement>("[data-chooser-page-menu]")!,
        );
        const menu = await until("page menu opens", () =>
          el.doc.querySelector<HTMLElement>('[role="menu"]')!,
        );
        await input.key("Escape");
        await until("Escape closes the menu", () => !menu.isConnected);
        await pageHelpers.observeFor(
          200,
          "the first Escape closes only the page menu and keeps the chooser popup open",
        );
        const first = {
          menu: menu.isConnected,
          page: popup.querySelector<HTMLElement>("[data-chooser-page]") != null,
          open: popup.isConnected,
        };
        await input.key("Escape");
        await until(
          "Escape leaves the page",
          () => popup.querySelector<HTMLElement>("[data-chooser-page]") == null,
        );
        const second = { open: popup.isConnected };
        return { first, second };
      },
      undefined,
    );
    expect(escapes).toEqual({
      first: { menu: false, page: true, open: true },
      second: { open: true },
    });
  }, 120000);

  it("offers the members of a typed receiver, the names a list method binds, the vault keys and a relation field by a Chinese word in a filter condition", async () => {
    const path = "query-files/Member completion.zotquery";
    const source = `formulas:\n  short: title.slice(0, 10)\nviews:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 5\n    filters:\n      and:\n        - title.length > 0\n`;
    const texts = [
      "title.",
      "dateAdded.",
      "formula.short.",
      "attachments[0].",
      "tags.filter(",
      "tags.reduce(",
      "(title +.",
      "firstAuthor.",
      "vault[",
      "附件",
    ];
    const offered = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, source, texts }) => {
        const { until } = pageHelpers;
        await using cleanup = new AsyncDisposableStack();
        const layout = app.workspace.getLayout();
        cleanup.defer(() => app.workspace.changeLayout(layout));
        const file = cleanup.adopt(
          await app.vault.create(path, source),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        cleanup.defer(() => {
          pageHelpers.closePopovers(document);
        });
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        const el = (leaf.view as import("obsidian").ItemView).contentEl;
        const popup = await pageHelpers.openToolbarPopover(el, "filter");
        const content = await until("expression row", () =>
          popup.querySelector<CodeMirrorContent>(
            '[data-filter-section="view"] [data-condition-row] .cm-content',
          )!,
        );
        const editor = content.cmTile.root.view;
        const out: Record<string, string[]> = {};
        for (const text of texts) {
          editor.contentDOM.blur();
          await until(
            "the list closes",
            () =>
              popup
                .closest<HTMLElement>(".zt-pinned-popover-body")!
                .querySelector<HTMLElement>(".cm-tooltip-autocomplete") == null,
          );
          editor.dispatch({
            selection: { anchor: 0, head: editor.state.doc.length },
          });
          editor.focus();
          await until(
            "focus in the field",
            () => el.doc.activeElement === content && el.doc.hasFocus(),
          );
          pageHelpers.input.insertText(el.doc, text);
          const list = await until(
            `list for ${text}`,
            () =>
              editor.state.doc.toString() === text &&
              popup
                .closest<HTMLElement>(".zt-pinned-popover-body")!
                .querySelector<HTMLElement>(".cm-tooltip-autocomplete li") !=
                null &&
              popup
                .closest<HTMLElement>(".zt-pinned-popover-body")!
                .querySelector<HTMLElement>(".cm-tooltip-autocomplete")!,
          );
          out[text] = [
            ...list.querySelectorAll<HTMLElement>(".cm-completionLabel"),
          ].map((n) => n.textContent);
        }
        await pageHelpers.closeToolbarPopover(el, "filter");
        return out;
      },
      { path, source, texts },
    );
    const has = (text: string, names: string[], not: string[] = []) => {
      expect(offered[text], text).toEqual(expect.arrayContaining(names));
      for (const name of not) expect(offered[text], text).not.toContain(name);
    };
    has("title.", ["lower", "length"], ["year", "format"]);
    has("dateAdded.", ["year", "format"], ["lower"]);
    has("formula.short.", ["lower"], ["year"]);
    has("attachments[0].", ["title", "fileType"]);
    has("(title +.", ["lower", "year", "filter"]);
    has("firstAuthor.", ["fullName", "family", "given"]);
    has("附件", ["attachments"]);
    expect(offered["tags.filter("]!.slice(0, 2)).toEqual(["value", "index"]);
    expect(offered["tags.reduce("]!.slice(0, 3)).toEqual([
      "value",
      "index",
      "acc",
    ]);
    expect(offered["vault["]!.length).toBeGreaterThan(0);
    for (const key of offered["vault["]!) expect(key).toMatch(/^".*"$/);
  }, 120000);

  it("closes brackets and quotes as they are typed in a filter condition", async () => {
    const path = "query-files/Paired symbols.zotquery";
    const source = `views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 5\n    filters:\n      and:\n        - title.length > 0\n`;
    const sequences = ['title.contains("a")', "title.contains(/don't"];
    const typed = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, source, sequences }) => {
        const { until } = pageHelpers;
        await using cleanup = new AsyncDisposableStack();
        const layout = app.workspace.getLayout();
        cleanup.defer(() => app.workspace.changeLayout(layout));
        const file = cleanup.adopt(
          await app.vault.create(path, source),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        cleanup.defer(() => {
          pageHelpers.closePopovers(document);
        });
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        const el = (leaf.view as import("obsidian").ItemView).contentEl;
        const popup = await pageHelpers.openToolbarPopover(el, "filter");
        const content = await until("expression row", () =>
          popup.querySelector<CodeMirrorContent>(
            '[data-filter-section="view"] [data-condition-row] .cm-content',
          )!,
        );
        const editor = content.cmTile.root.view;
        const out: string[] = [];
        for (const keys of sequences) {
          editor.dispatch({
            selection: { anchor: 0, head: editor.state.doc.length },
          });
          editor.focus();
          await until(
            "focus in the field",
            () => el.doc.activeElement === content && el.doc.hasFocus(),
          );
          const snapshot = () => {
            const { state } = editor;
            const { head } = state.selection.main;
            return `${state.sliceDoc(0, head)}|${state.sliceDoc(head)}`;
          };
          for (const key of keys) {
            const before = snapshot();
            pageHelpers.input.insertText(el.doc, key);
            await until(`${key} lands`, () => snapshot() !== before);
          }
          out.push(snapshot());
        }
        await pageHelpers.closeToolbarPopover(el, "filter");
        return out;
      },
      { path, source, sequences },
    );
    expect(typed).toEqual(['title.contains("a")|', "title.contains(/don't|)"]);
  });

  it("exports a note with a Query File embed and a Query Block to PDF with their rows and no toolbar", async () => {
    const notePath = "query-files/Export check.md";
    const pdfPath = join(workspaceRoot, ".scratch", "e2e-query-export.pdf");
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await rm(pdfPath, { force: true });
      await obRun(
        run.vaultId,
        async ({ app }, { layout, notePath }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          const file = app.vault.getFileByPath(notePath)!;
          if (file != null) await app.vault.delete(file);
        },
        { layout, notePath },
      );
    });
    const note = [
      "---",
      "zotero-key: SAKIMA22",
      "---",
      "![[Lab annotations.zotquery#This item]]",
      "",
      "```zotquery",
      "views:",
      "  - type: annotations",
      "    name: Block view",
      "    from: annotations",
      "    filters: item == this.item",
      "```",
      "",
    ].join("\n");
    const report = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: {
          from: "annotations",
          filter: "item == this.item",
          "this-item": "SAKIMA22",
          fields: "item.title",
          limit: "100",
        },
      }),
    ) as ItemQueryReport;
    expect(report.ok).toBe(true);
    const own = report.rows!.map((row) => row.indexedKey);
    expect(own.length).toBeGreaterThan(1);

    const printed = JSON.parse(
      await obRun(
        run.vaultId,
        async ({ app }, { notePath, note, pdfPath }) => {
          const file = await app.vault.create(notePath, note);
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file, { state: { mode: "preview" } });
          app.workspace.setActiveLeaf(leaf, { focus: true });
          const modalProto = Object.getPrototypeOf(
            Object.getPrototypeOf(Object.getPrototypeOf(app.setting)),
          ) as Pick<QueryPrintModal, "open">;
          const open = modalProto.open;
          const capture: { modal: QueryPrintModal | null } = { modal: null };
          modalProto.open = new Proxy(open, {
            apply(
              target,
              receiver: QueryPrintModal,
              args: Parameters<QueryPrintModal["open"]>,
            ) {
              capture.modal = receiver;
              return Reflect.apply(target, receiver, args);
            },
          });
          try {
            (
              leaf.view as import("obsidian").MarkdownView & {
                printToPdf(): void;
              }
            ).printToPdf();
          } finally {
            modalProto.open = open;
          }
          const modal = capture.modal!;
          modal.close();
          let page: PrintedQueryPage | null = null;
          const print = modal.print.bind(modal);
          modal.print = async (
            el: HTMLElement,
            component: import("obsidian").Component,
            includeName: boolean,
          ) => {
            const out = await print(el, component, includeName);
            const win = el.win;
            const shown = (n: HTMLElement) =>
              win.getComputedStyle(n).display !== "none";
            const views = [
              ...el.querySelectorAll<HTMLElement>(".zt-query-view"),
            ];
            page = {
              ownWindow: win !== window,
              views: views.map((view) => ({
                host: view.classList.contains("internal-embed")
                  ? "embed"
                  : view.classList.contains("block-language-zotquery")
                    ? "block"
                    : "other",
                cards: [
                  ...view.querySelectorAll<HTMLElement>(".zt-annot-card"),
                ].map((n) => n.getAttribute("data-zotero-annotation-key")!),
                toolbar: [
                  ...view.querySelectorAll<HTMLElement>('[role="toolbar"]'),
                ].some(shown),
                readOnly: [
                  ...view.querySelectorAll<HTMLElement>(
                    "[data-query-read-only]",
                  ),
                ].some(shown),
                clipped: [
                  ...view.querySelectorAll<HTMLElement>(
                    "[data-annot-view-list]",
                  ),
                ].some((list) => list.scrollHeight > list.clientHeight + 1),
                blank:
                  view.offsetHeight -
                    (view.querySelector<HTMLElement>('[role="grid"]')
                      ?.offsetHeight ?? 0) >
                  100,
              })),
            };
            return out;
          };
          await modal.printToPdf({
            filepath: pdfPath,
            includeName: true,
            pageSize: "A4",
            landscape: false,
            marginsType: 0,
            scaleFactor: 100,
            scale: 1,
            open: false,
          });
          return JSON.stringify(page);
        },
        { notePath, note, pdfPath },
        { timeoutMs: 180000 },
      ),
    ) as {
      ownWindow: boolean;
      views: {
        host: string;
        cards: string[];
        toolbar: boolean;
        readOnly: boolean;
        clipped: boolean;
        blank: boolean;
      }[];
    };
    expect(printed).toEqual({
      ownWindow: true,
      views: ["embed", "block"].map((host) => ({
        host,
        cards: own,
        toolbar: false,
        readOnly: false,
        clipped: false,
        blank: false,
      })),
    });
    expect((await readFile(pdfPath)).subarray(0, 5).toString()).toBe("%PDF-");
  }, 240000);

  it("exports a note to PDF from Source mode with rows, empty and invalid Query File embeds and Query Blocks", async () => {
    const mode = "source";
    const notePath = `query-files/Export no view ${mode}.md`;
    const emptyPath = `query-files/Export empty ${mode}.zotquery`;
    const invalidPath = `query-files/Export invalid ${mode}.zotquery`;
    const pdfPath = join(
      workspaceRoot,
      ".scratch",
      `e2e-query-no-view-${mode}.pdf`,
    );
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await rm(pdfPath, { force: true });
      await obRun(
        run.vaultId,
        async ({ app }, { layout, paths }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          for (const path of paths) {
            const file = app.vault.getFileByPath(path)!;
            if (file != null) await app.vault.delete(file);
          }
        },
        { layout, paths: [notePath, emptyPath, invalidPath] },
      );
    });
    const note = [
      "---",
      "zotero-key: SAKIMA22",
      "---",
      "![[Lab annotations.zotquery#This item]]",
      `![[${emptyPath}]]`,
      `![[${invalidPath}]]`,
      "",
      "```zotquery",
      "views: []",
      "```",
      "",
      "```zotquery",
      "views:",
      "  - type: annotations",
      "    from: annotations",
      "```",
      "",
    ].join("\n");

    const printed = JSON.parse(
      await obRun(
        run.vaultId,
        async (
          { app },
          { notePath, note, pdfPath, mode, emptyPath, invalidPath },
        ) => {
          await app.vault.create(emptyPath, "views: []\n");
          await app.vault.create(
            invalidPath,
            "views:\n  - type: annotations\n    from: annotations\n",
          );
          const file = await app.vault.create(notePath, note);
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file, { state: { mode } });
          app.workspace.setActiveLeaf(leaf, { focus: true });
          const modalProto = Object.getPrototypeOf(
            Object.getPrototypeOf(Object.getPrototypeOf(app.setting)),
          ) as Pick<QueryPrintModal, "open">;
          const open = modalProto.open;
          const capture: { modal: QueryPrintModal | null } = { modal: null };
          modalProto.open = new Proxy(open, {
            apply(
              target,
              receiver: QueryPrintModal,
              args: Parameters<QueryPrintModal["open"]>,
            ) {
              capture.modal = receiver;
              return Reflect.apply(target, receiver, args);
            },
          });
          try {
            (
              leaf.view as import("obsidian").MarkdownView & {
                printToPdf(): void;
              }
            ).printToPdf();
          } finally {
            modalProto.open = open;
          }
          const modal = capture.modal!;
          modal.close();
          let views: {
            host: string;
            cards: number;
            problem: string | null;
          }[] = [];
          const print = modal.print.bind(modal);
          modal.print = async (
            el: HTMLElement,
            component: import("obsidian").Component,
            includeName: boolean,
          ) => {
            const out = await print(el, component, includeName);
            views = [...el.querySelectorAll<HTMLElement>(".zt-query-view")].map(
              (view) => ({
                host: view.classList.contains("internal-embed")
                  ? "embed"
                  : view.classList.contains("block-language-zotquery")
                    ? "block"
                    : "other",
                cards: view.querySelectorAll(".zt-annot-card").length,
                problem:
                  view.querySelector("[data-query-problems]")?.textContent ??
                  null,
              }),
            );
            return out;
          };
          const outcome = await Promise.race([
            modal
              .printToPdf({
                filepath: pdfPath,
                includeName: true,
                pageSize: "A4",
                landscape: false,
                marginsType: 0,
                scaleFactor: 100,
                scale: 1,
                open: false,
              })
              .then(() => "printed"),
            new Promise((resolve) => setTimeout(resolve, 30000, "timed out")),
          ]);
          return JSON.stringify({ outcome, views });
        },
        { notePath, note, pdfPath, mode, emptyPath, invalidPath },
        { timeoutMs: 60000 },
      ),
    ) as {
      outcome: string;
      views: { host: string; cards: number; problem: string | null }[];
    };
    expect(printed.outcome).toBe("printed");
    expect(printed.views).toEqual([
      { host: "embed", cards: anyNumber, problem: null },
      {
        host: "embed",
        cards: 0,
        problem: stringContaining(run.m.query_view_problem_no_views()),
      },
      {
        host: "embed",
        cards: 0,
        problem: anyString,
      },
      {
        host: "block",
        cards: 0,
        problem: stringContaining(run.m.query_view_problem_no_views()),
      },
      {
        host: "block",
        cards: 0,
        problem: anyString,
      },
    ]);
    expect(printed.views[0]!.cards).toBeGreaterThan(1);
    expect((await readFile(pdfPath)).subarray(0, 5).toString()).toBe("%PDF-");
  }, 120000);

  it("filters a Query File tab from its Filter popover, and the file text and the cards follow", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const path = "query-files/Filtered.zotquery";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, page }, { layout, path }) => {
          page.scratch.zotlitE2EAddedCondition?.stop();
          delete page.scratch.zotlitE2EAddedCondition;
          await app.workspace.changeLayout(JSON.parse(layout));
          const file = app.vault.getFileByPath(path)!;
          if (file != null) await app.vault.delete(file);
        },
        { layout, path },
      );
    });
    const queryKeys = async (filter: string) => {
      const report = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { from: "annotations", fields: "[]", limit: "100", filter },
        }),
      ) as ItemQueryReport;
      expect(report.ok).toBe(true);
      return report.rows!.map((row) => row.indexedKey);
    };
    interface Tab {
      text: string;
      cards: string[];
      filterError: boolean;
      count: string | null;
      rowIssues: (string | null)[];
      diagnostic: string | null;
    }

    const tabWhen = async (ready: (tab: Tab) => boolean): Promise<Tab> => {
      let tab: Tab | null = null;
      const settled = await waitFor(async () => {
        tab = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }, { expectedPath }) => {
              const view = app.workspace.getMostRecentLeaf()!.view;
              if (
                view.getViewType() !== "zotlit-query-file" ||
                (view as import("obsidian").FileView).file?.path !==
                  expectedPath
              )
                return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const el = (view as import("obsidian").ItemView).contentEl;
              return JSON.stringify({
                text: await app.vault.read(
                  (view as import("obsidian").FileView).file!,
                ),
                cards: [
                  ...el.querySelectorAll<HTMLElement>(".zt-annot-card"),
                ].map((n) => n.getAttribute("data-zotero-annotation-key")!),
                filterError:
                  el.querySelector<HTMLElement>(
                    "[data-query-filter-error]",
                  )! !== null,
                count:
                  el
                    .querySelector<HTMLElement>("[data-query-count]")
                    ?.getAttribute("data-query-count") ?? null,
                rowIssues: [
                  ...el.doc.querySelectorAll<HTMLElement>(
                    '[data-filter-section="view"] [data-condition-row]',
                  ),
                ].map(
                  (n) =>
                    n.querySelector<HTMLElement>('[role="alert"]')
                      ?.textContent ?? null,
                ),
                diagnostic:
                  el.querySelector<HTMLElement>("[data-query-diagnostic] pre")
                    ?.textContent ?? null,
              });
            },
            { expectedPath: path },
          ),
        ) as Tab | null;
        return tab !== null && ready(tab);
      }, 120);
      if (!settled) throw new Error(`Filtered tab: ${JSON.stringify(tab)}`);
      return tab!;
    };

    await obRun(
      run.vaultId,
      async ({ app }, { path, fileContent }) => {
        const file = await app.vault.create(path, fileContent);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      {
        path,
        fileContent: [
          "views:",
          "  - type: annotations",
          "    name: Figures",
          "    from: annotations",
          '    filters: tags.contains("figure")',
          "    limit: 100",
          "  - type: annotations",
          "    name: Others",
          "    from: annotations",
          "    limit: 100",
          "",
        ].join("\n"),
      },
    );
    const figures = await queryKeys('tags.contains("figure")');
    expect(figures.length).toBeGreaterThan(0);
    await tabWhen(
      (tab) => JSON.stringify(tab.cards) === JSON.stringify(figures),
    );

    const sections = (await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { filterLabel }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        return {
          open: popover.isConnected,

          allRows: section("all").querySelectorAll<HTMLElement>(
            "[data-condition-row]",
          ).length,

          tag: pageHelpers.labelledInput(section("view"), filterLabel)!.value,
        };
      },
      { filterLabel: run.m.workbench_filter_value() },
    )) as Record<string, unknown>;
    expect(sections).toEqual({
      open: true,
      allRows: 1,
      tag: "figure",
    });

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { filterLabel }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;
        const set = (
          control: HTMLInputElement | HTMLSelectElement,
          value: string,
        ) => {
          control.value = value;
          control.dispatchEvent(new Event("input", { bubbles: true }));
        };

        set(
          pageHelpers.labelledInput(section("view"), filterLabel)!,
          "methodology",
        );
      },
      { filterLabel: run.m.workbench_filter_value() },
    );
    const methodology = await queryKeys('tags.contains("methodology")');
    expect(methodology).not.toEqual(figures);
    await tabWhen(
      (tab) =>
        JSON.stringify(tab.cards) === JSON.stringify(methodology) &&
        tab.text.includes(
          '    filters:\n      and:\n        - tags.contains("methodology")\n',
        ),
    );

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { filterLabel }) => {
        const { press, pick } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const fold =
          section("all").querySelector<HTMLDetailsElement>("details")!;
        if (!fold.open)
          press(
            fold.querySelector<HTMLElement>("summary"),
            "All views heading",
          );
        await pick(
          section("all").querySelector<HTMLSelectElement>(
            `[data-condition-row] select[aria-label="${filterLabel}"]`,
          ),
          "yellow",
          "Value",
        );
      },
      { filterLabel: run.m.workbench_filter_value() },
    );
    const yellow = await queryKeys(
      '(colorName == "yellow") && (tags.contains("methodology"))',
    );
    await tabWhen(
      (tab) =>
        /^filters:\n {2}and:\n {4}- colorName == "yellow"\nviews:/.test(
          tab.text,
        ) && JSON.stringify(tab.cards) === JSON.stringify(yellow),
    );

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { editButtonLabel }) => {
        const { press, until } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const write = (field: HTMLElement, text: string) => {
          const view =
            field.querySelector<CodeMirrorContent>(".cm-content")!.cmTile.root
              .view;
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: text },
            userEvent: "input.type",
          });
        };
        press(
          section("view").querySelector<HTMLButtonElement>(
            `[data-condition-row] button[aria-label="${editButtonLabel}"]`,
          ),
          "Edit as expression",
        );
        write(
          await until(
            "expression field",
            () =>
              section("view").querySelector<CodeMirrorContent>(
                "[data-condition-row] .cm-content",
              )?.parentElement,
          ),
          "nosuchfield == 1",
        );
      },
      { editButtonLabel: run.m.workbench_match_edit_as_expression() },
    );
    const broken = await tabWhen(
      (tab) =>
        tab.filterError &&
        tab.rowIssues[0] !== null &&
        tab.text.includes("        - nosuchfield == 1\n"),
    );
    expect(broken.cards).toEqual(yellow);
    expect(broken.count).toBe(String(yellow.length));
    expect(broken.rowIssues[0]).toContain("nosuchfield");
    const underlines = async (expected: string[]) =>
      JSON.parse(
        await obRun(
          run.vaultId,
          async ({ app, page: pageHelpers }, { expectedJson }) => {
            const { until } = pageHelpers;
            const el = (
              app.workspace.getMostRecentLeaf()!
                .view as import("obsidian").ItemView
            ).contentEl;
            const popover = await pageHelpers.openToolbarPopover(el, "filter");
            const section = (name: string) =>
              popover.querySelector<HTMLElement>(
                `[data-filter-section="${name}"]`,
              )!;

            const read = () =>
              JSON.stringify(
                [
                  ...section("view").querySelectorAll<HTMLElement>(
                    "[data-condition-row] .cm-lintRange-error",
                  ),
                ].map((mark) => {
                  const { view } = mark
                    .closest("[data-condition-row]")!
                    .querySelector<CodeMirrorContent>(".cm-content")!
                    .cmTile.root;
                  return view.state.sliceDoc(
                    view.posAtDOM(mark, 0),
                    view.posAtDOM(mark, mark.childNodes.length),
                  );
                }),
              );
            await until("underlines", () => read() === expectedJson).catch(
              () => {},
            );
            return read();
          },
          { expectedJson: JSON.stringify(expected) },
        ),
      ) as string[];
    expect(await underlines(["nosuchfield"])).toEqual(["nosuchfield"]);
    const hovered = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const mark = section("view").querySelector<HTMLElement>(
          "[data-condition-row] .cm-lintRange-error",
        )!;
        const r = mark.getBoundingClientRect();
        mark.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
          }),
        );
        await pageHelpers.observeFor(
          800,
          "a hover on a filter error underline opens no tooltip within the hover delay of the editor",
        );
        return [
          ...mark.ownerDocument.querySelectorAll<HTMLElement>(
            ".cm-tooltip-hover, .cm-tooltip-lint",
          ),
        ].length;
      },
      undefined,
    );
    expect(hovered).toBe(0);

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const write = (field: HTMLElement, text: string) => {
          const view =
            field.querySelector<CodeMirrorContent>(".cm-content")!.cmTile.root
              .view;
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: text },
            userEvent: "input.type",
          });
        };
        write(
          section("view").querySelector<HTMLElement>("[data-condition-row]")!,
          "place !=",
        );
      },
      undefined,
    );
    expect(await underlines(["!="])).toEqual(["!="]);
    const unfinished = await tabWhen(
      (tab) =>
        tab.diagnostic !== null && tab.text.includes("        - place !=\n"),
    );
    const [said, excerpt, caret, ...rest] = unfinished.diagnostic!.split("\n");
    expect(said).toMatch(
      messagePattern(run.m.query_fault_syntax, { found: "", expected: "" }),
    );
    expect(said).toContain(run.m.query_view_formula_takes_regexp());
    expect(rest).toEqual([]);
    expect(excerpt).toContain("(place !=)");
    expect(caret!.trim()).toBe("^");

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { editButtonLabel, reasonLabel }) => {
        const { press, until } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const write = (field: HTMLElement, text: string) => {
          const view =
            field.querySelector<CodeMirrorContent>(".cm-content")!.cmTile.root
              .view;
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: text },
            userEvent: "input.type",
          });
        };
        const row = section("view").querySelector<HTMLElement>(
          "[data-condition-row]",
        )!;
        write(row, "title.length > 3");
        const blocked = await until("Edit visually blocked", () =>
          row.querySelector<HTMLElement>(`button[aria-label="${reasonLabel}"]`),
        );
        const box = blocked.getBoundingClientRect();
        const at = {
          bubbles: true,
          pointerType: "mouse",
          clientX: box.x + 2,
          clientY: box.y + 2,
        };
        for (let i = 0; i < 3; i++) {
          blocked.dispatchEvent(
            new PointerEvent("pointermove", { ...at, clientX: at.clientX + i }),
          );
          blocked.dispatchEvent(
            new MouseEvent("mousemove", { ...at, clientX: at.clientX + i }),
          );
        }
        blocked.dispatchEvent(new PointerEvent("pointerover", at));
        await until(
          "reason tooltip shows",
          () =>
            activeDocument.querySelector<HTMLElement>(".tooltip")
              ?.textContent === reasonLabel,
          3000,
        );
        write(row, 'tags.contains("figure")');
        press(
          await until("Edit visually enabled", () => {
            const button = row.querySelector<HTMLButtonElement>(
              `button[aria-label="${editButtonLabel}"]`,
            )!;
            return button != null && !button.disabled ? button : null;
          }),
          "Edit visually",
        );
      },
      {
        editButtonLabel: run.m.workbench_match_edit_visually(),
        reasonLabel: run.m.workbench_match_edit_visually_unavailable(),
      },
    );
    const back = await queryKeys(
      '(colorName == "yellow") && (tags.contains("figure"))',
    );
    await tabWhen(
      (tab) =>
        !tab.filterError &&
        JSON.stringify(tab.cards) === JSON.stringify(back) &&
        tab.text.includes('        - tags.contains("figure")\n'),
    );
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { filterLabel }) => {
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          const popover = await pageHelpers.openToolbarPopover(el, "filter");
          const section = (name: string) =>
            popover.querySelector<HTMLElement>(
              `[data-filter-section="${name}"]`,
            )!;

          return String(
            pageHelpers.labelledInput(section("view"), filterLabel)?.value ??
              null,
          );
        },
        { filterLabel: run.m.workbench_filter_value() },
      ),
    ).toBe("figure");

    const figureLine = '        - tags.contains("figure")';
    const nextLine = (text: string) => {
      const lines = text.split("\n");
      return lines[lines.indexOf(figureLine) + 1] ?? "";
    };
    await obRun(
      run.vaultId,
      async (
        { app, page: pageHelpers },
        { addConditionLabel, filterLabel },
      ) => {
        const { press, until } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const name = (target: EventTarget | null) => {
          if (!(target instanceof Element)) return "none";
          const rows = [
            ...section("view").querySelectorAll("[data-condition-row]"),
          ];
          const row = target.closest("[data-condition-row]");
          const label = target.getAttribute("aria-label");
          return `${target.tagName.toLowerCase()}${label ? `[${label}]` : ""}${[...target.classList].map((token) => `.${token}`).join("")}${row ? ` in row ${rows.indexOf(row)} of ${rows.length}` : ""}`;
        };
        const moves: string[] = [];
        const record = new AbortController();
        for (const type of ["focusin", "focusout"])
          popover.ownerDocument.addEventListener(
            type,
            ({ target }) =>
              moves.push(`${moves.length + 1} ${type} ${name(target)}`),
            { capture: true, signal: record.signal },
          );
        press(
          [...section("view").querySelectorAll<HTMLElement>("button")].find(
            (button) => button.textContent.trim() === addConditionLabel,
          ),
          "Add condition",
        );
        const row = (
          await until("new row", () =>
            section("view").querySelector<HTMLSelectElement>(
              `[data-condition-row] select[aria-label="${filterLabel}"]`,
            )!,
          )
        ).closest<HTMLElement>("[data-condition-row]")!;
        pageHelpers.scratch.zotlitE2EAddedCondition = {
          name,
          row,
          moves,
          stop: () => record.abort(),
        };
      },
      {
        addConditionLabel: run.m.workbench_match_add_condition(),
        filterLabel: run.m.workbench_filter_value(),
      },
    );
    const addedFocus = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const before = pageHelpers.scratch.zotlitE2EAddedCondition;
        before?.stop();
        delete pageHelpers.scratch.zotlitE2EAddedCondition;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popoverWasOpen =
          el.doc.querySelector('[data-query-popover="filter"]') != null;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;
        const rows = [
          ...section("view").querySelectorAll<HTMLElement>(
            "[data-condition-row]",
          ),
        ];
        const active = popover.ownerDocument.activeElement;
        const activeRow = active?.closest<HTMLElement>("[data-condition-row]");

        return {
          focus: String(
            activeRow === rows.at(-1) && active!.getAttribute("aria-label"),
          ),
          evidence: {
            popoverWasOpen,
            addedRowShown: before?.row.isConnected ?? null,
            rows: rows.length,
            active: before?.name(active) ?? String(active?.tagName),
            activeRow: activeRow ? rows.indexOf(activeRow) : null,
            windowFocus: popover.ownerDocument.hasFocus(),
            focusMoves: before?.moves ?? null,
          },
        };
      },
      undefined,
    );
    expect(addedFocus.focus, JSON.stringify(addedFocus.evidence)).toBe(
      run.m.workbench_match_condition_kind(),
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { filterLabel }) => {
        const { pick } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        await pick(
          section("view").querySelector<HTMLSelectElement>(
            `[data-condition-row] select[aria-label="${filterLabel}"]`,
          ),
          "red",
          "Value",
        );
      },
      { filterLabel: run.m.workbench_filter_value() },
    );
    const added = nextLine(
      (await tabWhen((tab) => nextLine(tab.text).startsWith("        - ")))
        .text,
    );

    const viewFilters = (...lines: string[]) =>
      `    filters:\n      and:\n${lines.join("\n")}\n`;
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const grip = (path: string) =>
          section("view").querySelector<HTMLElement>(
            `[data-reorder-handle="${path}"]`,
          )!;
        const drag = (
          from: string,
          over: HTMLElement,
          y: (rect: DOMRect) => number,
        ) => {
          const transfer = new DataTransfer();
          const fire = (target: HTMLElement, type: string) => {
            const r = target.getBoundingClientRect();
            const event = new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              dataTransfer: transfer,
              clientX: r.left + r.width / 2,
              clientY: y(r),
            });
            target.dispatchEvent(event);
            return event.defaultPrevented;
          };
          fire(grip(from), "dragstart");
          const took = fire(over, "dragover");
          if (took) fire(over, "drop");
          fire(grip(from), "dragend");
          return took;
        };
        const top = (r: DOMRect) => r.top + 2;
        return drag(
          "1",
          grip("0").closest<HTMLElement>('[data-part="row"]')!,
          top,
        );
      },
      undefined,
    );
    await tabWhen((tab) => tab.text.includes(viewFilters(added, figureLine)));

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        section("view")
          .querySelector<HTMLElement>('[data-reorder-handle="0"]')!
          .focus();
      },
      undefined,
    );
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { enabled }) => {
          const { until } = pageHelpers;
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          await pageHelpers.openToolbarPopover(el, "filter");

          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              altKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
          return await until("focus follows", () => {
            const path = document.activeElement?.getAttribute(
              "data-reorder-handle",
            );
            return path && path !== (enabled ? "0" : "1") ? path : null;
          });
        },
        { enabled: true },
      ),
    ).toBe("1");
    await tabWhen((tab) => tab.text.includes(viewFilters(figureLine, added)));
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { enabled }) => {
          const { until } = pageHelpers;
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          await pageHelpers.openToolbarPopover(el, "filter");

          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowUp",
              altKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
          return await until("focus follows", () => {
            const path = document.activeElement?.getAttribute(
              "data-reorder-handle",
            );
            return path && path !== (enabled ? "0" : "1") ? path : null;
          });
        },
        { enabled: false },
      ),
    ).toBe("0");
    await tabWhen((tab) => tab.text.includes(viewFilters(added, figureLine)));

    const nested = (line: string) => `    ${line}`;
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { addGroupLabel, filterLabel }) => {
        const { press, until, pick } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        press(
          [...section("view").querySelectorAll<HTMLElement>("button")].find(
            (button) => button.textContent.trim() === addGroupLabel,
          ),
          "Add group",
        );
        await pick(
          await until(
            "group row",
            () =>
              section("view").querySelectorAll<HTMLSelectElement>(
                `[data-condition-row] select[aria-label="${filterLabel}"]`,
              )[1],
          ),
          "red",
          "Value",
        );
      },
      {
        addGroupLabel: run.m.workbench_match_add_group(),
        filterLabel: run.m.workbench_filter_value(),
      },
    );
    await tabWhen((tab) =>
      tab.text.includes(
        viewFilters(added, figureLine, "        - and:", nested(added)),
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const grip = (path: string) =>
          section("view").querySelector<HTMLElement>(
            `[data-reorder-handle="${path}"]`,
          )!;
        const drag = (
          from: string,
          over: HTMLElement,
          y: (rect: DOMRect) => number,
        ) => {
          const transfer = new DataTransfer();
          const fire = (target: HTMLElement, type: string) => {
            const r = target.getBoundingClientRect();
            const event = new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              dataTransfer: transfer,
              clientX: r.left + r.width / 2,
              clientY: y(r),
            });
            target.dispatchEvent(event);
            return event.defaultPrevented;
          };
          fire(grip(from), "dragstart");
          const took = fire(over, "dragover");
          if (took) fire(over, "drop");
          fire(grip(from), "dragend");
          return took;
        };

        const footer = [
          ...section("view").querySelectorAll<HTMLElement>(
            '[data-part="group"][data-state="nested"] > [data-part="actions"]',
          ),
        ].at(-1);
        drag("1", footer!, (r: DOMRect) => r.top + r.height / 2);
      },
      undefined,
    );
    const beforeCycle = await tabWhen((tab) =>
      tab.text.includes(
        viewFilters(added, "        - and:", nested(added), nested(figureLine)),
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const grip = (path: string) =>
          section("view").querySelector<HTMLElement>(
            `[data-reorder-handle="${path}"]`,
          )!;
        const drag = (
          from: string,
          over: HTMLElement,
          y: (rect: DOMRect) => number,
        ) => {
          const transfer = new DataTransfer();
          const fire = (target: HTMLElement, type: string) => {
            const r = target.getBoundingClientRect();
            const event = new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              dataTransfer: transfer,
              clientX: r.left + r.width / 2,
              clientY: y(r),
            });
            target.dispatchEvent(event);
            return event.defaultPrevented;
          };
          fire(grip(from), "dragstart");
          const took = fire(over, "dragover");
          if (took) fire(over, "drop");
          fire(grip(from), "dragend");
          return took;
        };
        const top = (r: DOMRect) => r.top + 2;
        if (
          drag("1", grip("1.0").closest<HTMLElement>('[data-part="row"]')!, top)
        )
          throw new Error("A group accepted a drop into its own descendant");
      },
      undefined,
    );
    expect((await tabWhen((tab) => tab.diagnostic === null)).text).toBe(
      beforeCycle.text,
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const grip = (path: string) =>
          section("view").querySelector<HTMLElement>(
            `[data-reorder-handle="${path}"]`,
          )!;
        const drag = (
          from: string,
          over: HTMLElement,
          y: (rect: DOMRect) => number,
        ) => {
          const transfer = new DataTransfer();
          const fire = (target: HTMLElement, type: string) => {
            const r = target.getBoundingClientRect();
            const event = new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              dataTransfer: transfer,
              clientX: r.left + r.width / 2,
              clientY: y(r),
            });
            target.dispatchEvent(event);
            return event.defaultPrevented;
          };
          fire(grip(from), "dragstart");
          const took = fire(over, "dragover");
          if (took) fire(over, "drop");
          fire(grip(from), "dragend");
          return took;
        };
        const top = (r: DOMRect) => r.top + 2;
        return drag(
          "1.1",
          grip("0").closest<HTMLElement>('[data-part="row"]')!,
          top,
        );
      },
      undefined,
    );
    await tabWhen((tab) =>
      tab.text.includes(
        viewFilters(figureLine, added, "        - and:", nested(added)),
      ),
    );

    const blue = '            - colorName == "blue"';

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { matchLabel }) => {
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;
        const match = section("view")
          .querySelector<HTMLElement>(
            '[data-part="group"][data-state="nested"]',
          )!
          .querySelector<HTMLSelectElement>(
            `select[aria-label="${matchLabel}"]`,
          )!;
        await pageHelpers.pick(match, "none", "Nested group match");
      },
      { matchLabel: run.m.workbench_match_match() },
    );
    await tabWhen((tab) =>
      tab.text.includes(
        viewFilters(figureLine, added, "        - not:", nested(added)),
      ),
    );
    await obRun(
      run.vaultId,
      async (
        { app, page: pageHelpers },
        { addConditionLabel, filterLabel },
      ) => {
        const { press, until, pick } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        const group = () =>
          section("view").querySelector<HTMLElement>(
            '[data-part="group"][data-state="nested"]',
          )!;
        press(
          [...group().querySelectorAll<HTMLElement>("button")].find(
            (button) => button.textContent.trim() === addConditionLabel,
          ),
          "Add condition",
        );
        await pick(
          await until(
            "second row",
            () =>
              group()?.querySelectorAll<HTMLSelectElement>(
                `[data-condition-row] select[aria-label="${filterLabel}"]`,
              )[1],
          ),
          "blue",
          "Value",
        );
      },
      {
        addConditionLabel: run.m.workbench_match_add_condition(),
        filterLabel: run.m.workbench_filter_value(),
      },
    );
    await tabWhen((tab) =>
      tab.text.includes(
        viewFilters(figureLine, added, "        - not:", nested(added), blue),
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { removeConditionLabel }) => {
        const { press } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        press(
          section("view")
            .querySelector<HTMLElement>(
              '[data-part="group"][data-state="nested"]',
            )!
            .querySelector<HTMLButtonElement>(
              `[data-condition-row] button[aria-label="${removeConditionLabel}"]`,
            ),
          "Remove condition",
        );
      },
      { removeConditionLabel: run.m.workbench_match_remove_condition() },
    );
    await tabWhen((tab) =>
      tab.text.includes(viewFilters(figureLine, added, "        - not:", blue)),
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { removeConditionLabel }) => {
        const { press } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        press(
          section("view")
            .querySelector<HTMLElement>(
              '[data-part="group"][data-state="nested"]',
            )!
            .querySelector<HTMLButtonElement>(
              `[data-condition-row] button[aria-label="${removeConditionLabel}"]`,
            ),
          "Remove condition",
        );
      },
      { removeConditionLabel: run.m.workbench_match_remove_condition() },
    );
    await tabWhen(
      (tab) =>
        tab.text.includes(viewFilters(figureLine, added)) &&
        !tab.text.includes("- not:"),
    );
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }) => {
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          const popover = await pageHelpers.openToolbarPopover(el, "filter");
          const section = (name: string) =>
            popover.querySelector<HTMLElement>(
              `[data-filter-section="${name}"]`,
            )!;

          return (
            section("view").querySelector<HTMLElement>(
              '[data-part="group"][data-state="nested"]',
            )! === null
          );
        },
        undefined,
      ),
    ).toBe(true);
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { removeConditionLabel }) => {
        const { press } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        press(
          section("view").querySelector<HTMLButtonElement>(
            `[data-condition-row] button[aria-label="${removeConditionLabel}"]`,
          ),
          "Remove condition",
        );
      },
      { removeConditionLabel: run.m.workbench_match_remove_condition() },
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { removeConditionLabel }) => {
        const { press } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = (name: string) =>
          popover.querySelector<HTMLElement>(
            `[data-filter-section="${name}"]`,
          )!;

        press(
          section("view").querySelector<HTMLButtonElement>(
            `[data-condition-row] button[aria-label="${removeConditionLabel}"]`,
          ),
          "Remove condition",
        );
      },
      { removeConditionLabel: run.m.workbench_match_remove_condition() },
    );
    await tabWhen((tab) => !/^ {4}filters:/m.test(tab.text));
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }) => {
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          const popover = await pageHelpers.openToolbarPopover(el, "filter");
          const section = (name: string) =>
            popover.querySelector<HTMLElement>(
              `[data-filter-section="${name}"]`,
            )!;

          return section("view").querySelectorAll<HTMLElement>(
            "[data-condition-row]",
          ).length;
        },
        undefined,
      ),
    ).toBe(1);

    await obRun(
      run.vaultId,
      async (
        { app, page: pageHelpers },
        { addConditionLabel, removeConditionLabel },
      ) => {
        const { press, until, trusted } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const input = trusted(el.win);
        await until("the window takes keys", () => activeWindow === el.win);
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const section = popover.querySelector<HTMLElement>(
          '[data-filter-section="view"]',
        )!;
        press(
          [...section.querySelectorAll<HTMLElement>("button")].find(
            (button) => button.textContent.trim() === addConditionLabel,
          ),
          "Add condition",
        );
        await input.click(
          await until(
            "Remove condition of the second row",
            () =>
              section.querySelectorAll<HTMLElement>(
                `button[aria-label="${removeConditionLabel}"]`,
              )[1],
          ),
        );
        await input.key("Escape");
        await until("the Filter popover closes", () => !popover.isConnected);
        await input.key("Space");
        await until("Space on the Filter button opens it again", () =>
          el.doc.querySelector<HTMLElement>('[data-query-popover="filter"]'),
        );
      },
      {
        addConditionLabel: run.m.workbench_match_add_condition(),
        removeConditionLabel: run.m.workbench_match_remove_condition(),
      },
    );

    const chooseKind = async (kind: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { kind }) => {
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          const popover = await pageHelpers.openToolbarPopover(el, "filter");
          await pageHelpers.pick(
            popover.querySelector<HTMLButtonElement>(
              '[data-filter-section="view"] [data-condition-row] [role="combobox"]',
            ),
            kind,
            "Condition type",
          );
        },
        { kind },
      );
    const switchTo = async (view: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { view }) => {
          const { contentEl } = app.workspace.getMostRecentLeaf()!
            .view as import("obsidian").ItemView;
          await pageHelpers.closeToolbarPopover(contentEl, "filter");
          await pageHelpers.pickQueryView({ contentEl }, view);
          await pageHelpers.until(
            `${view} shows`,
            () =>
              contentEl.querySelector<HTMLElement>("[data-query-view-menu]")
                ?.textContent === view,
          );
        },
        { view },
      );
    const typeValue = async (value: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { filterLabel, value }) => {
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          const popover = await pageHelpers.openToolbarPopover(el, "filter");
          const field = pageHelpers.labelledInput(
            popover.querySelector<HTMLElement>('[data-filter-section="view"]'),
            filterLabel,
          )!;
          field.value = value;
          field.dispatchEvent(new Event("input", { bubbles: true }));
        },
        { filterLabel: run.m.workbench_filter_value(), value },
      );
    const renameShownView = async (from: string, to: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { from, to }) => {
          const { press, until } = pageHelpers;
          const { contentEl } = app.workspace.getMostRecentLeaf()!
            .view as import("obsidian").ItemView;
          await pageHelpers.closeToolbarPopover(contentEl, "filter");
          const menu = contentEl.querySelector<HTMLElement>(
            "[data-query-view-menu]",
          )!;
          const inList = <E extends HTMLElement>(selector: string) =>
            contentEl.doc.querySelector<E>(
              `[data-query-view-list] ${selector}`,
            );
          press(menu, "View menu");
          press(
            await until(`Configure ${from}`, () =>
              inList(`[data-query-view-configure="${from}"]`),
            ),
            `Configure ${from}`,
          );
          const name = await until("the view name", () =>
            inList<HTMLInputElement>("[data-query-view-name]"),
          );
          name.value = to;
          name.dispatchEvent(new Event("input", { bubbles: true }));
          name.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
          await until(`${to} shows`, () => menu.textContent === to);
          press(inList("[data-chooser-page-close]"), "Close");
        },
        { from, to },
      );
    await chooseKind("comment");
    await switchTo("Others");
    await chooseKind("text");
    await switchTo("Figures");
    await typeValue("unfinished in Figures");
    await tabWhen((tab) =>
      tab.text.includes('comment.icontains("unfinished in Figures")'),
    );
    await switchTo("Others");
    await renameShownView("Others", "Renamed");
    await typeValue("unfinished in Others");
    const finished = await tabWhen((tab) =>
      tab.text.includes("unfinished in Others"),
    );
    expect(
      finished.text
        .split("  - type: ")
        .slice(1)
        .map((view) => [
          /(?<=^ {4}name: ).+$/m.exec(view)?.[0],
          /(?<=^ {8}- ).+$/m.exec(view)?.[0],
        ]),
    ).toEqual([
      ["Figures", 'comment.icontains("unfinished in Figures")'],
      ["Renamed", 'text.icontains("unfinished in Others")'],
    ]);
  }, 180000);

  it("shows a Query Block of its note's Item and saves a sort change into the block", async () => {
    const notePath = "literatures/SAKIMA22.md";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const original = await obRun(
      run.vaultId,
      async ({ app }, { notePath }) => {
        return await app.vault.read(app.vault.getFileByPath(notePath)!);
      },
      { notePath },
    );
    await using cleanup = new AsyncDisposableStack();
    const scratchFiles: string[] = [];
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout, notePath, original, scratchFiles }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          await app.vault.modify(app.vault.getFileByPath(notePath)!, original);
          for (const path of scratchFiles) {
            const file = app.vault.getFileByPath(path)!;
            if (file != null) await app.vault.delete(file);
          }
        },
        { layout, notePath, original, scratchFiles },
      );
    });

    interface Shown {
      file: string;
      mark: string | null;
      count: string | null;
      cards: string[];
      diagnostic: string | null;
      readOnly: string | null;
    }
    const shownWhen = (view: NoteQueryView, ready: (shown: Shown) => boolean) =>
      readQueryViewUntil(
        run.vaultId,
        async ({ app, page: pageHelpers }, { view }) => {
          const el = await pageHelpers.revealQueryView(view);
          return {
            file: (
              app.workspace.getMostRecentLeaf()!
                .view as import("obsidian").FileView
            ).file!.path,
            mark: el.dataset.e2eMark ?? null,
            count:
              el
                .querySelector<HTMLElement>("[data-query-count]")
                ?.getAttribute("data-query-count") ?? null,
            cards: [...el.querySelectorAll<HTMLElement>(".zt-annot-card")].map(
              (n) => n.getAttribute("data-zotero-annotation-key")!,
            ),
            diagnostic:
              el
                .querySelector<HTMLElement>("[data-query-diagnostic]")
                ?.getAttribute("data-query-diagnostic") ?? null,
            readOnly:
              el.querySelector("[data-query-read-only]") === null
                ? null
                : "read-only",
          };
        },
        { view },
        {
          ready,
          what: "Query View",
          tries: 120,
        },
      );

    const itemAnnotations = async (item: string, sort?: string) => {
      const report = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: {
            from: "annotations",
            filter: "item == this.item",
            "this-item": item,
            fields: "item.title",
            limit: "100",
            ...(sort === undefined ? {} : { sort }),
          },
        }),
      ) as ItemQueryReport;
      expect(report.ok).toBe(true);
      return report.rows!.map((row) => row.indexedKey);
    };
    const open = async (
      path: string,
      mode: "live" | "reading",
      target: QueryViewTarget = { block: 0 },
    ) => {
      await obRun(
        run.vaultId,
        async ({ app }, { path, isLive }) => {
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(app.vault.getFileByPath(path)!, {
            state: isLive
              ? { mode: "source", source: false }
              : { mode: "preview" },
          });
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { path, isLive: mode === "live" },
      );
      return revealQueryView(run.vaultId, path, target);
    };

    const own = await itemAnnotations("SAKIMA22");
    expect(own.length).toBeGreaterThan(1);
    const liveView = await open(notePath, "live");
    const live = await shownWhen(liveView, (shown) => Boolean(shown.count));
    expect(live).toMatchObject({
      file: notePath,
      count: String(own.length),
      cards: own,
      diagnostic: null,
      readOnly: null,
    });

    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }, { liveView }) => {
        const el = await pageHelpers.revealQueryView(liveView);
        el.dataset.e2eMark = "kept";
        await pageHelpers.openToolbarPopover(el, "sort");
      },
      { liveView },
    );
    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }, { liveView }) => {
        const { press } = pageHelpers;
        const el = await pageHelpers.revealQueryView(liveView);
        press(
          el.doc.querySelector<HTMLElement>(
            '[data-query-popover="sort"] [data-sort-add]',
          ),
          "Add sort",
        );
      },
      { liveView },
    );
    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }, { liveView }) => {
        const { pick, until } = pageHelpers;
        const el = await pageHelpers.revealQueryView(liveView);
        await pick(
          await until("the row of the new sort", () =>
            el.doc.querySelector<HTMLButtonElement>(
              '[data-query-popover="sort"] [data-sort-property]',
            ),
          ),
          "type",
          "Sort property",
        );
        await pick(
          await until("the focus on the direction of the new sort", () =>
            el.doc.activeElement?.matches(
              '[data-query-popover="sort"] [data-sort-direction]',
            )
              ? (el.doc.activeElement as HTMLSelectElement)
              : null,
          ),
          "DESC",
          "Sort direction",
        );
      },
      { liveView },
    );
    const written = original.replace(
      "    limit: 100\n```",
      "    limit: 100\n    sort:\n      - property: type\n        direction: DESC\n```",
    );
    expect(written).not.toBe(original);
    expect(
      await waitFor(
        async () =>
          (await obRun(
            run.vaultId,
            async ({ app }, { notePath }) => {
              return await app.vault.read(app.vault.getFileByPath(notePath)!);
            },
            { notePath },
          )) === written,
      ),
    ).toBe(true);
    const sorted = await itemAnnotations("SAKIMA22", "-type");
    const resorted = await shownWhen(
      liveView,
      (shown) => JSON.stringify(shown.cards) === JSON.stringify(sorted),
    );
    expect(resorted.mark).toBe("kept");

    const readingView = await open(notePath, "reading");
    await shownWhen(
      readingView,
      (shown) => JSON.stringify(shown.cards) === JSON.stringify(sorted),
    );
    const other = await itemAnnotations("RUGIER24", "-type");
    expect(other.length).toBeGreaterThan(0);
    await obRun(
      run.vaultId,
      async ({ app }, { notePath }) => {
        await app.fileManager.processFrontMatter(
          app.vault.getFileByPath(notePath)!,
          (fm: Record<string, unknown>) => {
            fm["zotero-key"] = "RUGIER24";
          },
        );
      },
      { notePath },
    );
    await shownWhen(
      readingView,
      (shown) => JSON.stringify(shown.cards) === JSON.stringify(other),
    );

    const embedPath = "Query block embed.md";
    scratchFiles.push(embedPath);
    await obRun(
      run.vaultId,
      async ({ app }, { notePath, written, embedPath }) => {
        await app.vault.modify(app.vault.getFileByPath(notePath)!, written);
        await app.vault.create(embedPath, "![[SAKIMA22#Sakima’s song]]\n");
      },
      { notePath, written, embedPath },
    );
    const sectionView = await open(embedPath, "reading", {
      embed: "SAKIMA22#Sakima’s song",
    });
    const embedded = await shownWhen(
      sectionView,
      (shown) => JSON.stringify(shown.cards) === JSON.stringify(sorted),
    );
    expect(embedded.readOnly).toBeNull();
    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }, { sectionView }) => {
        const el = await pageHelpers.revealQueryView(sectionView);
        await pageHelpers.openToolbarPopover(el, "sort");
      },
      { sectionView },
    );
    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }, { sectionView }) => {
        const el = await pageHelpers.revealQueryView(sectionView);
        const select = el.doc.querySelector<HTMLButtonElement>(
          '[data-query-popover="sort"] [data-sort-direction]',
        )!;
        select.value = "ASC";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      },
      { sectionView },
    );
    const fromEmbed = written.replace(
      "        direction: DESC\n```",
      "        direction: ASC\n```",
    );
    expect(fromEmbed).not.toBe(written);
    expect(
      await waitFor(
        async () =>
          (await obRun(
            run.vaultId,
            async ({ app }, { notePath }) => {
              return await app.vault.read(app.vault.getFileByPath(notePath)!);
            },
            { notePath },
          )) === fromEmbed,
      ),
    ).toBe(true);
    expect(
      await obRun(
        run.vaultId,
        async ({ app }, { embedPath }) => {
          return await app.vault
            .read(app.vault.getFileByPath(embedPath)!)
            .then(JSON.stringify);
        },
        { embedPath },
      ),
    ).toBe(JSON.stringify("![[SAKIMA22#Sakima’s song]]\n"));

    const plainPath = "Query block without key.md";
    scratchFiles.push(plainPath);
    await obRun(
      run.vaultId,
      async ({ app }, { plainPath, fileContent }) => {
        await app.vault.create(plainPath, fileContent);
      },
      {
        plainPath,
        fileContent:
          "# Without a key\n\n```zotquery\nviews:\n  - type: annotations\n    name: Mine\n    from: annotations\n    filters: item == this.item\n```\n",
      },
    );
    const plainView = await open(plainPath, "live");
    const unbound = await shownWhen(
      plainView,
      (shown) => shown.diagnostic !== null,
    );
    expect(unbound).toMatchObject({
      diagnostic: "unbound-context",
      cards: [],
    });
  }, 180000);

  it("saves a limit typed into a Query Block when its note leaves before the save delay, also when a line above moved the block", async () => {
    const notePath = "literatures/SAKIMA22.md";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const original = await obRun(
      run.vaultId,
      async ({ app }, { notePath }) => {
        return await app.vault.read(app.vault.getFileByPath(notePath)!);
      },
      { notePath },
    );
    expect(original).toContain("    limit: 100\n```");

    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout, notePath, original }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          await app.vault.modify(app.vault.getFileByPath(notePath)!, original);
        },
        { layout, notePath, original },
      );
    });
    const read = () =>
      obRun(
        run.vaultId,
        async ({ app }, { notePath }) => {
          return await app.vault.read(app.vault.getFileByPath(notePath)!);
        },
        { notePath },
      );

    const cases = [
      ["live", "close"],
      ["live", "switch"],
      ["reading", "close"],
      ["reading", "move"],
    ] as const;
    const outcomes: { mode: string; leave: string; preserved: boolean }[] = [];
    for (const [index, [mode, leave]] of cases.entries()) {
      const limit = String(3 + index);
      await obRun(
        run.vaultId,
        async ({ app }, { layout, notePath, original }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          await app.vault.modify(app.vault.getFileByPath(notePath)!, original);
        },
        { layout, notePath, original },
      );
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { notePath, isLive }) => {
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(app.vault.getFileByPath(notePath)!, {
            state: isLive
              ? { mode: "source", source: false }
              : { mode: "preview" },
          });
          app.workspace.setActiveLeaf(leaf, { focus: true });
          pageHelpers.scratch.zotlitE2EBlockLeaf = leaf;
        },
        { notePath, isLive: mode === "live" },
      );
      const block = await revealQueryView(run.vaultId, notePath, {
        block: 0,
      });
      await readQueryViewUntil(
        run.vaultId,
        async ({ page: pageHelpers }, { hookNames }) => {
          return (
            (
              await pageHelpers.revealQueryView(hookNames)
            ).querySelector<HTMLElement>("[data-query-count]") != null
          );
        },
        { hookNames: block },
        { ready: (counted) => counted, what: "Query Block count", tries: 120 },
      );
      await obRun(
        run.vaultId,
        async (
          { app, page: pageHelpers },
          { block, limit, closeOnLeave, notePath },
        ) => {
          const { press, until } = pageHelpers;
          const leaf = pageHelpers.scratch.zotlitE2EBlockLeaf;
          const el = await pageHelpers.revealQueryView(block);
          press(
            el.querySelector<HTMLElement>("[data-query-results]"),
            "Results",
          );
          const input = await until("limit field", () =>
            el.doc.querySelector<HTMLInputElement>(
              "[data-query-results-popup] [data-query-limit]",
            )!,
          );
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )!.set!.call(input, limit);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          if (closeOnLeave === "move") {
            const file = app.vault.getFileByPath(notePath)!;
            await app.vault.modify(
              file,
              `Inserted above.\n${await app.vault.read(file)}`,
            );
            leaf!.detach();
          } else if (closeOnLeave === "close") {
            leaf!.detach();
          } else {
            await leaf!.openFile(
              app.vault.getMarkdownFiles().find((f) => f.path !== notePath)!,
            );
          }
          delete pageHelpers.scratch.zotlitE2EBlockLeaf;
        },
        { block, limit, closeOnLeave: leave, notePath },
      );
      const saved = original.replace(
        "    limit: 100\n```",
        `    limit: ${limit}\n\`\`\``,
      );
      const expected = leave === "move" ? `Inserted above.\n${saved}` : saved;
      await waitFor(async () => (await read()) === expected);
      outcomes.push({ mode, leave, preserved: (await read()) === expected });
    }
    expect(outcomes).toEqual(
      cases.map(([mode, leave]) => ({ mode, leave, preserved: true })),
    );
  }, 180000);

  it("sorts a Query Block right after a property of its note is typed in, and the note keeps both changes", async () => {
    const path = "Query block below a property.md";
    const note = ({ project = "Memory", sort = "" } = {}) =>
      `---\nproject: ${project}\n---\nAbove.\n\n${queryBlock({ limit: 2, more: sort })}\nBelow.\n`;
    await using _ = await openScratchNote(path, note());
    await walk.sees(run.vaultId, { sel: blockRow }, 30_000);

    await walk.click(run.vaultId, {
      sel: `${activeLeaf} [data-property-key="project"] .metadata-input-longtext`,
    });
    await walk.press(run.vaultId, "End");
    await walk.type(run.vaultId, " and learning");
    // The press saves the property. Obsidian draws the moved block again only after the release, so the sort always comes before that.
    await obRun(
      run.vaultId,
      async ({ app, page }, { header, typed }) => {
        const { contentEl, editor } = app.workspace.getMostRecentLeaf()!
          .view as import("obsidian").MarkdownView;
        const title = contentEl.querySelector<HTMLElement>(header)!;
        title.scrollIntoView({ block: "center" });
        await page
          .trusted(title.win)
          .hold(title, () =>
            page.until("the property in the text of the note", () =>
              editor.getValue().includes(typed),
            ),
          );
      },
      {
        header: '.block-language-zotquery th[data-query-column="title"]',
        typed: "Memory and learning",
      },
    );

    await fileBecomes(
      path,
      note({
        project: "Memory and learning",
        sort: sortedByTitle,
      }),
    );
  }, 180000);

  it("saves the unsaved search of a Query Block into that block, and into no other block", async () => {
    await using cleanup = new AsyncDisposableStack();
    await wideWindow(cleanup);
    const block = `${activeLeaf} .block-language-zotquery`;
    const searchField = `${block} [data-query-search] [role="searchbox"]`;
    const blockStillDrawing = `${block}:not(:has([data-query-table-row="item"], [data-query-diagnostic]))`;
    const typeSearch = async (nth: number, text: string) => {
      const button = { sel: `${block} [data-query-toolbar="search"]`, nth };
      await walk.sees(run.vaultId, button, 30_000);
      await walk.gone(run.vaultId, { sel: blockStillDrawing }, 30_000);
      await walk.click(run.vaultId, button);
      await walk.sees(run.vaultId, { sel: `${searchField}:focus` });
      await walk.type(run.vaultId, text);
    };
    const saveSearch = async () => {
      await walk.click(run.vaultId, { sel: searchField });
      await walk.press(run.vaultId, "Enter");
    };
    const blockHeader = `${block} th[data-query-column="title"]`;
    const sortLowerBlock = () =>
      walk.click(run.vaultId, { sel: blockHeader, last: true });

    {
      const path = "Query blocks below a table.md";
      const blocks = (more = "") =>
        `${queryBlock({ limit: 2 })}\nBetween.\n\n${queryBlock({ limit: 3, more })}`;
      await using _ = await openScratchNote(
        path,
        `| Topic | Status |\n| ----- | ------ |\n| Recall | read |\n\n${blocks()}`,
      );
      await typeSearch(1, "data");
      await walk.click(run.vaultId, {
        sel: `${activeLeaf} .cm-table-widget td`,
      });
      await walk.type(run.vaultId, "Later ");
      await saveSearch();
      const text = await fileBecomes(path, {
        end: blocks("    search: data\n"),
      });
      expect(text).toContain("Later ");
    }

    {
      const path = "Query block that cannot run.md";
      const text = queryBlock({
        limit: 2,
        more: '    filters:\n      and:\n        - nope("x")\n',
      });
      await using _ = await openScratchNote(path, `Above.\n\n${text}`);
      await typeSearch(0, "data");
      await walk.sees(run.vaultId, {
        sel: block,
        textIncludes: run.m.query_view_failed(),
      });
      await walk.press(run.vaultId, "Enter");
      await walk.sees(run.vaultId, {
        sel: `${block} [data-search-note]`,
        textIncludes: run.m.query_view_search_unsaved_problem(),
      });
      await walk.press(run.vaultId, "Escape");
      await fileBecomes(path, `Above.\n\n${text}`);
    }

    const equal = queryBlock({ limit: 2 });
    const sorted = queryBlock({ limit: 2, more: sortedByTitle });
    const equalBlocks = `Above.\n\n${equal}\nBelow.\n\n${equal}`;
    const select = (from: number, to = from) =>
      obRun(
        run.vaultId,
        ({ app }, { from, to }) => {
          const { editor } = app.workspace.getMostRecentLeaf()!
            .view as import("obsidian").MarkdownView;
          editor.focus();
          editor.setSelection(editor.offsetToPos(from), editor.offsetToPos(to));
        },
        { from, to },
      );
    const deleteUpper = async () => {
      const from = "Above.\n\n".length;
      await select(from, from + equal.length);
      await walk.press(run.vaultId, "Delete");
    };

    {
      const path = "Query block opened as text.md";
      await using _ = await openScratchNote(path, equalBlocks);
      await typeSearch(0, "data");
      await walk.click(run.vaultId, {
        sel: `${activeLeaf} .cm-preview-code-block .edit-block-button`,
      });
      // The click on the field makes Obsidian draw the blocks again a moment later. One callback sends both, so that Enter comes before that.
      await obRun(
        run.vaultId,
        async ({ page }, { searchField }) => {
          const field = [
            ...document.querySelectorAll<HTMLElement>(searchField),
          ].find((el) => el.isShown())!;
          const input = page.trusted(field.win);
          await input.click(field);
          await input.key("Enter");
        },
        { searchField },
      );
      await walk.sees(run.vaultId, { sel: blockHeader, nth: 1 });
      await sortLowerBlock();
      await fileBecomes(path, `Above.\n\n${equal}\nBelow.\n\n${sorted}`);
    }

    {
      const path = "Query block deleted in its pane.md";
      await using _ = await openScratchNote(path, equalBlocks);
      await typeSearch(0, "data");
      await deleteUpper();
      await saveSearch();
      await sortLowerBlock();
      await fileBecomes(path, `Above.\n\n\nBelow.\n\n${sorted}`);
    }

    {
      const path = "Query block edited in another tab.md";
      const lower = (limit: number) => `Below.\n\n${queryBlock({ limit })}`;
      await using _ = await openScratchNote(
        path,
        `Above.\n\n${equal}\n${lower(3)}`,
      );
      await showTab(path, "second", "in Reading view");
      await typeSearch(1, "data");
      await showTab(path, "first");
      await deleteUpper();
      const edited = `Above.\n\n\n${lower(3)}`;
      await select(edited.indexOf("limit: 3") + "limit: 3".length);
      await walk.type(run.vaultId, "0");
      await showTab(path, "second");
      await limitBecomes(block, 30);
      await walk.gone(run.vaultId, { sel: searchField });
      await fileBecomes(path, `Above.\n\n\n${lower(30)}`);
    }
  }, 240000);

  it("saves every letter in the picked view of a Query Block as its heading embed redraws", async () => {
    await using cleanup = new AsyncDisposableStack();
    await wideWindow(cleanup);
    const view = (name: string, more = "") =>
      `  - type: annotations\n    name: ${name}\n    from: annotations\n    limit: 2\n${more}`;
    const note = (second: string) =>
      `Above.\n\n\`\`\`zotquery\nviews:\n${view("Alpha")}${second}\`\`\`\n`;
    const menu = `${activeLeaf} .block-language-zotquery [data-query-view-menu]`;
    const filter = `${activeLeaf} .block-language-zotquery [data-query-toolbar="filter"]`;
    const list = "[data-query-view-list]";
    const condition =
      '[data-query-popover="filter"] [data-filter-section="view"] [data-condition-row]';
    const value = {
      within: condition,
      sel: "input",
      name: run.m.workbench_filter_value(),
    };
    const comment = (text: string) =>
      `    filters:\n      and:\n        - comment.icontains("${text}")\n`;
    const startCommentInBeta = async () => {
      await walk.sees(run.vaultId, { sel: menu }, 30_000);
      await walk.click(run.vaultId, { sel: menu });
      await walk.click(run.vaultId, {
        sel: `${list} [data-query-view-row="Beta"]`,
      });
      await walk.click(run.vaultId, { sel: filter });
      await walk.click(run.vaultId, { sel: `${condition} [role="combobox"]` });
      await walk.click(run.vaultId, {
        sel: '[role="option"][data-value="comment"]',
      });
    };

    for (const gap of [120, 35, 850]) {
      const source = `Query block in a heading ${gap}.md`;
      const underHead = (more = "") =>
        `# Head\n\n${note(view("Beta", more))}\n# Next\n\n${queryBlock({ limit: 2 })}`;
      await using _source = await openScratchNote(source, underHead());
      await using _host = await openScratchNote(
        "Filter in a heading embed.md",
        `Host.\n\n![[${source}#Head]]\n`,
      );
      await showReadingView();
      await startCommentInBeta();
      await walk.click(run.vaultId, value);
      await obRun(
        run.vaultId,
        async ({ page }, { gap }) => {
          for (const key of "abc") {
            if (key !== "a")
              await page.observeFor(gap, "The filter keeps focus between keys");
            page.input.sendKey(key, { char: true, win: window });
          }
          await page.observeFor(
            250,
            "Check the caret before committing the filter",
          );
        },
        { gap },
      );
      await obRunUntil(
        run.vaultId,
        () => {
          const field = document.activeElement;
          return (
            field instanceof HTMLInputElement &&
            field.value === "abc" &&
            field.selectionStart === 3 &&
            field.selectionEnd === 3
          );
        },
        {},
        { ready: Boolean, what: "the caret after abc in the focused filter" },
      );
      await walk.press(run.vaultId, "Enter");
      await fileBecomes(source, underHead(comment("abc")));
      await walk.sees(run.vaultId, value);
      await walk.sees(run.vaultId, { sel: menu, text: "Beta" });
      await walk.press(run.vaultId, "Escape");
    }
  }, 180000);

  it("sorts no other Query Block when the block that an embed of one heading shows has just changed in another pane", async () => {
    await using cleanup = new AsyncDisposableStack();
    await wideWindow(cleanup);
    const path = "Equal query blocks under two headings.md";
    const note = (upper: string) =>
      `Intro.\n\n# Head\n\n${upper}\n# Next\n\n${queryBlock({ limit: 2 })}\nEnd.\n`;
    const original = note(queryBlock({ limit: 2 }));
    await using _ = await openScratchNote(path, original);
    await using _host = await openScratchNote(
      "Embed of one heading.md",
      `Host.\n\n![[${path}#Head]]\n\nEnd.\n`,
    );
    const embed = ".markdown-embed .block-language-zotquery";
    await walk.sees(
      run.vaultId,
      { sel: `${embed} tr[data-query-table-row="item"]` },
      30_000,
    );
    await showTab(path, "second");
    const edited = note(queryBlock({ limit: 25 }));
    await typeThenSort(embed, {
      at: original.indexOf("limit: 2") + "limit: 2".length,
      typed: "5",
      edited,
    });
    await fileBecomes(path, edited);

    await limitBecomes(embed, 25);
    await walk.click(run.vaultId, {
      sel: `${embed} th[data-query-column="title"]`,
    });
    await fileBecomes(
      path,
      note(queryBlock({ limit: 25, more: sortedByTitle })),
    );

    const equalPath = "Equal query blocks and a block id.md";
    const equal = queryBlock({ limit: 2 });
    const withId = (lower: string) => `Above.\n\n${equal}\n${lower}\n^low\n`;
    await using _equal = await openScratchNote(equalPath, withId(equal));
    await using _byId = await openScratchNote(
      "Embed of one block id.md",
      `Host.\n\n![[${equalPath}#^low]]\n\nEnd.\n`,
    );
    const byId = `${activeLeaf} ${embed}`;
    await walk.sees(
      run.vaultId,
      { sel: `${byId} tr[data-query-table-row="item"]` },
      30_000,
    );
    await walk.click(run.vaultId, {
      sel: `${byId} th[data-query-column="title"]`,
    });
    await fileBecomes(
      equalPath,
      withId(queryBlock({ limit: 2, more: sortedByTitle })),
    );
  }, 240000);

  it("sorts the Query Block that a canvas card of one heading shows, and no equal one, also right after an edit in the note", async () => {
    await using cleanup = new AsyncDisposableStack();
    await wideWindow(cleanup);
    const path = "Two headings with equal query blocks.md";
    const canvasPath = "Card of one heading.canvas";
    const note = (upper: string, limit: number, text = "Text.") =>
      `# Head\n\n${text}\n\n${upper}\n# Next\n\nText.\n\n${queryBlock({ limit })}\n`;
    await using _ = await openScratchNote(
      path,
      note(queryBlock({ limit: 2 }), 2),
    );
    await obRun(
      run.vaultId,
      async ({ app }, { path, canvasPath }) => {
        const card = {
          id: "card",
          type: "file",
          file: path,
          subpath: "#Head",
          x: 0,
          y: 0,
          width: 700,
          height: 600,
        };
        const leaf = app.workspace.getLeaf("split");
        await leaf.openFile(
          await app.vault.create(
            canvasPath,
            JSON.stringify({ nodes: [card], edges: [] }),
          ),
        );
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path, canvasPath },
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { canvasPath }) => {
          for (const leaf of app.workspace.getLeavesOfType("canvas"))
            leaf.detach();
          await app.vault.delete(app.vault.getFileByPath(canvasPath)!);
        },
        { canvasPath },
      ),
    );
    const block = ".canvas-node .block-language-zotquery";
    const header = `${block} th[data-query-column="title"]`;
    await walk.sees(
      run.vaultId,
      { sel: `${block} tr[data-query-table-row="item"]` },
      30_000,
    );
    await walk.click(run.vaultId, { sel: ".canvas-node-content-blocker" });

    await showTab(path, "first");
    await walk.click(run.vaultId, { sel: header });
    await fileBecomes(
      path,
      note(queryBlock({ limit: 2, more: sortedByTitle }), 2),
    );

    const equal = note(queryBlock({ limit: 3 }), 3);
    await writeNote(path, equal);
    await limitBecomes(block, 3);
    await showTab(path, "first");
    await typeThenPress(header, {
      at: equal.indexOf("limit: 3") + "limit: 3".length,
      typed: "5",
    });
    await limitBecomes(block, 35);
    await fileBecomes(path, note(queryBlock({ limit: 35 }), 3));

    await walk.click(run.vaultId, { sel: header });
    await fileBecomes(
      path,
      note(queryBlock({ limit: 35, more: sortedByTitle }), 3),
    );

    await showTab(path, "first");
    await typeThenPress(header, { at: "# Head\n\n".length, typed: "5" });
    const descending = sortedByTitle.replace("ASC", "DESC");
    await fileBecomes(
      path,
      note(queryBlock({ limit: 35, more: descending }), 3, "5Text."),
    );

    await writeNote(path, equal);
    await limitBecomes(block, 3);
    await walk.doubleClick(run.vaultId, { sel: ".canvas-node p" });
    // The editor of a card is in a frame, where a walk finds nothing. The click outside of the card comes in the callback that types, so that it comes before the save delay.
    await obRun(run.vaultId, async ({ page }) => {
      const frame = await page.until("the editor of the card", () =>
        document.querySelector<HTMLIFrameElement>(".canvas-node iframe"),
      );
      const button = await page.until("the Results button of the card", () =>
        frame.contentDocument?.querySelector<HTMLElement>(
          "[data-query-results]",
        ),
      );
      const input = page.trusted(window);
      const scale = frame.getBoundingClientRect().width / frame.offsetWidth;
      const { left, top, width, height } = button.getBoundingClientRect();
      await input.click(frame, {
        x: (left + width / 2) * scale,
        y: (top + height / 2) * scale,
      });
      const field = await page.until("the limit field", () =>
        document.querySelector<HTMLInputElement>(
          "[data-query-results-popup] [data-query-limit]",
        ),
      );
      field.focus();
      field.select();
      page.input.sendKey("7", { char: true, win: window });
      await page.until("the typed limit", () => field.value === "7");
      const canvas = document.querySelector<HTMLElement>(".canvas-wrapper")!;
      await input.click(canvas, { x: 20, y: canvas.clientHeight / 2 });
    });
    await fileBecomes(path, note(queryBlock({ limit: 7 }), 3));
  }, 180000);

  it("sorts the Query Block that a page preview of one heading shows, and no equal one, also after an edit in the note", async () => {
    await using cleanup = new AsyncDisposableStack();
    await wideWindow(cleanup);
    const path = "Equal query blocks for a page preview.md";
    const note = (limit: number, lower = queryBlock({ limit })) =>
      `# Head\n\n${queryBlock({ limit })}\n# Next\n\n${lower}\n`;
    await using _ = await openScratchNote(path, note(2));
    await using _host = await openScratchNote(
      "Link to one heading.md",
      `Host.\n\n[[${path}#Next|the lower block]]\n`,
    );
    await showReadingView();
    await showTab(path, "second");
    const preview = ".hover-popover .block-language-zotquery";
    const header = { sel: `${preview} th[data-query-column="title"]` };
    await walk.hover(run.vaultId, {
      sel: ".markdown-reading-view a.internal-link",
    });
    await walk.sees(
      run.vaultId,
      { sel: `${preview} tr[data-query-table-row="item"]` },
      30_000,
    );
    await walk.click(run.vaultId, header);
    await fileBecomes(
      path,
      note(2, queryBlock({ limit: 2, more: sortedByTitle })),
    );

    const equal = note(3);
    await writeNote(path, equal);
    await limitBecomes(preview, 3);
    const edited = note(3, queryBlock({ limit: 35 }));
    await typeThenSort(preview, {
      at: equal.lastIndexOf("limit: 3") + "limit: 3".length,
      typed: "5",
      edited,
    });
    await limitBecomes(preview, 35);
    await fileBecomes(path, edited);
    await walk.click(run.vaultId, header);
    await fileBecomes(
      path,
      note(3, queryBlock({ limit: 35, more: sortedByTitle })),
    );
  }, 180000);

  it("keeps a Query Block of a list in the list after a sort", async () => {
    const path = "Query block in a list.md";
    const note = (more = "") =>
      `- First\n- ${queryBlock({ limit: 2, more }).trimEnd().replaceAll("\n", "\n  ")}\n- Last\n`;
    await using _ = await openScratchNote(path, note());
    await walk.sees(run.vaultId, { sel: blockRow }, 30_000);
    await walk.click(run.vaultId, {
      sel: `${activeLeaf} .block-language-zotquery th[data-query-column="title"]`,
    });
    await fileBecomes(path, note(sortedByTitle));
  }, 180000);

  it("leaves the note as it is, and tells that it saves nothing, after a new limit in a Query Block of a callout in Reading view", async () => {
    const path = "Query block in a callout.md";
    const text = `> [!note]\n${queryBlock({ limit: 2 }).replaceAll(/^(?=.)/gm, "> ")}\nBelow.\n`;
    await using _ = await openScratchNote(path, text);
    await showReadingView();
    const sel = `${activeLeaf} .markdown-reading-view .block-language-zotquery`;
    await walk.sees(
      run.vaultId,
      { sel: `${sel} tr[data-query-table-row="item"]` },
      30_000,
    );
    await walk.click(run.vaultId, { sel: `${sel} [data-query-results]` });
    await walk.fill(
      run.vaultId,
      { sel: "[data-query-results-popup] [data-query-limit]" },
      "3",
    );
    await obRunUntil(
      run.vaultId,
      (_, { sel }) =>
        document
          .querySelector<QueryViewElement>(sel)!
          .zotlitQueryView!.state.getState().saveFailed,
      { sel },
      {
        ready: (saveFailed) => saveFailed,
        what: "the view to tell that it did not save the limit",
      },
    );
    await fileBecomes(path, text);
  }, 180000);

  it("isolates focus, keys and drags inside a Query File embed and Query Block", async () => {
    const notePath = "query-files/Query note interaction.md";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => JSON.stringify(app.workspace.getLayout()),
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout, notePath }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          const file = app.vault.getFileByPath(notePath)!;
          if (file != null) await app.vault.delete(file);
        },
        { layout, notePath },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app }, { notePath, text }) => {
        const file = await app.vault.create(notePath, text);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file, { state: { mode: "source", source: false } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      {
        notePath,
        text: `---\nzotero-key: ${annotationItem.key}\n---\n![[Lab annotations.zotquery#This item]]\n\n\`\`\`zotquery\nviews:\n  - type: annotations\n    name: This item\n    from: annotations\n    filters: item == this.item\n\`\`\`\n`,
      },
    );
    const embed = await revealQueryView(run.vaultId, notePath, {
      embed: "Lab annotations.zotquery#This item",
    });
    const block = await revealQueryView(run.vaultId, notePath, { block: 0 });
    const result: unknown = JSON.parse(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { embed, block, notePath }) => {
          const leaf = app.workspace
            .getLeavesOfType("markdown")
            .find(
              (candidate) =>
                (candidate.view as import("obsidian").FileView).file?.path ===
                notePath,
            )!;
          const editor =
            leaf.view.containerEl.querySelector<HTMLElement>(".cm-content")!;
          const keymap = app.keymap;
          // oxlint-disable-next-line typescript/unbound-method -- the original method is restored after the focused host probe
          const push = keymap.pushScope;
          // oxlint-disable-next-line typescript/unbound-method -- the original method is restored after the focused host probe
          const pop = keymap.popScope;
          let pushes = 0;
          let pops = 0;
          keymap.pushScope = function (scope) {
            pushes++;
            return Reflect.apply(push, this, [scope]);
          };
          keymap.popScope = function (scope) {
            pops++;
            return Reflect.apply(pop, this, [scope]);
          };
          try {
            const views = [
              await pageHelpers.revealQueryView(embed),
              await pageHelpers.revealQueryView(block),
            ];
            const checked = [];
            for (const el of views) {
              await el.zotlitQueryView!.settled;
              const control = el.querySelector<HTMLButtonElement>("button")!;
              const field = el.createEl("input", { type: "text" });
              let dragged = 0;
              el.parentElement!.addEventListener("dragstart", () => dragged++);
              el.createEl("a", { attr: { draggable: "true" } }).dispatchEvent(
                new DragEvent("dragstart", { bubbles: true }),
              );
              editor.focus();
              const before = { pushes, pops };
              control.focus();
              const focused = el.ownerDocument.activeElement === control;
              editor.focus();
              const afterControl = { pushes, pops };
              field.focus();
              const afterField = { pushes, pops };
              editor.focus();
              checked.push({
                interactive: el.classList.contains("interactive-child"),
                dragged,
                focused,
                pushed: afterControl.pushes === before.pushes + 1,
                popped: afterControl.pops === before.pops + 1,
                textFieldStayedOff:
                  afterField.pushes === afterControl.pushes &&
                  afterField.pops === afterControl.pops,
              });
            }
            editor.focus();
            views.at(-1)!.querySelector<HTMLButtonElement>("button")!.focus();
            const beforeModal = pops;
            const modalContainer = activeDocument.body.createDiv({
              cls: "modal-container",
            });
            const modal = modalContainer.createEl("input");
            modal.focus();
            const modalReleased = pops === beforeModal + 1;
            modalContainer.remove();
            editor.focus();
            views.at(-1)!.querySelector<HTMLButtonElement>("button")!.focus();
            const beforeUnload = pops;
            leaf.detach();
            const unloadReleased = await pageHelpers
              .until(
                "Query note scope leaves on unload",
                () => pops > beforeUnload,
                1000,
              )
              .then(() => true)
              .catch(() => false);
            return JSON.stringify({
              checked,
              modalReleased,
              unloadReleased,
            });
          } finally {
            keymap.pushScope = push;
            keymap.popScope = pop;
          }
        },
        { embed, block, notePath },
      ),
    );
    expect(result).toEqual({
      checked: ["embed", "block"].map(() => ({
        interactive: true,
        dragged: 0,
        focused: true,
        pushed: true,
        popped: true,
        textFieldStayedOff: true,
      })),
      modalReleased: true,
      unloadReleased: true,
    });
  }, 120000);

  it("adds, renames and sets a default view of a Query File from the view menu, and the file keeps them", async () => {
    const path = "query-files/Reading annotations.zotquery";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const original = await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        return await app.vault.read(app.vault.getFileByPath(path)!);
      },
      { path },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { path, original, layout }) => {
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          await app.vault.modify(app.vault.getFileByPath(path)!, original);
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { path, original, layout },
      );
    });

    const shown = (view: string) =>
      obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const view = app.workspace.getMostRecentLeaf()!.view;
          if (view.getViewType() !== "zotlit-query-file") return "none";
          await (
            view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
          ).query.settled;
          const el = (view as import("obsidian").ItemView).contentEl;
          const cards =
            el.querySelectorAll<HTMLElement>(".zt-annot-card").length;
          return `${
            el.querySelector<HTMLElement>("[data-query-view-menu]")?.textContent
          }:${cards > 0}`;
        },
        undefined,
        {
          ready: (value) => value === `${view}:true`,
          what: "the Query File view menu label with annotation cards rendered",
        },
      );

    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const old = app.workspace.getLeavesOfType("zotlit-query-file");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        for (const other of old) other.detach();
      },
      { path },
    );
    await shown("All annotations");
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>("[data-query-view-menu]"),
          "View menu",
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return [
          ...(
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.doc.querySelectorAll<HTMLElement>(
            "[data-query-view-list] [data-query-view-row]",
          ),
        ].map((n) => n.getAttribute("data-query-view-row"));
      },
      undefined,
      {
        ready: (value) =>
          isDeepStrictEqual(value, ["All annotations", "Figures"]),
        what: "the Query File view menu rows to list All annotations and Figures",
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }, { inputText }) => {
        const input = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl.doc.querySelector<HTMLInputElement>(
          "[data-query-view-list] input",
        )!;
        input.value = inputText;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      { inputText: "fig" },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return [
          ...(
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.doc.querySelectorAll<HTMLElement>(
            "[data-query-view-list] [data-query-view-row]",
          ),
        ].map((n) => n.getAttribute("data-query-view-row"));
      },
      undefined,
      {
        ready: (value) => isDeepStrictEqual(value, ["Figures"]),
        what: "the Query File view menu rows to list only Figures",
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }, { inputText }) => {
        const input = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl.doc.querySelector<HTMLInputElement>(
          "[data-query-view-list] input",
        )!;
        input.value = inputText;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      { inputText: "" },
    );

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.doc.querySelector<HTMLElement>(
            '[data-query-view-action="add"]',
          ),
          "Add view",
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.querySelector<HTMLInputElement>(
            "[data-query-view-list] [data-chooser-page] [data-query-view-name]",
          ) != null
        );
      },
      undefined,
      { what: "the view name input in the Query File view chooser to open" },
    );
    expect(
      await obRun(
        run.vaultId,
        async (_context) => {
          return JSON.stringify(
            [
              ...activeDocument.querySelectorAll<HTMLOptionElement>(
                "[data-query-view-list] [data-chooser-page] [data-query-view-layout] option",
              ),
            ].map((n) => n.value),
          );
        },
        undefined,
      ),
    ).toBe(JSON.stringify(["annotations", "list", "cards"]));
    await obRun(
      run.vaultId,
      async (_context) => {
        const input = activeDocument.querySelector<HTMLInputElement>(
          "[data-query-view-list] [data-chooser-page] [data-query-view-name]",
        )!;
        input.value = "Methods";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      },
      undefined,
    );
    await shown("Methods");

    expect(
      await obRun(
        run.vaultId,
        async ({ app }) => {
          return [
            ...(
              app.workspace.getMostRecentLeaf()!
                .view as import("obsidian").ItemView
            ).contentEl.querySelectorAll<HTMLElement>(
              ".zt-annot-page-chip > span",
            ),
          ].length;
        },
        undefined,
      ),
    ).toBeGreaterThan(0);
    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }) => {
        const { press } = pageHelpers;
        const page = activeDocument.querySelector<HTMLElement>(
          "[data-query-view-list] [data-chooser-page]",
        )!;
        press(
          page.querySelector<HTMLElement>(
            '[data-query-view-option="showPage"] [role="switch"]',
          ),
          "Show page",
        );
        press(
          page.querySelector<HTMLElement>("[data-chooser-page-close]"),
          "Close",
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return [
          ...(
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelectorAll<HTMLElement>(".zt-annot-page-chip"),
        ]
          .map((n) => n.textContent)
          .filter(Boolean);
      },
      undefined,
      {
        ready: (value) => isDeepStrictEqual(value, []),
        what: "the page chips on the Query File annotation cards to clear",
      },
    );

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>("[data-query-view-menu]"),
          "View menu",
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return [
          ...(
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.doc.querySelectorAll<HTMLElement>(
            "[data-query-view-list] [data-query-view-row]",
          ),
        ].map((n) => n.getAttribute("data-query-view-row"));
      },
      undefined,
      {
        ready: (value) =>
          isDeepStrictEqual(value, ["All annotations", "Figures", "Methods"]),
        what: "the Query File view menu rows to list All annotations, Figures and Methods",
      },
    );
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { press, until } = pageHelpers;
        const row = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl.doc.querySelector<HTMLElement>(
          '[data-query-view-row="Methods"]',
        )!;
        row.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 200,
            clientY: 200,
          }),
        );
        const page = await until("Configure view of Methods", () =>
          activeDocument
            .querySelector<HTMLElement>(
              '[data-query-view-list] [data-query-configure-view="Methods"]',
            )
            ?.closest<HTMLElement>("[data-chooser-page]"),
        );
        press(
          page.querySelector<HTMLElement>("[data-chooser-page-menu]"),
          "More options",
        );
        const item = await until("Default view", () =>
          activeDocument.querySelector<HTMLElement>(
            '[role="menu"] [data-chooser-page-menu-item="default"]',
          )!,
        );
        press(item, "Default view");
        press(
          page.querySelector<HTMLElement>("[data-chooser-page-close]"),
          "Close",
        );
      },
      undefined,
    );

    await obRunUntil(
      run.vaultId,
      async ({ app }, { path }) => {
        return await app.vault
          .read(app.vault.getFileByPath(path)!)
          .then(
            (t) =>
              t.indexOf("name: Methods") > -1 &&
              t.indexOf("name: Methods") < t.indexOf("name: All annotations") &&
              t.includes("showPage: false"),
          );
      },
      { path },
      {
        what: "the saved Query File to order the Methods view first with showPage false",
      },
    );

    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const old = app.workspace.getLeavesOfType("zotlit-query-file");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        for (const other of old) other.detach();
      },
      { path },
    );
    await shown("Methods");
    expect(
      await obRun(
        run.vaultId,
        async ({ app }) => {
          return (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelectorAll<HTMLElement>(
            ".zt-annot-page-chip > span",
          ).length;
        },
        undefined,
      ),
    ).toBe(0);
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>("[data-query-view-menu]"),
          "View menu",
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return [
          ...(
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.doc.querySelectorAll<HTMLElement>(
            "[data-query-view-list] [data-query-view-row]",
          ),
        ].map((n) => n.getAttribute("data-query-view-row"));
      },
      undefined,
      {
        ready: (value) =>
          isDeepStrictEqual(value, ["Methods", "All annotations", "Figures"]),
        what: "the Query File view menu rows to list Methods first",
      },
    );

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.doc.querySelector<HTMLElement>(
            '[data-query-view-list] [data-query-view-configure="Figures"]',
          ),
          "Configure Figures",
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return activeDocument.querySelector<HTMLInputElement>(
          "[data-query-view-list] [data-chooser-page] [data-query-view-name]",
        )?.value;
      },
      undefined,
      {
        ready: (value) => value === "Figures",
        what: "the view name input in the Query File view chooser to show Figures",
      },
    );
    await shown("Methods");
    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }) => {
        const { press } = pageHelpers;
        press(
          activeDocument.querySelector<HTMLElement>(
            "[data-query-view-list] [data-chooser-page] [data-chooser-page-close]",
          ),
          "Close",
        );
      },
      undefined,
    );
  }, 180000);

  it("switches a Query File view to List and to Cards, and shows the same rows under the same groups", async () => {
    const path = "query-files/Reading annotations.zotquery";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const original = await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        return await app.vault.read(app.vault.getFileByPath(path)!);
      },
      { path },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { path, original, layout }) => {
          pageHelpers.closePopovers(activeDocument);
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          await app.vault.modify(app.vault.getFileByPath(path)!, original);
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { path, original, layout },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path },
    );

    interface Tab {
      layout: string;
      cards: string[];
      rows: string[];
      headings: string[];
      markers: string | null;
      text: string;
    }
    const tabWhen = async (ready: (tab: Tab) => boolean): Promise<Tab> => {
      let tab: Tab | null = null;
      const settled = await waitFor(async () => {
        tab = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }) => {
              const view = app.workspace.getMostRecentLeaf()!.view;
              if (view.getViewType() !== "zotlit-query-file") return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const el = (view as import("obsidian").ItemView).contentEl;
              return JSON.stringify({
                layout:
                  el
                    .querySelector<HTMLElement>("[data-query-layout]")
                    ?.getAttribute("data-query-layout") ?? "annotations",
                cards: [
                  ...el.querySelectorAll<HTMLElement>(".zt-annot-card"),
                ].map((n) => n.getAttribute("data-zotero-annotation-key")!),
                rows: [
                  ...el.querySelectorAll<HTMLElement>("[data-query-row]"),
                ].map((n) => n.getAttribute("data-query-row")),
                headings: [
                  ...el.querySelectorAll<HTMLElement>("[data-query-group]"),
                ].map((n) => n.textContent),
                markers:
                  el
                    .querySelector<HTMLElement>("[data-query-markers]")
                    ?.getAttribute("data-query-markers") ?? null,
                text: await app.vault.read(
                  (view as import("obsidian").FileView).file!,
                ),
              });
            },
            undefined,
          ),
        ) as Tab | null;
        return tab !== null && ready(tab);
      }, 120);
      if (!settled) throw new Error(`Query File tab: ${JSON.stringify(tab)}`);
      return tab!;
    };
    const pickLayout = (type: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { type }) => {
          const { until } = pageHelpers;
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          if (
            activeDocument.querySelector<HTMLElement>(
              "[data-query-view-list] [data-chooser-page]",
            ) == null
          )
            el.querySelector<HTMLElement>(
              "[data-query-view-menu]",
            )!.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: 200,
                clientY: 200,
              }),
            );
          const select = await until("Configure view opens", () =>
            activeDocument.querySelector<HTMLSelectElement>(
              "[data-query-view-list] [data-chooser-page] [data-query-view-layout]",
            )!,
          );
          select.value = type;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          return String(true);
        },
        { type },
      );

    const annotations = await tabWhen((tab) => tab.cards.length > 0);
    expect(annotations.layout).toBe("annotations");
    expect(annotations.headings.length).toBeGreaterThan(1);

    await pickLayout("list");
    const list = await tabWhen((tab) => tab.layout === "list");
    expect(list).toMatchObject({
      cards: [],
      rows: annotations.cards,
      headings: annotations.headings,
      markers: "bullet",
    });

    await obRun(
      run.vaultId,
      async (_context) => {
        const select = activeDocument.querySelector<HTMLSelectElement>(
          '[data-query-view-list] [data-chooser-page] [data-query-view-option="markers"]',
        )!;
        select.value = "number";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      },
      undefined,
    );
    const numbered = await tabWhen(
      (tab) => tab.markers === "number" && tab.text.includes("markers: number"),
    );
    expect(numbered.rows).toEqual(annotations.cards);

    await pickLayout("cards");
    const cards = await tabWhen(
      (tab) => tab.layout === "cards" && tab.text.includes("type: cards"),
    );
    expect(cards).toMatchObject({
      cards: [],
      rows: annotations.cards,
      headings: annotations.headings,
    });
    expect(cards.text).toContain(
      "groupBy:\n      property: item.indexedKey\n      direction: ASC\n",
    );
    expect(cards.text).toContain("limit: 100\n");
  }, 180000);

  it("finds the same Items in the shown rows of the Table, List and Cards, and Cards name and show properties as the Table does", async () => {
    const path = "query-files/Items in three layouts.zotquery";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { path, layout }) => {
          pageHelpers.closePopovers(activeDocument);
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          const file = app.vault.getFileByPath(path)!;
          if (file != null) await app.vault.delete(file);
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { path, layout },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app }, { path, fileContent }) => {
        const file = await app.vault.create(path, fileContent);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      {
        path,
        fileContent:
          "views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n      - itemType\n      - date\n      - publicationTitle\n    limit: 100\n",
      },
    );

    interface Tab {
      layout: string;
      rows: { key: string; cells: string[] }[];
      labels: string[];
    }
    const tabWhen = async (ready: (tab: Tab) => boolean): Promise<Tab> => {
      let tab: Tab | null = null;
      const settled = await waitFor(async () => {
        tab = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }) => {
              const view = app.workspace.getMostRecentLeaf()!.view;
              if (view.getViewType() !== "zotlit-query-file") return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const el = (view as import("obsidian").ItemView).contentEl;
              const layout =
                el
                  .querySelector<HTMLElement>("[data-query-layout]")
                  ?.getAttribute("data-query-layout") ??
                (el.querySelector<HTMLElement>("[data-query-table]") != null
                  ? "table"
                  : "annotations");
              const rows =
                layout === "table"
                  ? [
                      ...el.querySelectorAll<HTMLTableRowElement>(
                        'tr[data-query-table-row="item"]',
                      ),
                    ].map((n) => ({
                      key: n.getAttribute("data-query-key"),
                      cells: [...n.querySelectorAll<HTMLElement>("td")]
                        .slice(1)
                        .map((c) => c.textContent),
                    }))
                  : [
                      ...el.querySelectorAll<HTMLElement>("[data-query-row]"),
                    ].map((n) => ({
                      key: n.getAttribute("data-query-row"),
                      cells:
                        layout === "cards"
                          ? [...n.children].map((part, at) =>
                              at === 0
                                ? part.textContent
                                : part.children[1]?.textContent,
                            )
                          : [n.textContent],
                    }));
              const labels =
                layout === "table"
                  ? [
                      ...el.querySelectorAll<HTMLTableCellElement>(
                        "th[data-query-column]",
                      ),
                    ].map((n) => n.textContent)
                  : [
                      ...(el.querySelector<HTMLElement>("[data-query-row]")
                        ?.children ?? []),
                    ]
                      .slice(1)
                      .map((part) => part.children[0]?.textContent);
              return JSON.stringify({ layout, rows, labels });
            },
            undefined,
          ),
        ) as Tab | null;
        return tab !== null && ready(tab);
      }, 120);
      if (!settled) throw new Error(`Query File tab: ${JSON.stringify(tab)}`);
      return tab!;
    };
    const pickLayout = (type: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { type }) => {
          const { press, until } = pageHelpers;
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          el.querySelector<HTMLElement>(
            "[data-query-view-menu]",
          )!.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: 200,
              clientY: 200,
            }),
          );
          await until("Configure view opens", () =>
            activeDocument.querySelector<HTMLSelectElement>(
              "[data-query-view-list] [data-chooser-page] [data-query-view-layout]",
            )!,
          );
          const page = activeDocument.querySelector<HTMLElement>(
            "[data-query-view-list] [data-chooser-page]",
          )!;
          const select = page.querySelector<HTMLSelectElement>(
            "[data-query-view-layout]",
          )!;
          select.value = type;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          press(
            page.querySelector<HTMLElement>("[data-chooser-page-close]"),
            "Close",
          );
          return String(true);
        },
        { type },
      );
    const search = (text: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { text }) => {
          const { press, until } = pageHelpers;
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          if (el.querySelector<HTMLInputElement>("[data-query-find]") == null) {
            press(
              el.querySelector<HTMLElement>("[data-query-results]"),
              "Results",
            );
            press(
              await until("Find in these results", () =>
                activeDocument.querySelector<HTMLElement>(
                  "[data-query-find-open]",
                ),
              ),
              "Find in these results",
            );
            await until("find field", () =>
              el.querySelector<HTMLInputElement>("[data-query-find]"),
            );
          }
          const input =
            el.querySelector<HTMLInputElement>("[data-query-find]")!;
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )!.set!.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return String(true);
        },
        { text },
      );

    const table = await tabWhen(
      (tab) => tab.layout === "table" && tab.rows.length > 0,
    );
    const total = table.rows.length;
    const found: Record<string, string[]> = {};
    for (const type of ["table", "list", "cards"]) {
      if (type !== "table") {
        await search("");
        await pickLayout(type);
        await tabWhen(
          (tab) => tab.layout === type && tab.rows.length === total,
        );
      }
      await search("journal article");
      const hits = await tabWhen(
        (tab) =>
          tab.layout === type && tab.rows.length > 0 && tab.rows.length < total,
      );
      found[type] = hits.rows.map((row) => row.key).toSorted();
      await search("journalarticle");
      await tabWhen((tab) => tab.layout === type && tab.rows.length === 0);
    }
    expect(found.list).toEqual(found.table);
    expect(found.cards).toEqual(found.table);

    await search("");
    const cards = await tabWhen(
      (tab) => tab.layout === "cards" && tab.rows.length === total,
    );
    expect(table.labels.slice(0, 2)).toEqual(["Title", "Item Type"]);
    expect(cards.labels).toEqual(table.labels.slice(1));
    const cells = new Map(table.rows.map((row) => [row.key, row.cells]));
    for (const card of cards.rows)
      expect(card.cells).toEqual(cells.get(card.key)!.slice(0, 4));

    await pickLayout("table");
    await tabWhen((tab) => tab.layout === "table" && tab.rows.length === total);
    const hidden = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }) => {
        const { press, until } = pageHelpers;
        const view = app.workspace.getMostRecentLeaf()!.view;
        const el = (view as import("obsidian").ItemView).contentEl;
        press(
          el.querySelector<HTMLElement>("[data-query-properties]"),
          "Properties",
        );
        const popup = () =>
          activeDocument.querySelector<HTMLElement>(
            "[data-query-properties-popup]",
          )!;
        const selected = () => [
          ...popup().querySelectorAll<HTMLElement>(
            '[data-query-property][aria-selected="true"]',
          ),
        ];
        await until(
          "Properties popover opens",
          () => popup()?.isConnected && selected().length > 0,
        );
        press(
          popup().querySelector<HTMLElement>(
            '[data-query-properties-action="hide-all"]',
          ),
          "Hide all",
        );
        await until("Hide all clears the ticks", () => selected().length === 0);
        const ticks = selected().length;
        pageHelpers.closePopovers(popup().ownerDocument);
        await until(
          "Table drops the columns",
          () =>
            el.querySelector<HTMLTableCellElement>("th[data-query-column]") ==
            null,
        );
        await (
          view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        return {
          header: [
            ...el.querySelectorAll<HTMLTableCellElement>(
              "[data-query-table] thead th",
            ),
          ].map((n) => n.getAttribute("data-query-column")),
          rows: el.querySelectorAll<HTMLTableRowElement>(
            'tr[data-query-table-row="item"]',
          ).length,
          ticks,
        };
      },
      undefined,
    );
    expect(hidden).toEqual({
      header: [null],
      rows: total,
      ticks: 0,
    });
    await pickLayout("cards");
    const empty = await tabWhen(
      (tab) => tab.layout === "cards" && tab.rows.length === total,
    );
    expect(empty.labels).toEqual([]);
    expect(empty.rows.every((row) => row.cells.length === 0)).toBe(true);
  }, 180000);

  it("groups a Query File by colour in a Manual order, hides a colour, names another, and keeps it on reopen", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const path = "query-files/By colour.zotquery";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout, path }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          const file = app.vault.getFileByPath(path)!;
          if (file != null) await app.vault.delete(file);
        },
        { layout, path },
      );
    });

    await obRun(
      run.vaultId,
      async ({ app }, { path, fileContent }) => {
        await app.vault.create(path, fileContent);
      },
      {
        path,
        fileContent:
          "views:\n  - type: annotations\n    name: Colours\n    from: annotations\n    limit: 100\n",
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const file = app.vault.getFileByPath(path)!;
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path },
    );

    interface Tab {
      count: string | null;
      headings: string[];
      order: [string, boolean][];
    }
    const tabWhen = async (ready: (tab: Tab) => boolean): Promise<Tab> => {
      let tab: Tab | null = null;
      const settled = await waitFor(async () => {
        tab = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }, { filePath }) => {
              const view = app.workspace.getMostRecentLeaf()!.view;
              if (
                view.getViewType() !== "zotlit-query-file" ||
                (view as import("obsidian").FileView).file?.path !== filePath
              )
                return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const el = (view as import("obsidian").ItemView).contentEl;
              return JSON.stringify({
                count:
                  el
                    .querySelector<HTMLElement>("[data-query-count]")
                    ?.getAttribute("data-query-count") ?? null,
                headings: [
                  ...el.querySelectorAll<HTMLElement>("[data-query-group]"),
                ].map((n) => n.textContent),
                order: [
                  ...el.doc.querySelectorAll<HTMLElement>("[data-group-row]"),
                ].map((n) => [
                  n.getAttribute("data-group-row"),
                  n.querySelector<HTMLInputElement>("input")!.checked,
                ]),
              });
            },
            { filePath: path },
          ),
        ) as Tab | null;
        return tab !== null && ready(tab);
      }, 120);
      if (!settled) throw new Error(`Query File tab: ${JSON.stringify(tab)}`);
      return tab!;
    };
    const choose = (selector: string, value: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { selector, value }) => {
          const { pick } = pageHelpers;
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          const popover = await pageHelpers.openToolbarPopover(el, "group");
          await pick(
            popover.querySelector<HTMLButtonElement | HTMLSelectElement>(
              `${selector}`,
            ),
            value,
            selector,
          );
          return String(true);
        },
        { selector, value },
      );

    await tabWhen((tab) => Boolean(tab.count));
    const report = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:query", {
        args: { from: "annotations", fields: "colorName", limit: "100" },
      }),
    ) as ItemQueryReport;
    expect(report.ok).toBe(true);
    const colours = [
      ...new Set(report.rows!.map((row) => String(row.values.colorName))),
    ];
    expect(colours.length).toBeGreaterThan(1);

    await choose("[data-group-property]", "colorName");
    const grouped = await tabWhen(
      (tab) => tab.headings.length === colours.length,
    );
    expect(grouped.headings).toEqual(
      grouped.headings.toSorted((a, b) => a.localeCompare(b, "en")),
    );
    await choose("[data-group-direction]", "MANUAL");
    const manual = await tabWhen((tab) => tab.order.length > 0);
    expect(manual.order.map(([colour]) => colour).toSorted()).toEqual(
      colours.toSorted(),
    );
    expect(manual.order.every(([, ticked]) => ticked)).toBe(true);

    const [hidden, ...shown] = manual.order.map(([colour]) => colour);
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { hidden }) => {
        const { press } = pageHelpers;
        const el = (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "group");
        press(
          popover.querySelector<HTMLInputElement>(
            `[data-group-row=${hidden}] input`,
          ),
          `group row ${hidden}`,
        );
        await pageHelpers.closeToolbarPopover(el, "group");
      },
      { hidden },
    );
    const after = await tabWhen((tab) => tab.headings.length === shown.length);
    const expectedCount = report.rows!.filter(
      (row) => row.values.colorName !== hidden,
    ).length;
    expect(after.count).toBe(String(expectedCount));

    const named = shown[0]!;
    const nameField = (typed: string | null) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { named, typed }) => {
          const { press, until } = pageHelpers;
          const el = (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl;
          const popover = await pageHelpers.openToolbarPopover(el, "group");
          press(
            await until("group names", () =>
              popover.querySelector<HTMLElement>(
                "[data-group-names] > button[aria-expanded=false]",
              ),
            ),
            "group names",
          );
          const input = await until("group name field", () =>
            popover.querySelector<HTMLInputElement>(
              `[data-group-name="${named}"]`,
            ),
          );
          const shown = input.value;
          if (typed !== null) {
            input.focus();
            input.value = typed;
            input.dispatchEvent(new InputEvent("input", { bubbles: true }));
          }
          await pageHelpers.closeToolbarPopover(el, "group");
          return shown;
        },
        { named, typed },
      );
    expect(await nameField("Key point")).toBe("");
    const typedName = await tabWhen((tab) =>
      tab.headings.includes("Key point"),
    );
    expect(typedName.headings).toEqual([
      "Key point",
      ...after.headings.slice(1),
    ]);
    expect(typedName.count).toBe(after.count);

    const changedByHand = await waitFor(
      () =>
        obRun(
          run.vaultId,
          async ({ app }, { path }) => {
            const file = app.vault.getFileByPath(path)!;
            const text = await app.vault.process(file, (text) =>
              text.replace("Key point", "Main claim"),
            );
            return text.includes("Main claim");
          },
          { path },
        ),
      30,
    );
    expect(changedByHand).toBe(true);
    const withName = await tabWhen((tab) =>
      tab.headings.includes("Main claim"),
    );
    expect(await nameField(null)).toBe("Main claim");

    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.workspace.getMostRecentLeaf()!.detach();
      },
      undefined,
    );
    const shownOrder = `    groupOrder:\n${shown.map((colour) => `      - ${colour}`).join("\n")}`;
    let text = "";
    await waitFor(async () => {
      text = await obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          return await app.vault.read(app.vault.getFileByPath(path)!);
        },
        { path },
      );
      return text.includes(shownOrder) && text.includes("groupNames");
    }, 30);
    expect(text).toContain(
      "    groupBy:\n      property: colorName\n      direction: ASC\n",
    );
    expect(text).toContain(shownOrder);
    expect(text).toContain(`    groupNames:\n      ${named}: Main claim\n`);
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const file = app.vault.getFileByPath(path)!;
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path },
    );
    const reopened = await tabWhen((tab) => Boolean(tab.count));
    expect(reopened.headings).toEqual(withName.headings);
    expect(reopened.count).toBe(after.count);
  }, 180000);

  it("steps the Card Selection through the cards a grouped Query File draws: past a collapsed group, and to each place of a card under two tags", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const colourPath = "query-files/Step by colour.zotquery";
    const tagPath = "query-files/Step by tag.zotquery";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout, filePaths }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          for (const path of filePaths) {
            const file = app.vault.getFileByPath(path)!;
            if (file != null) await app.vault.delete(file);
          }
        },
        { layout, filePaths: [colourPath, tagPath] },
      );
    });

    interface Shown {
      cards: { key: string; place: string }[];
      headings: { key: string; collapsed: boolean }[];
    }
    const open = async (
      path: string,
      text: string,
      ready: (shown: Shown) => boolean,
    ): Promise<Shown> => {
      await obRun(
        run.vaultId,
        async ({ app }, { path, text }) => {
          const file = await app.vault.create(path, text);
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { path, text },
      );
      return shownWhen(path, ready);
    };
    const shownWhen = async (
      path: string,
      ready: (shown: Shown) => boolean,
    ): Promise<Shown> => {
      let shown: Shown | null = null;
      const settled = await waitFor(async () => {
        shown = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }, { filePath }) => {
              const view = app.workspace.getMostRecentLeaf()!.view;
              if (
                view.getViewType() !== "zotlit-query-file" ||
                (view as import("obsidian").FileView).file?.path !== filePath
              )
                return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const grid = (
                view as import("obsidian").ItemView
              ).contentEl.querySelector<HTMLElement>('[role="grid"]')!;
              return JSON.stringify({
                cards: [
                  ...(grid?.querySelectorAll<HTMLElement>(".zt-annot-card") ??
                    []),
                ].map((n) => ({
                  key: n.getAttribute("data-zotero-annotation-key"),
                  place: n.getAttribute("data-card-place"),
                })),
                headings: [
                  ...(grid?.querySelectorAll<HTMLElement>(
                    "[data-query-group]",
                  ) ?? []),
                ].map((n) => ({
                  key: n.getAttribute("data-query-group"),
                  collapsed: n.hasAttribute("data-collapsed"),
                })),
              });
            },
            { filePath: path },
          ),
        ) as Shown;
        return shown !== null && ready(shown);
      }, 120);
      if (!settled) throw new Error(`Query File tab: ${JSON.stringify(shown)}`);
      return shown!;
    };

    interface Selection {
      focus: string | null;
      selected: string[];
      drawn: boolean;
      active: string | null;
    }
    const selection = async () =>
      (await obRun(
        run.vaultId,
        async ({ app }) => {
          const view = app.workspace.getMostRecentLeaf()!.view;
          const sel = (
            view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
          ).query.layout.store.getState().cardSelection;
          const el = (view as import("obsidian").ItemView).contentEl;
          const at = [
            ...el.querySelectorAll<HTMLElement>(".zt-annot-card"),
          ].find((n) => n.getAttribute("data-card-place") === sel.focus);
          return {
            focus: sel.focus,
            selected: sel.selected,
            drawn:
              !!at && at.checkVisibility() && at.hasAttribute("data-selected"),
            active:
              el.ownerDocument.activeElement
                ?.closest?.(".zt-annot-card")
                ?.getAttribute("data-card-place") ?? null,
          };
        },
        undefined,
      )) as Selection;
    const clickAt = (place: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { place }) => {
          const { press } = pageHelpers;
          const card = [
            ...(
              app.workspace.getMostRecentLeaf()!
                .view as import("obsidian").ItemView
            ).contentEl.querySelectorAll<HTMLElement>(".zt-annot-card"),
          ].find((n) => n.getAttribute("data-card-place") === place);
          press(card, `card ${place}`);
          card!.focus();
          return String(true);
        },
        { place },
      );
    const press = async (
      key: "ArrowDown" | "ArrowUp" | "Delete" | "Escape" | "a" | "c",
      modifier: "" | "Shift" | "Mod" = "",
    ) =>
      (await obRun(
        run.vaultId,
        async ({ app }, { entryKey, modifier: pressed }) => {
          const modifier =
            pressed === "Mod"
              ? process.platform === "darwin"
                ? "Meta"
                : "Ctrl"
              : pressed;
          const view = app.workspace.getMostRecentLeaf()!.view;
          const el = (view as import("obsidian").ItemView).contentEl;
          const active = el.ownerDocument.activeElement;
          const target =
            active && el.contains(active)
              ? active
              : el.querySelector<HTMLElement>('[role="grid"]')!;
          const event = new KeyboardEvent("keydown", {
            key: entryKey,
            code: entryKey,
            ctrlKey: modifier === "Ctrl",
            metaKey: modifier === "Meta",
            shiftKey: modifier === "Shift",
            bubbles: true,
            cancelable: true,
          });
          Object.defineProperty(event, "target", { value: target });
          return String(
            (
              view.scope as import("obsidian").Scope & {
                handleKey(
                  event: KeyboardEvent,
                  key: { modifiers: string; key: string; vkey: string },
                ): boolean;
              }
            ).handleKey(event, {
              modifiers: modifier,
              key: entryKey,
              vkey:
                entryKey.length === 1
                  ? `Key${entryKey.toUpperCase()}`
                  : entryKey,
            }) === false,
          );
        },
        { entryKey: key, modifier },
      )) === "true";
    const on = (place: string, key: string): Selection => ({
      focus: place,
      selected: [key],
      drawn: true,
      active: place,
    });

    const colours = await open(
      colourPath,
      "views:\n  - type: annotations\n    name: Colours\n    from: annotations\n    limit: 100\n    groupBy:\n      property: colorName\n      direction: ASC\n",
      (shown) => shown.headings.length > 2 && shown.cards.length > 3,
    );
    await clickAt(colours.cards[0]!.place);
    expect(await press("a", "Mod")).toBe(true);
    expect((await selection()).selected).toEqual([
      ...new Set(colours.cards.map((card) => card.key)),
    ]);
    expect(await press("Escape")).toBe(true);
    expect((await selection()).selected).toEqual([]);
    const [first, second, third] = colours.headings;
    const inGroup = (shown: Shown, group: string) =>
      shown.cards.filter((card) => card.place.startsWith(`${group}\n`));
    const secondCards = inGroup(colours, second!.key);
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { secondKey }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>(
            `[data-query-group=${secondKey}] button`,
          ),
          "group heading",
        );
      },
      { secondKey: second!.key },
    );
    const folded = await shownWhen(
      colourPath,
      (shown) =>
        shown.headings.find((heading) => heading.key === second!.key)!
          .collapsed,
    );
    const lastOfFirst = inGroup(folded, first!.key).at(-1)!;
    const firstOfThird = inGroup(folded, third!.key)[0]!;
    await clickAt(lastOfFirst.place);
    expect(await press("ArrowDown")).toBe(true);
    expect(await selection()).toEqual(on(firstOfThird.place, firstOfThird.key));
    expect(await press("ArrowUp")).toBe(true);
    expect(await selection()).toEqual(on(lastOfFirst.place, lastOfFirst.key));

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { secondKey }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>(
            `[data-query-group=${secondKey}] button`,
          ),
          "group heading",
        );
      },
      { secondKey: second!.key },
    );
    await shownWhen(colourPath, (shown) =>
      shown.cards.some((card) => card.place === secondCards[0]!.place),
    );
    await clickAt(secondCards[0]!.place);
    expect((await selection()).selected).toEqual([secondCards[0]!.key]);
    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { secondKey }) => {
        const { press } = pageHelpers;
        press(
          (
            app.workspace.getMostRecentLeaf()!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>(
            `[data-query-group=${secondKey}] button`,
          ),
          "group heading",
        );
      },
      { secondKey: second!.key },
    );
    await shownWhen(
      colourPath,
      (shown) =>
        shown.headings.find((heading) => heading.key === second!.key)!
          .collapsed,
    );
    expect((await selection()).selected).toEqual([]);
    expect(await press("Delete")).toBe(false);

    const tags = await open(
      tagPath,
      "views:\n  - type: annotations\n    name: Tags\n    from: annotations\n    limit: 100\n    groupBy:\n      property: tags[]\n      direction: ASC\n",
      (shown) =>
        shown.headings.length > 1 &&
        shown.cards.some(
          (card, index) =>
            shown.cards.findIndex((other) => other.key === card.key) < index,
        ),
    );
    const twice = tags.cards.findIndex(
      (card, index) =>
        index < tags.cards.length - 1 &&
        tags.cards.findIndex((other) => other.key === card.key) < index,
    );
    expect(twice).toBeGreaterThan(0);
    const [before, at, after] = tags.cards.slice(twice - 1, twice + 2);
    await clickAt(at!.place);
    expect(await press("ArrowDown")).toBe(true);
    expect(await selection()).toEqual(on(after!.place, after!.key));
    expect(await press("ArrowUp")).toBe(true);
    expect(await selection()).toEqual(on(at!.place, at!.key));
    expect(await press("ArrowUp")).toBe(true);
    expect(await selection()).toEqual(on(before!.place, before!.key));

    await clickAt(before!.place);
    expect(await press("ArrowDown", "Shift")).toBe(true);
    expect(await press("ArrowDown", "Shift")).toBe(true);
    const range = [...new Set([before!.key, at!.key, after!.key])];
    expect((await selection()).selected).toEqual(range);
    expect((await selection()).active).toBe(after!.place);
    const selectedText = await obRun(
      run.vaultId,
      ({ app }, { keys }) => {
        const view = app.workspace.getMostRecentLeaf()!
          .view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
        const annotations =
          view.query.layout.store.getState().annotations ?? [];
        const text = keys.flatMap((key) => {
          const record = annotations.find((row) => row.key === key);
          return record?.text || record?.comment
            ? [{ text: record.text, comment: record.comment }]
            : [];
        });
        window.__ztMemoryClipboard!.writeText(
          "before copying the selected cards",
        );
        return text;
      },
      { keys: range },
    );
    const copyExpected = selectedText
      .map((row) => markupToPlainText(row.text || row.comment || ""))
      .join("\n\n");
    expect(copyExpected).not.toBe("");
    expect(await press("c", "Mod")).toBe(true);
    await obRunUntil(
      run.vaultId,
      () => window.__ztMemoryClipboard!.readText(),
      undefined,
      {
        what: "the selected Annotation text in the clipboard",
        ready: (value) => value === copyExpected,
      },
    );

    await clickAt(tags.cards[0]!.place);
    const walk = [tags.cards[0]!.place];
    while (await press("ArrowDown")) walk.push((await selection()).focus!);
    expect(walk).toEqual(tags.cards.map((card) => card.place));
  }, 300000);

  it("embeds a Query File in two notes, and a change in one embed saves the file, updates the other and keeps a change of another program", async () => {
    const queryPath = "query-files/Lab annotations.zotquery";
    const labNote = `literatures/${annotationItem.literatureNoteName ?? annotationItem.key}.md`;
    const overview = "query-files/Lab overview.md";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const original = await obRun(
      run.vaultId,
      async ({ app }, { queryPath }) => {
        return await app.vault.read(app.vault.getFileByPath(queryPath)!);
      },
      { queryPath },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout, queryPath, original }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          await app.vault.modify(app.vault.getFileByPath(queryPath)!, original);
        },
        { layout, queryPath, original },
      );
    });
    await wideWindow(cleanup);

    await obRun(
      run.vaultId,
      async ({ app }, { labNote, overview, queryPath }) => {
        const open = async (
          path: string,
          state?: { mode: string; source?: boolean },
        ) => {
          const leaf = app.workspace.getLeaf("split");
          await leaf.setViewState({
            type: state ? "markdown" : "zotlit-query-file",
            state: { file: path, ...state },
            active: true,
          });
        };
        await open(labNote, { mode: "preview" });
        await open(overview, { mode: "source", source: false });
        await open(queryPath);
      },
      { labNote, overview, queryPath },
    );

    const labEmbed = await revealQueryView(run.vaultId, labNote, {
      embed: "Lab annotations.zotquery#This item",
    });
    const overviewEmbed = await revealQueryView(run.vaultId, overview, {
      embed: "Lab annotations.zotquery",
    });

    interface Pane {
      view: string | null;
      count: string | null;
      cards: string[];
      interactive?: boolean;
    }
    type Panes = Record<string, Pane[]> & { tab?: Pane };
    const panesWhen = (ready: (panes: Panes) => boolean) =>
      readQueryViewUntil(
        run.vaultId,
        async (
          { app, page: pageHelpers },
          { labNote, labEmbed, overview, overviewEmbed },
        ) => {
          const out: Record<string, Pane[]> = {};
          let tab: Pane | undefined;
          const show = async (
            el: HTMLElement,
            query: import("@zotlit/query-views/obsidian/query-view/view.tsx").QueryView,
          ) => {
            await query.settled;
            return {
              view:
                el.querySelector<HTMLElement>("[data-query-view-menu]")
                  ?.textContent ?? null,
              count:
                el
                  .querySelector<HTMLElement>("[data-query-count]")
                  ?.getAttribute("data-query-count") ?? null,
              cards: [
                ...el.querySelectorAll<HTMLElement>(".zt-annot-card"),
              ].map((n) => n.getAttribute("data-zotero-annotation-key")!),
            };
          };
          for (const [path, el] of [
            [labNote, await pageHelpers.revealQueryView(labEmbed)],
            [overview, await pageHelpers.revealQueryView(overviewEmbed)],
          ] as const)
            out[path] = [
              {
                ...(await show(el, el.zotlitQueryView!)),
                interactive: el.classList.contains("interactive-child"),
              },
            ];
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            tab = await show(
              (leaf.view as import("obsidian").ItemView).contentEl,
              (
                leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query,
            );
          return Object.assign(out, { tab });
        },
        { labNote, labEmbed, overview, overviewEmbed },
        {
          ready,
          what: "Query File panes",
          tries: 120,
        },
      );
    const queryRows = async (filter: string | null, thisItem?: string) => {
      const report = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: {
            from: "annotations",
            fields: "item.title",
            limit: "100",
            ...(filter === null ? {} : { filter }),
            ...(thisItem === undefined ? {} : { "this-item": thisItem }),
          },
        }),
      ) as ItemQueryReport;
      expect(report.ok).toBe(true);
      return report.rows!;
    };
    const queryKeys = async (filter: string | null, thisItem?: string) =>
      (await queryRows(filter, thisItem)).map((row) => row.indexedKey);

    const mine = await queryKeys("item == this.item", annotationItem.key);
    const all = byItem(await queryRows(null)).cards;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.length).toBeLessThan(all.length);
    const before = await panesWhen(
      (panes) =>
        panes[labNote]?.[0]?.count != null &&
        panes[overview]?.[0]?.count != null &&
        panes.tab?.count != null,
    );
    expect(before[labNote]).toEqual([
      {
        view: "This item",
        count: String(mine.length),
        cards: mine,
        interactive: true,
      },
    ]);
    expect(before[overview]).toEqual([
      {
        view: "All annotations",
        count: String(all.length),
        cards: all,
        interactive: true,
      },
    ]);

    const figure = 'tags.contains("figure")';
    await obRun(
      run.vaultId,
      async (
        { page: pageHelpers },
        { labEmbed, conditionKindLabel, filterValueLabel },
      ) => {
        const { press, until, pick } = pageHelpers;
        const el = await pageHelpers.revealQueryView(labEmbed);
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const all = () =>
          popover.querySelector<HTMLElement>(
            '[data-filter-section="all"] [data-condition-row]',
          )!;
        const set = (
          control: HTMLInputElement | HTMLSelectElement,
          value: string,
        ) => {
          control.value = value;
          control.dispatchEvent(new Event("input", { bubbles: true }));
        };
        const fold = popover.querySelector<HTMLDetailsElement>(
          '[data-filter-section="all"] details',
        )!;
        if (!fold.open)
          press(
            fold.querySelector<HTMLElement>("summary"),
            "All views heading",
          );
        await until("placeholder row", all);
        await pick(
          all().querySelector<HTMLButtonElement>(
            `button[aria-label="${conditionKindLabel}"]`,
          ),
          "tags",
          "Condition type",
        );
        set(
          await until("tag value field", () =>
            [...all().querySelectorAll<HTMLInputElement>("input")].find(
              (input) =>
                input.ownerDocument.getElementById(
                  input.getAttribute("aria-labelledby") ?? "",
                )?.textContent === filterValueLabel,
            )!,
          ),
          "figure",
        );
        await pageHelpers.closeToolbarPopover(el, "filter");
      },
      {
        labEmbed,
        conditionKindLabel: run.m.workbench_match_condition_kind(),
        filterValueLabel: run.m.workbench_filter_value(),
      },
    );
    const figures = byItem(await queryRows(figure)).cards;
    const myFigures = await queryKeys(
      `(${figure}) && (item == this.item)`,
      annotationItem.key,
    );
    expect(figures.length).toBeLessThan(all.length);
    const after = await panesWhen(
      (panes) =>
        panes[overview]?.[0]?.count === String(figures.length) &&
        panes.tab?.count === String(figures.length) &&
        panes[labNote]?.[0]?.cards.length === myFigures.length,
    );
    expect(
      await obRun(
        run.vaultId,
        async ({ app }, { queryPath }) => {
          return await app.vault.read(app.vault.getFileByPath(queryPath)!);
        },
        { queryPath },
      ),
    ).toMatch(/^filters:\n {2}and:\n {4}- tags\.contains\("figure"\)$/m);
    expect(after[overview]![0]!.cards).toEqual(figures);
    expect(after.tab!.cards).toEqual(figures);
    expect(after[labNote]![0]!.cards).toEqual(myFigures);

    const results = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { labEmbed, overviewEmbed }) => {
        const { press, until } = pageHelpers;
        const out = [];
        for (const view of [
          async () => await pageHelpers.revealQueryView(labEmbed),
          async () => await pageHelpers.revealQueryView(overviewEmbed),
          ...app.workspace
            .getLeavesOfType("zotlit-query-file")
            .map(
              (l) => () => (l.view as import("obsidian").ItemView).contentEl,
            ),
        ]) {
          const el = await view();
          press(
            el.querySelector<HTMLElement>("[data-query-results]"),
            "Results",
          );
          out.push(
            await until(
              "Results opens",
              () =>
                el.doc.querySelector<HTMLElement>("[data-query-results-popup]")
                  ?.isConnected,
              1000,
            ).catch(() => false),
          );
          pageHelpers.closePopovers(el.doc);
        }
        return out;
      },
      { labEmbed, overviewEmbed },
    );
    expect(results).toEqual([true, true, true]);

    const limitLabels = await obRun(
      run.vaultId,
      async ({ page: pageHelpers }, { labEmbed, overviewEmbed }) => {
        const { press, until } = pageHelpers;
        const out = [];
        for (const embed of [labEmbed, overviewEmbed]) {
          const el = await pageHelpers.revealQueryView(embed);
          press(
            el.querySelector<HTMLElement>("[data-query-results]"),
            "Results",
          );
          const popup = await until("Results opens", () =>
            el.doc.querySelector<HTMLElement>("[data-query-results-popup]"),
          );
          const field = await until("limit field", () =>
            popup.querySelector<HTMLInputElement>("[data-query-limit]"),
          );
          const label = popup.querySelector<HTMLLabelElement>("label")!;
          field.blur();
          const blurred = el.doc.activeElement !== field;
          press(label, "limit label");
          await until(
            "label focuses the limit field",
            () => el.doc.activeElement === field,
          );
          out.push({
            blurred,
            sameId: label.htmlFor === field.id,
            unique:
              el.doc.querySelectorAll(`#${CSS.escape(field.id)}`).length === 1,
          });
          pageHelpers.closePopovers(el.doc);
        }
        return out;
      },
      { labEmbed, overviewEmbed },
    );
    expect(limitLabels).toEqual([
      { blurred: true, sameId: true, unique: true },
      { blurred: true, sameId: true, unique: true },
    ]);

    const written = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { queryPath, overviewEmbed }) => {
        const { adapter } = app.vault;
        const query = (await pageHelpers.revealQueryView(overviewEmbed))
          .zotlitQueryView!;
        await adapter.write(
          queryPath,
          `properties:\n  comment:\n    displayName: Remark\n${await adapter.read(queryPath)}`,
        );
        await pageHelpers.until(
          "the embed to show the change of another program",
          () => query.document.text?.includes("displayName: Remark"),
        );
        query.document.editView({ limit: 50 });
        await query.flush();
        return adapter.read(queryPath);
      },
      { queryPath, overviewEmbed },
    );
    expect(
      written,
      "an edit in the embed beside the open tab keeps the change of another program",
    ).toContain("displayName: Remark");
    expect(written).toContain("limit: 50");

    const selection = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { overview, overviewEmbed }) => {
        const leaf = app.workspace
          .getLeavesOfType("markdown")
          .find(
            (l) =>
              (l.view as import("obsidian").FileView).file!.path === overview,
          );
        app.workspace.setActiveLeaf(leaf!, { focus: true });
        const cm = (leaf!.view as import("obsidian").MarkdownView).editor.cm;
        cm.dispatch({ selection: { anchor: 0 } });
        const target = (
          await pageHelpers.revealQueryView(overviewEmbed)
        ).querySelector<HTMLElement>("[role=toolbar]")!;
        const rect = target.getBoundingClientRect();
        const init = {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
          button: 0,
          detail: 1,
        };
        target.dispatchEvent(new MouseEvent("mousedown", init));
        target.dispatchEvent(new MouseEvent("mouseup", init));
        target.dispatchEvent(new MouseEvent("click", init));
        await pageHelpers.observeFor(
          400,
          "a click on the Query View toolbar leaves the editor selection where it was",
        );

        const { from, to } = cm.state.selection.main;
        return { from, to };
      },
      { overview, overviewEmbed },
    );
    expect(selection).toEqual({ from: 0, to: 0 });

    const popover = JSON.parse(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { labNote, queryPath }) => {
          const { until } = pageHelpers;
          const leaf = app.workspace
            .getLeavesOfType("markdown")
            .find(
              (l) =>
                (l.view as import("obsidian").FileView).file!.path === labNote,
            );
          const targetEl =
            leaf!.view.containerEl.querySelector<HTMLElement>(
              ".markdown-reading-view h1",
            )! ?? leaf!.view.containerEl;
          const rect = targetEl.getBoundingClientRect();
          app.workspace.trigger("hover-link", {
            event: new MouseEvent("mouseover", {
              clientX: rect.left + 5,
              clientY: rect.top + 5,
              ctrlKey: true,
              metaKey: true,
            }),
            source: "preview",
            hoverParent: leaf!.view,
            targetEl,
            linktext: queryPath,
            sourcePath: labNote,
          });
          const el = await until(
            "hover popover",
            () =>
              [
                ...activeDocument.querySelectorAll<
                  import("./page-helpers.ts").QueryViewElement
                >(
                  ".hover-popover .internal-embed, .hover-popover .zt-query-view",
                ),
              ].find((el) => el.zotlitQueryView),
            10000,
          ).catch(() => null);
          if (!el) return "null";
          await el.zotlitQueryView!.settled;
          const out = {
            view: el.zotlitQueryView!.viewName,
            count:
              el
                .querySelector<HTMLElement>("[data-query-count]")
                ?.getAttribute("data-query-count") ?? null,
          };
          const popover = (
            leaf!.view as import("obsidian").View & {
              hoverPopover?: { hide?: () => void; unload: () => void };
            }
          ).hoverPopover;
          if (popover) {
            if (typeof popover.hide === "function") popover.hide();
            else popover.unload();
          }
          await until(
            "hover popover closes",
            () =>
              leaf!.view.containerEl.doc.querySelector<HTMLElement>(
                ".hover-popover",
              ) == null,
            5000,
          );
          return JSON.stringify(out);
        },
        { labNote, queryPath },
      ),
    ) as { view: string | null; count: string | null } | null;
    expect(popover).toEqual({
      view: "All annotations",
      count: String(figures.length),
    });

    await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { labNote, labEmbed }) => {
        const { press } = pageHelpers;
        const leaf = app.workspace
          .getLeavesOfType("markdown")
          .find(
            (l) =>
              (l.view as import("obsidian").FileView).file!.path === labNote,
          );
        app.workspace.setActiveLeaf(leaf!, { focus: true });
        press(
          (
            await pageHelpers.revealQueryView(labEmbed)
          ).querySelector<HTMLElement>("[data-query-open-file]"),
          "Open query file",
        );
      },
      { labNote, labEmbed },
    );
    expect(
      await waitFor(async () => {
        const state = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }) => {
              return JSON.stringify(
                app.workspace.getMostRecentLeaf()!.getViewState(),
              );
            },
            undefined,
          ),
        ) as { type: string; state: { file?: string; view?: string } };
        return (
          state.type === "zotlit-query-file" &&
          state.state.file === queryPath &&
          state.state.view === "This item"
        );
      }, 30),
    ).toBe(true);
  }, 180000);
});
