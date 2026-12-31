import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import {
  annotationAttachment,
  annotationItem,
  attachmentAnnotations,
  reachable,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

const NOTE = "Annotation citations.md";
const LITERATURE_NOTE = "Annotated work.md";

const FIRST_PAGE = attachmentAnnotations.find(({ key }) => key === "PUPR5FG5")!;

const URL = `zotero://open/library/items/${annotationAttachment.key}?annotation=${FIRST_PAGE.key}&page=${FIRST_PAGE.pageLabel}`;

interface CitationLook {
  shown: string;
  popover: {
    annotation: boolean;
    quote: string;
    references: number;
  };
  opened: string;
}

async function look(
  gesture: "live-preview" | "reading",
): Promise<CitationLook> {
  return obRun(
    run.vaultId,
    async (
      { app, zotlit, page },
      { notePath, literatureNote, url, noteGesture, quote },
    ) => {
      const links = page.annotationLinkTools(() => zotlit.services);
      const { until } = links;
      await using cleanup = new AsyncDisposableStack();
      links.applySettings(cleanup, {
        "citation.annotation-citations": true,
        "citation.render-annotation-citations": true,
        "citation.hover-action": "popover",
      });
      cleanup.adopt(
        await app.vault.create(literatureNote.path, literatureNote.content),
        (file) => app.vault.delete(file),
      );
      const { view } = await links.showNote(cleanup, {
        notePath,
        content: `# Draft\n\nAs Rougier argues [](${url}).\n`,
        gesture: noteGesture,
      });
      const shownLine = () =>
        noteGesture === "reading"
          ? (view.previewMode.containerEl
              .querySelector<HTMLAnchorElement>(`a[href="${url}"]`)
              ?.closest("p") ?? null)
          : ([
              ...view.editor.cm.contentDOM.querySelectorAll<HTMLElement>(
                ".cm-line",
              ),
            ].find((line) => line.textContent?.startsWith("As Rougier")) ??
            null);
      const target = await until(
        () => {
          const line = shownLine();
          if (!line) return null;
          return line.textContent?.includes("Rougier", "As Rougier".length)
            ? line.querySelector<HTMLElement>(".zt-annotation-citation")
            : null;
        },
        () =>
          `The link did not render: ${shownLine()?.outerHTML.slice(0, 300)}`,
      );
      const shown = shownLine()!.textContent ?? "";
      cleanup.defer(() => view.hoverPopover?.hide());
      const box = target.getBoundingClientRect();
      target.dispatchEvent(
        new MouseEvent("mouseover", {
          bubbles: true,
          clientX: box.left + 2,
          clientY: box.top + box.height / 2,
          view: target.ownerDocument.defaultView,
        }),
      );
      const content = await until(
        () =>
          view.hoverPopover?.hoverEl.querySelector<HTMLElement>(
            ".zt-citation-popover-content",
          ),
        () => "No popover opened over the link",
      );
      await until(
        () => content.textContent?.includes(quote),
        () => `The popover never showed the Annotation: ${content.textContent}`,
      );
      const actions = await until(
        () => content.querySelector("[data-citation-popover-actions]"),
        () => `The popover never showed the reference: ${content.textContent}`,
      );
      const popover = {
        annotation: content.querySelector("[data-annotation-key]") !== null,
        quote: content.textContent ?? "",
        references: content.querySelectorAll("[data-citation-popover-block]")
          .length,
      };
      page.press(
        actions.querySelector<HTMLElement>(
          `[aria-label="${literatureNote.action}"]`,
        ),
        "the action that opens the note of the Item",
      );
      const opened = await until(
        () => {
          const path = app.workspace.getActiveFile()?.path;
          return path !== notePath && path;
        },
        () => "The note of the Item did not open",
      );
      return { shown, popover, opened };
    },
    {
      notePath: NOTE,
      literatureNote: {
        path: LITERATURE_NOTE,
        content: `---\nzotero-key: ${annotationItem.key}\n---\nA literature note.\n`,
        action: run.m.references_open_note(),
      },
      url: URL,
      noteGesture: gesture,
      quote: FIRST_PAGE.text!,
    },
    { timeoutMs: 90000 },
  );
}

describe.skipIf(!reachable)("Annotation Citations", () => {
  registerEndToEndRunHooks();

  it.each(["live-preview", "reading"] as const)(
    "show as the Item's citation at the Annotation's page, hover with the Annotation and the reference, and open the Item's note, in %s",
    async (gesture) => {
      const outcome = await look(gesture);

      expect(outcome.shown).toMatch(
        regex(`\\(Rougier .*2014, ${RegExp.escape(FIRST_PAGE.pageLabel)}\\)`),
      );
      expect(outcome.shown).not.toContain("zotero://");
      expect(outcome.popover).toMatchObject({
        annotation: true,
        references: 1,
      });
      expect(outcome.popover.quote).toContain(FIRST_PAGE.text);
      expect(outcome.popover.quote).toContain("Ten Simple Rules");
      expect(outcome.opened).toBe(LITERATURE_NOTE);
    },
    120000,
  );
});
