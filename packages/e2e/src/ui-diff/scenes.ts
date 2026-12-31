import type { Driver } from "./driver.ts";

import { READER_VIEW_TYPE } from "#reader-handle.ts";

export type Cap = (name: string, park?: boolean) => Promise<void>;

export interface SceneGroup {
  id: string;
  title: string;
  captures: Record<string, string>;
  steps: string[];
  run(c: Driver, cap: Cap): Promise<void>;
}

const LEAF = (type: string) => `.workspace-leaf-content[data-type=${type}]`;
const LIBRARY = LEAF("zotlit-library");
const ACTIVE = ".workspace-leaf.mod-active";
const READER = LEAF(READER_VIEW_TYPE);
/** chrome.pdf has these words on page 1. */
const MOVED_WORDS = "#page=2&exact=fox+and+the+Fox&prefix=The+&suffix=.+foxes";

export const HARNESS_FILES: Record<string, string> = {
  "ui-diff-cards.zotquery":
    "views:\n  - type: cards\n    name: Cards\n    from: items\n    order:\n      - title\n      - firstAuthor\n      - date\n    limit: 12\n",
  "ui-diff-papers.zotquery":
    "views:\n  - type: papers\n    name: Papers\n    from: items\n    limit: 12\n",
  "ui-diff-empty.zotquery":
    'views:\n  - type: table\n    name: Nothing\n    from: items\n    filters: title == "no such title anywhere"\n    order:\n      - title\n',
  "ui-diff-broken.zotquery":
    "views:\n  - type: table\n    name: Broken\n    from: items\n    filters: title ==\n    order:\n      - title\n",
};

export async function reset(c: Driver): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const open = await c.ev<boolean>(
      "!!document.querySelector('.modal-container, .menu, .popover:popover-open, [popover]:popover-open')",
    );
    if (!open) break;
    await c.key("Escape");
  }
  await c.js(
    "document.querySelectorAll('.notice').forEach((n) => n.remove()); document.querySelectorAll('.modal-container, .menu').forEach((n) => n.remove()); return 1",
  );

  await c.js(
    "await app.workspace.changeLayout(JSON.parse(window.__uiDiffLayout)); return 1",
  );
  await c.wait(600);
  await c.park();
  await c.wait(400);
  await c.settle(100);
}

async function inActiveMenu(c: Driver, label: string) {
  await c.click({ label, within: ACTIVE });
  await c.wait(500);
}
async function closeOverlay(c: Driver) {
  await c.key("Escape");
  await c.park();
  await c.wait(300);
}
const PAPER = "Ten Simple Rules for Better Figures";
const CHOSEN_ITEM = "Why Most Published Research Findings Are False";
const CHOSEN_RESULT_START = "Ioannidis (2005): Why Most";
const WB = LEAF("zotlit-template-workbench");
const UNCLOSED_NOTE = "{{ zt.title ";
const UNCLOSED_ANNOTATION = "{{ zt.text ";

async function openLibrary(c: Driver) {
  await c.command("zotlit:open-library-view");
  await c.waitFor(
    `document.querySelectorAll('${LIBRARY} [data-query-expand]').length > 0`,
    "library rows",
    15000,
  );
  await c.wait(800);
}
async function searchLibrary(c: Driver, text: string) {
  await c.click({ placeholder: "Search papers", within: LIBRARY });
  await c.type(text);
  await c.wait(1500);
}
async function clearLibrarySearch(c: Driver) {
  await c.js(
    `const i = document.querySelector('${LIBRARY} input[placeholder="Search papers"]'); if (i) { i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); } return 1`,
  );
  await c.wait(500);
}
async function openPaperCard(c: Driver) {
  await searchLibrary(c, PAPER);
  await c.click({ text: PAPER, any: true, within: LIBRARY });
  await c.waitLoc({ sel: "[data-library-card-action]", within: LIBRARY });
  await c.wait(800);
}
async function openWorkbench(c: Driver) {
  await c.js(
    "const leaf = app.workspace.getLeaf('tab'); await leaf.setViewState({ type: 'zotlit-template-workbench', state: { file: 'templates/zotlit-profile.books.md' }, active: true }); app.workspace.revealLeaf(leaf); return 1",
  );
  await c.waitLoc({ text: "Choose item", within: WB }, 12000);
  await c.wait(1500);
}
async function editTemplate(c: Driver, change: string) {
  await c.js(
    `const cm = [...document.querySelectorAll('${WB} .cm-content')].find((e) => __u.isVisible(e)); const view = cm?.cmTile?.root?.view; if (!view) throw new Error("no editor"); ${change}; return 1`,
  );
  await c.wait(2500);
}
const insertAtStart = (text: string) =>
  `view.dispatch({ changes: { from: 0, insert: ${JSON.stringify(text)} } })`;
