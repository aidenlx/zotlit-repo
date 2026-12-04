import { describe, expect, it } from "vitest";

import {
  annotationItem,
  annotationKeys,
  reachable,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("opens the Item chooser on request and changes an Annotation only in the Explorer that requested it", async () => {
    const result = await obRun(
      run.vaultId,
      async (
        { app, page },
        {
          item,
          first,
          choose,
          search,
          itemGroup,
          samples,
          insert,
          noAnnotations,
        },
      ) => {
        const primary = app.workspace.getLeaf("tab");
        const other = app.workspace.createLeafBySplit(primary, "vertical");
        try {
          await primary.setViewState({
            type: "zotlit-template-data-explorer",
            state: {},
            active: true,
          });
          const content = primary.view.containerEl;
          const button = (label: string) =>
            [...content.querySelectorAll<HTMLButtonElement>("button")].find(
              (el) =>
                el.getAttribute("aria-label") === label ||
                el.textContent.trim() === label,
            );
          const searchButton = await page.until(
            "unselected Explorer offers Search Zotero",
            () => button(search),
          );
          const prompt = () =>
            content.ownerDocument.querySelector<HTMLElement>(".prompt");
          const openedOnMount = !!prompt();
          const offeredEmptyAnnotations =
            content.innerText.includes(noAnnotations);
          page.press(searchButton, "Search Zotero");
          const popup = await page.until("Item chooser opens", prompt);
          searchButton.click();
          const replacement = await page.until(
            "newer Item chooser replaces the first",
            () => {
              const current = prompt();
              return current && current !== popup ? current : null;
            },
          );
          const replacedChooser = !popup.isConnected && replacement.isConnected;
          await page.trusted(replacement.win).key("Escape");
          await page.until("Item chooser closes", () => !prompt());
          const state = {
            itemIndexedKey: item,
            root: "annotation",
            anchorAnnotationKey: first,
          };
          await other.setViewState({
            type: "zotlit-template-data-explorer",
            state,
            active: true,
          });
          await app.workspace.revealLeaf(other);
          await other.view.setState(state, { history: false });
          await page.until(
            "the second Explorer owns its starting Annotation",
            () => other.view.getState().anchorAnnotationKey === first,
          );
          await primary.view.setState(state, { history: false });
          await app.workspace.revealLeaf(primary);
          await page.until("the selected Annotation's fields have loaded", () =>
            content.querySelector("[data-workbench-field]"),
          );
          const pressChooser = async () => {
            const trigger = await page.until(
              "selected Annotation chooser",
              () => button(choose),
            );
            page.press(trigger, "Choose annotation");
            return await page.until("Annotation chooser opens", prompt);
          };
          const chooser = await pressChooser();
          const rows = () => [
            ...chooser.querySelectorAll<HTMLElement>(".suggestion-item"),
          ];
          const current = await page.until("current Annotation marked", () =>
            rows().find((el) => el.getAttribute("aria-current") === "true"),
          );
          const next = await page.until("another Annotation in this Item", () =>
            rows().find(
              (el) => el !== current && el.textContent.includes(itemGroup),
            ),
          );
          page.press(next, "another Annotation");
          const picked = await page.until(
            "a different Annotation becomes the anchor",
            () => {
              const key = primary.view.getState().anchorAnnotationKey;
              return typeof key === "string" && key !== first ? key : false;
            },
          );
          const again = await pressChooser();
          const example = await page.until("sample Annotation option", () =>
            [...again.querySelectorAll<HTMLElement>(".suggestion-item")].find(
              (el) => el.textContent.includes(samples),
            ),
          );
          page.press(example, "sample Annotation");
          await page.until("sample Annotation becomes the anchor", () =>
            String(primary.view.getState().anchorAnnotationKey).startsWith(
              "example:",
            ),
          );
          await primary.view.setState(
            { itemIndexedKey: item, root: "note" },
            { history: false },
          );
          await page.until(
            "note has no Annotation chooser",
            () => !button(choose),
          );
          const body = await page.until("the Explorer field list", () =>
            content.querySelector<HTMLElement>('[data-part="body"]'),
          );
          body.style.height = "32px";
          body.style.maxHeight = "32px";
          body.style.width = "120px";
          body.style.overflow = "auto";
          const style = content.createEl("style", {
            text: '[data-part="body"] > * { min-width: 240px; min-height: 96px; }',
          });
          const ephemeral = primary.view.getEphemeralState() as {
            zotlitDataExplorer: Record<string, unknown>;
          };
          ephemeral.zotlitDataExplorer.navigation = {
            anchorKey: null,
            filterQuery: "title",
            expanded: ["title"],
            noteRootExpanded: [],
            preFilterExpanded: ["title"],
            filterCollapsed: [],
          };
          ephemeral.zotlitDataExplorer.presentation = {
            top: 34,
            left: 2,
            field: "title",
          };
          const focusWitness = content.ownerDocument.createElement("input");
          content.ownerDocument.body.append(focusWitness);
          focusWitness.focus();
          primary.view.setEphemeralState(ephemeral);
          const restoredSearch = await page.until(
            "the Explorer restores its local search",
            () =>
              content.querySelector<HTMLInputElement>("input[type=search]")
                ?.value === "title",
          );
          await page.until(
            "the Explorer restores both scroll offsets",
            () => body.scrollTop === 34 && body.scrollLeft === 2,
          );
          style.remove();
          const otherSearch =
            other.view.containerEl.querySelector<HTMLInputElement>(
              "input[type=search]",
            )?.value;
          const focusRetained =
            content.ownerDocument.activeElement === focusWitness;
          focusWitness.remove();
          return {
            openedOnMount,
            replacedChooser,
            offeredEmptyAnnotations,
            picked,
            otherKeptSelection:
              other.view.getState().anchorAnnotationKey === first,
            offersInsertion: !!button(insert),
            restoredSearch,
            otherSearch,
            focusRetained,
          };
        } finally {
          other.detach();
          primary.detach();
        }
      },
      {
        item: annotationItem.key,
        first: annotationKeys[0]!,
        choose: run.m.workbench_choose_annotation(),
        search: run.m.workbench_search_zotero(),
        itemGroup: run.m.workbench_annotation_from_item(),
        samples: run.m.workbench_sample_examples(),
        insert: run.m.workbench_fields_put_in_note(),
        noAnnotations: run.m.workbench_fields_no_annotations(),
      },
    );
    expect(result).toMatchObject({
      openedOnMount: false,
      replacedChooser: true,
      offeredEmptyAnnotations: false,
      otherKeptSelection: true,
      offersInsertion: false,
      restoredSearch: true,
      otherSearch: "",
      focusRetained: true,
    });
    expect(annotationKeys).toContain(result.picked);
  });
});
