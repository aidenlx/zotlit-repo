import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  anchorToControl,
  menuItemLook,
  raisedMenuSections,
  syncMenuConstruction,
} from "./oxlint-plugin-menu-sections.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});

tester.run("item-look", menuItemLook, {
  valid: [
    'menu.addItem((item) => item.setTitle("Copy").setIcon("copy"))',
    'menu.addItem((item) => { item.setTitle("Copy"); item.setIcon(entry.icon ?? null); })',
    'menu.addItem((item) => item.setTitle("Width").setIsLabel(true))',
    "const menu = new Menu().setNoIcon(); menu.addItem((item) => item.setTitle(name))",
    "function fill(menu) { menu.setNoIcon(); menu.addItem((item) => item.setTitle(name)); }",
    'menu.addItem((item) => { const sub = item.setSubmenu().setNoIcon(); sub.addItem((row) => row.setTitle(name)); item.setTitle("Sort").setIcon("sort"); })',
    'menu.addItem((item) => item.setSection(MENU_SECTION.danger).setWarning(true).setIcon("trash").setTitle("Delete"))',
    'menu.addItem((item) => item.setSection(MENU_SECTION.action).setIcon("copy").setTitle("Copy"))',
  ],
  invalid: [
    {
      code: 'menu.addItem((item) => item.setTitle("Copy").onClick(copy))',
      errors: [{ messageId: "icon" }],
    },
    {
      code: 'menu.addItem((item) => item.setTitle("Copy").setIcon(null))',
      errors: [{ messageId: "icon" }],
    },
    {
      code: 'menu.addItem((item) => item.setTitle("Copy").onClick(() => item.setIcon("copy")))',
      errors: [{ messageId: "icon" }],
    },
    {
      code: "const other = new Menu().setNoIcon(); const menu = new Menu(); menu.addItem((item) => item.setTitle(name))",
      errors: [{ messageId: "icon" }],
    },
    {
      code: 'menu.addItem((item) => item.setSection(MENU_SECTION.danger).setIcon("trash").setTitle("Delete"))',
      errors: [{ messageId: "warning" }],
    },
    {
      code: 'menu.addItem((item) => item.setSection(SECTION["danger"]).setWarning(false).setIcon("trash"))',
      errors: [{ messageId: "warning" }],
    },
    {
      code: 'const danger = MENU_SECTION.danger; menu.addItem((item) => item.setSection(danger).setIcon("trash"))',
      errors: [{ messageId: "warning" }],
    },
    { code: "menu.addItem(fillCopy)", errors: [{ messageId: "inline" }] },
  ],
});

const async = [{ messageId: "async" }];
tester.run("sync-construction", syncMenuConstruction, {
  valid: [
    'menu.addItem((item) => item.setIcon("copy").onClick(async () => { const box = el.getBoundingClientRect(); await copy(box); }))',
    'async function open() { const menu = new Menu(); menu.addItem((item) => item.setIcon("copy")); menu.showAtPosition(at); await later(); }',
    "menu.addItem((item) => item.onClick(() => run(async () => { await copy(); })))",
  ],
  invalid: [
    'menu.addItem(async (item) => { item.setIcon("copy"); })',
    "menu.addItem((item) => { item.onClick(copy); const icon = run(async () => { await load(); }); })",
    "async function open() { const menu = new Menu(); const works = await load(); menu.addItem((item) => item.setTitle(works[0])); }",
    "async function fill(menu) { for await (const work of works()) menu.addItem((item) => item.setTitle(work)); }",
    "load().then((works) => menu.addItem((item) => item.setTitle(works[0])))",
    'setTimeout(() => menu.addItem((item) => item.setTitle("Late")), 0)',
  ].map((code) => ({ code, errors: async })),
});

const pointer = [{ messageId: "pointer" }];
tester.run("anchor-to-control", anchorToControl, {
  valid: [
    "<button onClick={(event) => showMenuAtButton(menu, event.currentTarget)} />",
    "<div onContextMenu={(event) => menu.showAtMouseEvent(event.nativeEvent)} />",
    'el.addEventListener("contextmenu", (event) => menu.showAtMouseEvent(event))',
    "function open(event) { menu.showAtMouseEvent(event); } <div onContextMenu={open} />",
    "EditorView.domEventHandlers({ contextmenu(event) { menu.showAtMouseEvent(event); } })",
  ],
  invalid: [
    "<button onClick={(event) => menu.showAtMouseEvent(event.nativeEvent)} />",
    "<button onKeyDown={(event) => menu.showAtPosition({ x: event.clientX, y: event.clientY })} />",
    'el.addEventListener("click", (event) => menu.showAtMouseEvent(event))',
    'this.registerDomEvent(el, "pointerdown", (event) => menu.showAtMouseEvent(event))',
    "function open(event) { new Menu().showAtMouseEvent(event); } <button onClick={open} />",
    'function show(event) { menu.showAtMouseEvent(event); } function navigate(event) { show(event); } el.addEventListener("click", (event) => navigate(event))',
    "class Card { #menu(event) { menu.showAtMouseEvent(event); } render() { return <button onClick={(event) => this.#menu(event)} />; } }",
    "button.onClick(() => menu.showAtMouseEvent(lastEvent))",
    "el.onclick = (event) => menu.showAtMouseEvent(event)",
  ].map((code) => ({ code, errors: pointer })),
});

const separator = [{ messageId: "separator" }];
tester.run("raised-menu-sections", raisedMenuSections, {
  valid: [
    "const menu = new Menu(); menu.addItem(copy); menu.addSeparator(); menu.addItem(paste);",
    "const menu = new Menu(); menu.addItem(open); raiseMenu(menu, { workspace, event, info });",
  ],
  invalid: [
    "const menu = new Menu(); menu.addItem(open); menu.addSeparator(); raiseMenu(menu, { workspace, event, info });",
    "const SECTION = menuSections(cardMenu); export function fill(menu) { menu.addItem(open); menu.addSeparator(); }",
    'export const cardMenu = menuEvent("zotlit:card-menu", ["open", ""]); function fill(menu) { menu.addSeparator(); }',
  ].map((code) => ({ code, errors: separator })),
});