const removeFromStart = (text: string) =>
  `view.dispatch({ changes: { from: 0, to: ${text.length}, insert: "" } })`;

async function openLiteratureNote(c: Driver) {
  await c.openFile("literatures/rougierTenSimpleRules2014.md");
  await c.waitFor(
    `document.querySelector('${LEAF("zotero-annotation-view")} [data-zt-held-tabindex]')`,
    "annotation cards",
    12000,
  );
  await c.wait(800);
}

const SEARCH = LEAF("zotlit-search");
const SEARCH_WORD = "figure";
const ABSENT_WORDS = Array.from(
  { length: 16 },
  (_, at) => `zzq${String.fromCodePoint(97 + at)}x`,
);

async function searchFor(c: Driver, text: string) {
  await c.js(
    `const view = document.querySelector('${SEARCH} [data-search-field]').cmTile.root.view; view.focus(); view.dispatch({ changes: { from: 0, to: view.state.doc.length } }); return 1`,
  );
  if (text !== "") await c.type(text);
  await c.wait(3000);
}

export const SCENES: SceneGroup[] = [
  {
    id: "library",
    title: "Library view: tree, reading list, reading card, tag selector",
    captures: {
      default:
        "Recent list with the library tree, facets, tag selector and the empty reading card",
      card: "A paper found by search and selected: the reading card with actions, tags, annotations",
      "row-expanded": "The first paper row expanded",
      "tag-filter":
        "A tag chosen in the tag selector and the tag filter typed into",
      "sort-menu": "The sort menu of the library heading",
    },
    steps: [
      "Run command ZotLit: Open Zotero library (zotlit:open-library-view); wait for the rows.",
      "Capture 'default'.",
      `Type '${PAPER}' in Search papers, click the first row with that title; wait for the card actions. Capture 'card'.`,
      "Click the first row's Expand button (data-query-expand). Capture 'row-expanded'.",
      "Click the tag 'visualization' (data-library-tag), click the Filter tags input and type 're'. Capture 'tag-filter'.",
      "Click the heading's Sort button (aria-label Sort). Capture 'sort-menu', then Escape.",
      "Clear the tag choice, the tag filter and the search, which the library keeps between openings.",
    ],
    async run(c, cap) {
      await openLibrary(c);
      await cap("default");
      await openPaperCard(c);
      await cap("card");
      await c.click({ sel: "[data-query-expand]", within: LIBRARY });
      await c.wait(600);
      await cap("row-expanded");
      await c.click({
        sel: "[data-library-tag]",
        text: "visualization",
        within: LIBRARY,
      });
      await c.wait(700);
      await c.click({ sel: "[data-library-tags-filter]", within: LIBRARY });
      await c.type("re");
      await c.wait(500);
      await cap("tag-filter");
      await c.click({ labelIncludes: "Sort", within: LIBRARY });
      await c.wait(600);
      await cap("sort-menu");
      await closeOverlay(c);
      await c.click({ text: "Clear all", within: LIBRARY });
      await c.js(
        `const i = document.querySelector('${LIBRARY} [data-library-tags-filter]'); if (i) { i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); } return 1`,
      );
      await clearLibrarySearch(c);
    },
  },
  {
    id: "search-view",
    title: "Search View: field, lines under the field, counts, hits, messages",
    captures: {
      help: "The empty field with the examples of the help",
      results: `The papers of '${SEARCH_WORD}' with the count of each kind and the hits`,
      "more-hits": "The next hits of the first paper that has more",
      reading: "An OR beside a condition: the line that restates the group",
      unknown:
        "Five values that the library does not have: three lines and the rest",
      hint: "An operator of another search engine: the hint line",
      fault: "A text with an error: the line, the mark and the stale papers",
      nothing: "A word with no match",
      "nothing-in-part": "17 terms with no match in the 16 that the index read",
      "found-in-part": "17 terms with matches in the 16 that the index read",
      folded:
        "A long search text while the field has no focus: two lines and the sign",
      "focus-kind": "The first kind with keyboard focus",
      "focus-title": "The first title with keyboard focus",
      "focus-hit": "The first hit with keyboard focus",
      "focus-more": "The first Show more with keyboard focus",
    },
    steps: [
      `Run ZotLit: Open search view (zotlit:open-search-view), type '${SEARCH_WORD}' and wait for the complete index. Clear the field. Capture 'help'.`,
      `Type '${SEARCH_WORD}'. Capture 'results'. Click the first Show more (data-search-more). Capture 'more-hits'.`,
      "Replace the text of the field for each of 'reading', 'unknown', 'hint', 'fault', 'nothing', 'nothing-in-part' and 'found-in-part', and capture it.",
      "Take the focus from the field while it holds more than two lines. Capture 'folded'.",
      `Type '${SEARCH_WORD}' again and move keyboard focus with Tab to the first kind, title, hit and Show more. Capture each.`,
    ],
    async run(c, cap) {
      await c.command("zotlit:open-search-view");
      await c.waitLoc({ sel: "[data-search-field]", within: SEARCH }, 12000);
      await searchFor(c, SEARCH_WORD);
      await c.waitFor(
        `document.querySelector('${SEARCH} [data-search-more]') && !document.querySelector('${SEARCH} [data-search-index]')`,
        "the papers of the word from a complete index",
        60000,
      );
      await searchFor(c, "");
      await cap("help");
      await searchFor(c, SEARCH_WORD);
      await cap("results");
      await c.click({ sel: "[data-search-more]", within: SEARCH });
      await c.wait(1500);
      await cap("more-hits");
      for (const [name, text] of [
        ["reading", `year:2005 (${SEARCH_WORD} OR findings OR "ten simple")`],
        [
          "unknown",
          `author:Zzzq tag:metod type:thesiss collection:Nowhere color:pinkish ${SEARCH_WORD}`,
        ],
        ["hint", `${SEARCH_WORD} AND graph`],
      ] as const) {
        await searchFor(c, text);
        await cap(name);
      }
      await searchFor(c, SEARCH_WORD);
      await c.type(" OR tag:x");
      await c.wait(3000);
      await cap("fault");
      for (const [name, text] of [
        ["nothing", "zzzzqq"],
        ["nothing-in-part", [...ABSENT_WORDS, "Redraw"].join(" OR ")],
        [
          "found-in-part",
          [SEARCH_WORD, ...ABSENT_WORDS.map((word) => `-${word}`)].join(" "),
        ],
      ] as const) {
        await searchFor(c, text);
        await cap(name);
      }
      await c.js("document.activeElement.blur(); return 1");
      await c.wait(600);
      await cap("folded");
      await searchFor(c, SEARCH_WORD);
      for (const [name, sel] of [
        ["focus-kind", "[data-search-kind]"],
        ["focus-title", "[data-search-title]"],
        ["focus-hit", "[data-search-hit]"],
        ["focus-more", "[data-search-more]"],
      ] as const) {
        await c.keyboardFocus({ sel, within: SEARCH });
        await cap(name);
      }
    },
  },
  {
    id: "welcome",
    title: "Welcome screen",
    captures: {
      default: "The welcome banner (setup checklist, tiles) above the library",
    },
    steps: [
      "Run command ZotLit: Open welcome view (zotlit:open-welcome-view); wait 2 s. Capture 'default'.",
    ],
    async run(c, cap) {
      await c.command("zotlit:open-welcome-view");
      await c.wait(2500);
      await cap("default");
      if (await c.has({ sel: "[data-welcome-dismiss]" }))
        await c.click({ sel: "[data-welcome-dismiss]" });
    },
  },
  {
    id: "query-table",
    title: "ZotLit Query view, table layout, toolbar and its menus",
    captures: {
      default: "query-files/Reading list.zotquery as a table with the toolbar",
      "views-menu": "The Views chooser",
      "sort-menu": "The Sort menu",
      "group-menu": "The Group menu",
      "filter-menu": "The Filter menu",
      "properties-menu": "The Properties chooser",
      "search-open": "The Search field open in the toolbar",
      "more-options-menu": "Obsidian's More options menu of the Query file tab",
    },
    steps: [
      "Open query-files/Reading list.zotquery in a new tab; wait for 'results'. Capture 'default'.",
      "For Views, Sort, Group, Filter, Properties: click the toolbar button with that aria-label, capture '<name>-menu', press Escape.",
      "Click Search. Capture 'search-open', press Escape.",
      "Click the tab's More options button. Capture 'more-options-menu', press Escape.",
    ],
    async run(c, cap) {
      await c.openFile("query-files/Reading list.zotquery");
      await c.waitFor(
        `document.querySelector('${ACTIVE} [data-query-toolbar]')`,
        "query toolbar",
        12000,
      );
      await c.wait(1200);
      await cap("default");
      for (const [label, name] of [
        ["Views", "views-menu"],
        ["Sort", "sort-menu"],
        ["Group", "group-menu"],
        ["Filter", "filter-menu"],
        ["Properties", "properties-menu"],
      ] as const) {
        await inActiveMenu(c, label);
        await cap(name);
        await closeOverlay(c);
      }
      await inActiveMenu(c, "Search");
      await cap("search-open");
      await closeOverlay(c);
      await c.click({
        label: "More options",
        within: `${ACTIVE} .view-header`,
      });
      await c.wait(500);
      await cap("more-options-menu");
      await closeOverlay(c);
    },
  },
  {
    id: "query-cards",
    title: "ZotLit Query view, cards layout",
    captures: {
      default: "ui-diff-cards.zotquery (type: cards) with the toolbar",
    },
    steps: [
      "Open ui-diff-cards.zotquery (type: cards, from: items, limit 12) in a new tab; wait for results. Capture 'default'.",
    ],
    async run(c, cap) {
      await c.openFile("ui-diff-cards.zotquery");
      await c.waitFor(
        `document.querySelector('${ACTIVE} [data-query-toolbar]')`,
        "query toolbar",
        12000,
      );
      await c.wait(1500);
      await cap("default");
    },
  },
  {
    id: "query-papers",
    title: "ZotLit Query view, papers layout",
    captures: {
      default: "ui-diff-papers.zotquery (type: papers) with the toolbar",
    },
    steps: [
      "Open ui-diff-papers.zotquery (type: papers, from: items, limit 12) in a new tab; wait for results. Capture 'default'.",
    ],
    async run(c, cap) {
      await c.openFile("ui-diff-papers.zotquery");
      await c.waitFor(
        `document.querySelector('${ACTIVE} [data-query-toolbar]')`,
        "query toolbar",
        12000,
      );
      await c.wait(1500);
      await cap("default");
    },
  },
  {
    id: "annotation-view",
    title: "Annotation view: filter bar, cards with tags, filter menus",
    captures: {
      default:
        "Annotation view (right sidebar) following a literature note: filter bar, cards, tag chips; the note's embedded annotation query beside it",
      "color-filter": "The Filter by color menu",
      "tag-filter": "The Filter by tag menu",
      search: "The annotation search field open",
    },
    steps: [
      "Open literatures/rougierTenSimpleRules2014.md; reveal the Zotero annotations tab in the right sidebar; wait for the annotation cards. Capture 'default'.",
      "Click Filter by color; capture 'color-filter'; Escape.",
      "Click Filter by tag; capture 'tag-filter'; Escape.",
      "Click Search annotations; capture 'search'.",
    ],
    async run(c, cap) {
      await openLiteratureNote(c);
      await c.wait(800);
      await cap("default");
      await c.click({
        label: "Filter by color",
        within: LEAF("zotero-annotation-view"),
      });
      await c.wait(500);
      await cap("color-filter");
      await closeOverlay(c);
      await c.click({
        label: "Filter by tag",
        within: LEAF("zotero-annotation-view"),
      });
      await c.wait(500);
      await cap("tag-filter");
      await closeOverlay(c);
      await c.click({
        label: "Search annotations",
        within: LEAF("zotero-annotation-view"),
      });
      await c.wait(500);
      await cap("search");
    },
  },
  {
    id: "citation-popover",
    title: "Citation popover",
    captures: { default: "The popover over a rendered citation in a note" },
    steps: [
      "Open citation-only-test.md; hover the rendered citation ([data-zt-click]); wait for the popover. Capture 'default' with the pointer still on the citation.",
    ],
    async run(c, cap) {
      await c.openFile("citation-only-test.md");
      await c.waitLoc({ sel: "[data-zt-click]" }, 12000);
      await c.wait(800);
      await c.hover({ sel: "[data-zt-click]" });
      await c.waitFor(
        "document.querySelector('.hover-popover')",
        "citation popover",
        6000,
      );
      await c.wait(700);
      await cap("default", false);
    },
  },
  {
    id: "cited-by",
    title: "Notes that cite this pane and References list",
    captures: {
      "cited-by":
        "Notes that cite this tab in the right sidebar for a literature note that five notes cite",
      references: "References tab for a note that cites a work",
    },
    steps: [
      "Open literatures/rougierTenSimpleRules2014.md; run ZotLit: Show notes that cite this (zotlit:show-cited-by); wait for rows. Capture 'cited-by'.",
      "Open citation-only-test.md; run ZotLit: Open references (zotlit:open-references-view); wait. Capture 'references'.",
    ],
    async run(c, cap) {
      await c.openFile("literatures/rougierTenSimpleRules2014.md");
      await c.wait(1500);
      await c.command("zotlit:show-cited-by");
      await c.wait(2500);
      await cap("cited-by");
      await c.openFile("citation-only-test.md");
      await c.wait(1500);
      await c.command("zotlit:open-references-view");
      await c.wait(2500);
      await cap("references");
    },
  },
  {
    id: "workbench",
    title:
      "Template workbench: item chooser, match fields, fields explorer tree, preview, problems",
    captures: {
      default: "Books Profile in the workbench, Note tab, no item chosen",
      "item-chooser": `The Choose item dialog with '${CHOSEN_ITEM}' typed`,
      match: "The Match tab with an item chosen",
      "fields-popover": "The Fields popover (explorer tree)",
      "fields-focus":
        "The first Expand or collapse control of the Fields popover with keyboard focus",
      preview: "Note tab with the preview pane shown",
      problems:
        "A Note template with an unclosed expression: the problems footer",
      "annotation-problems":
        "The Annotation tab with an unclosed expression: its problem state",
    },
    steps: [
      "Open templates/zotlit-profile.books.md with view type zotlit-template-workbench in a new tab (setViewState). Capture 'default'.",
      `Click Choose item, type '${CHOSEN_ITEM}'. Capture 'item-chooser'. Click the first result that starts with '${CHOSEN_RESULT_START}'.`,
      "Click the Match tab. Capture 'match'.",
      "Click Fields. Capture 'fields-popover'.",
      "Move keyboard focus with Tab to the first Expand or collapse button of the tree. Capture 'fields-focus'. Click Fields again to close.",
      "Click the Note tab, click Show preview. Capture 'preview'.",
      `Insert '${UNCLOSED_NOTE}' at the start of the editor (CodeMirror dispatch). Capture 'problems', then remove it.`,
      `Click the Annotation tab, insert '${UNCLOSED_ANNOTATION}' at the start of its editor. Capture 'annotation-problems', then remove it.`,
    ],
    async run(c, cap) {
      await openWorkbench(c);
      await cap("default");
      await c.click({ text: "Choose item", within: WB });
      await c.wait(1500);
      await c.type(CHOSEN_ITEM);
      await c.wait(2000);
      await cap("item-chooser");
      await c.click({ textIncludes: CHOSEN_RESULT_START, within: ".prompt" });
      await c.wait(2500);
      await c.click({ text: "Match", role: "tab", within: WB });
      await c.wait(900);
      await cap("match");
      await c.click({ label: "Fields", within: WB });
      await c.wait(1500);
      await cap("fields-popover");
      await c.keyboardFocus({
        label: "Expand or collapse",
        within: "[role=tree]",
      });
      await c.wait(400);
      await cap("fields-focus");
      await c
        .click({ label: "Fields", within: WB })
        .catch(() => c.key("Escape"));
      await c.wait(600);
      await c.click({ text: "Note", role: "tab", within: WB });
      await c.wait(600);
      await c.click({ label: "Show preview", within: WB });
      await c.wait(2000);
      await cap("preview");
      await editTemplate(c, insertAtStart(UNCLOSED_NOTE));
      await cap("problems");
      await editTemplate(c, removeFromStart(UNCLOSED_NOTE));
      await c.click({ text: "Annotation", role: "tab", within: WB });
      await c.wait(1500);
      await editTemplate(c, insertAtStart(UNCLOSED_ANNOTATION));
      await cap("annotation-problems");
      await editTemplate(c, removeFromStart(UNCLOSED_ANNOTATION));
    },
  },
  {
    id: "data-explorer",
    title: "Template data explorer",
    captures: { default: "The standalone data explorer tree" },
    steps: [
      "Run ZotLit: Open template data explorer (zotlit:open-template-data-explorer); wait. Capture 'default'.",
    ],
    async run(c, cap) {
      await c.command("zotlit:open-template-data-explorer");
      await c.waitLoc({ sel: LEAF("zotlit-template-data-explorer") }, 12000);
      await c.wait(2500);
      await cap("default");
    },
  },
  {
    id: "empty-states",
    title: "Empty pane states",
    captures: {
      "annotation-view":
        "The empty tab (with the ZotLit New query table entry) and the annotation view with no literature note active",
      "query-no-results": "A Query view with no matching rows",
      "library-no-results": "Library search with no matches",
      references: "References pane for a note with no citations",
    },
    steps: [
      "With only an empty tab open: capture 'annotation-view' (right sidebar Zotero annotations tab).",
      "Open ui-diff-empty.zotquery; wait; capture 'query-no-results'.",
      "Open the library view; type 'zzzzqq' in Search papers; wait; capture 'library-no-results'.",
      "Open help-links.md; run ZotLit: Open references; wait; capture 'references'.",
    ],
    async run(c, cap) {
      await c.wait(600);
      await cap("annotation-view");
      await c.openFile("ui-diff-empty.zotquery");
      await c.waitFor(
        `document.querySelector('${ACTIVE} [data-query-toolbar]')`,
        "query toolbar",
        12000,
      );
      await c.wait(1500);
      await cap("query-no-results");
      await openLibrary(c);
      await searchLibrary(c, "zzzzqq");
      await cap("library-no-results");
      await clearLibrarySearch(c);
      await c.openFile("help-links.md");
      await c.wait(1000);
      await c.command("zotlit:open-references-view");
      await c.wait(2000);
      await cap("references");
    },
  },
  {
    id: "error-states",
    title: "Error and notice states",
    captures: {
      "query-error": "A Query file whose filter does not parse",
      notice: "A ZotLit notice (Zotero database refreshed.)",
    },
    steps: [
      "Open ui-diff-broken.zotquery (filter 'title ==' with no right side); wait; capture 'query-error'.",
      "Run ZotLit: Refresh Zotero database (zotlit:refresh-zotero-data); wait for its notice. Capture 'notice'.",
    ],
    async run(c, cap) {
      await c.openFile("ui-diff-broken.zotquery");
      await c.wait(3000);
      await cap("query-error");
      await c.js(
        "app.commands.executeCommandById('zotlit:refresh-zotero-data'); return 1",
      );
      await c.waitFor("document.querySelector('.notice')", "a notice", 6000);
      await c.wait(600);
      await cap("notice");
    },
  },
  {
    id: "focus",
    title: "Keyboard focus of one kit control per component family",
    captures: {
      button: "Button: 'Open literature note' on the reading card",
      "icon-button": "IconButton: 'More actions' on the reading card",
      disclosure: "Disclosure: the first row's Expand button in the library",
      "ghost-button": "GhostButton: the results button of a Query view toolbar",
      "field-input":
        "Field: the first 'Vault root' input on the workbench's Name and folder tab",
    },
    steps: [
      `Open the library, type '${PAPER}' in Search papers, click the first row with that title.`,
      "For each capture, move keyboard focus to the control with Tab (focus the control before it, press Tab), then capture.",
      "Library: 'Open literature note' (button), 'More actions' (icon-button), the first Expand (disclosure); then clear the search.",
      "Open query-files/Reading list.zotquery: the results button (data-query-results) (ghost-button).",
      "Open the Books Profile in the workbench, click the Name and folder tab: the first 'Vault root' input (field-input).",
    ],
    async run(c, cap) {
      await openLibrary(c);
      await openPaperCard(c);
      await c.keyboardFocus({ text: "Open literature note", within: LIBRARY });
      await cap("button");
      await c.keyboardFocus({ label: "More actions", within: LIBRARY });
      await cap("icon-button");
      await c.keyboardFocus({ sel: "[data-query-expand]", within: LIBRARY });
      await cap("disclosure");
      await clearLibrarySearch(c);
      await c.openFile("query-files/Reading list.zotquery");
      await c.waitFor(
        `document.querySelector('${ACTIVE} [data-query-results]')`,
        "query results button",
        12000,
      );
      await c.wait(1200);
      await c.keyboardFocus({ sel: "[data-query-results]", within: ACTIVE });
      await cap("ghost-button");
      await openWorkbench(c);
      await c.click({ text: "Name and folder", role: "tab", within: WB });
      await c.wait(1500);
      await c.keyboardFocus({ placeholder: "Vault root", within: WB });
      await cap("field-input");
    },
  },
  {
    id: "reader",
    title: "ZotLit Reader: the four surfaces of the chrome",
    captures: {
      default:
        "A PDF with its contents, More options and the line of a link: desk, paper, bar and pop",
    },
    steps: [
      `Close the right sidebar, so that the contents have room beside the page. Open attachments/pdf-reader/chrome.pdf with view type ${READER_VIEW_TYPE} in a new tab (setViewState); wait for page 1.`,
      "Give the reader one command (reader.contribute), and open the contents in the sidebar (reader.set).",
      `Follow a link to words that moved to another page (reader.navigate), wait for its line. Capture 'default'.`,
    ],
    async run(c, cap) {
      await c.js(
        `app.workspace.rightSplit.collapse(); const leaf = app.workspace.getLeaf("tab"); await leaf.setViewState({ type: "${READER_VIEW_TYPE}", state: { file: "attachments/pdf-reader/chrome.pdf" }, active: true }); app.workspace.revealLeaf(leaf); return 1`,
      );
      await c.waitFor(
        "app.workspace.activeLeaf.view.reader?.renderedPages().length > 0",
        "page 1 of the PDF",
        15000,
      );
      await c.js(
        `const { reader } = app.workspace.activeLeaf.view; reader.contribute("commands", [{ id: "scene", icon: "lucide-link", name: "Scene", blocked: null, run: () => {} }]); reader.set({ sidebar: { open: true, panel: "outline", width: 220 } }); await reader.navigate("${MOVED_WORDS}"); return 1`,
      );
      await c.waitLoc({ sel: "[data-zpr-part=outline-item]", within: READER });
      await c.waitLoc({ sel: "[data-zpr-part=passage-bar]", within: READER });
      await c.wait(2500);
      await cap("default");
    },
  },
  {
    id: "settings",
    title: "ZotLit settings tab",
    captures: {
      default: "The ZotLit tab of the settings modal, in the main window",
    },
    steps: [
      "Set the vault config settingsPopoutWindow to false, so settings open in the main window.",
      "Open settings and the ZotLit tab (app.setting.openTabById('zotlit')); wait. Capture 'default'. Close settings.",
    ],
    async run(c, cap) {
      await c.js(
        "app.vault.setConfig('settingsPopoutWindow', false); app.setting.open(); app.setting.openTabById('zotlit'); return 1",
      );
      await c.waitLoc({ sel: ".modal.mod-settings" }, 8000);
      await c.wait(1500);
      await cap("default");
      await c.js("app.setting.close(); return 1");
    },
  },
];
