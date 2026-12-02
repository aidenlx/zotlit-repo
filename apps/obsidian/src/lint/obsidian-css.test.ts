import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import {
  classInCn,
  noAncestorHasVariant,
  noObsidianClass,
  noSettingInReact,
} from "../../../../packages/config/oxlint-plugin-obsidian-css.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: {
    parserOptions: { lang: "tsx", ecmaFeatures: { jsx: true } },
  },
});

tester.run("no-obsidian-class", noObsidianClass, {
  valid: [
    '<button className="zt:flex zt:rounded-(--clickable-icon-radius)" />',
    'cn("zt:p-2", open && "zt:bg-muted")',
    'const kind = "slider"',
    '<Control kind="dropdown" />',
    "import { Toggle } from './setting-items'",
    'getLogger(["obsidian-private", "metadata-type-manager"])',
    'const view = "bases-table"',
    'cva("zt:flex", { variants: { cta: { true: "zt:text-accent" } } })',
  ],
  invalid: [
    {
      code: '<button className="clickable-icon zt:shrink-0" />',
      errors: [
        { messageId: "obsidianClass", data: { name: "clickable-icon" } },
      ],
    },
    {
      code: "<div className={`setting-item ${extra}`} />",
      errors: [{ messageId: "obsidianClass", data: { name: "setting-item" } }],
    },
    {
      code: 'cn("zt:p-2", primary && "mod-cta")',
      errors: [{ messageId: "obsidianClass", data: { name: "mod-cta" } }],
    },
    {
      code: '<p className={cn("setting-item-description")} />',
      errors: [
        {
          messageId: "obsidianClass",
          data: { name: "setting-item-description" },
        },
      ],
    },
    {
      code: 'const chipIcon = "clickable-icon zt:p-1"',
      errors: [
        { messageId: "obsidianClass", data: { name: "clickable-icon" } },
      ],
    },
    {
      code: '<div className="bases-td zt:flex" />',
      errors: [{ messageId: "obsidianClass", data: { name: "bases-td" } }],
    },
    {
      code: 'cn("zt:p-2", "metadata-input-longtext")',
      errors: [
        {
          messageId: "obsidianClass",
          data: { name: "metadata-input-longtext" },
        },
      ],
    },
    {
      code: 'cva("zt:flex", { variants: { kind: { pill: "multi-select-pill" } } })',
      errors: [
        { messageId: "obsidianClass", data: { name: "multi-select-pill" } },
      ],
    },
    {
      code: '<select className="dropdown" />',
      errors: [{ messageId: "obsidianClass", data: { name: "dropdown" } }],
    },
    {
      code: 'cva(["zt:flex", "clickable-icon"])',
      errors: [
        { messageId: "obsidianClass", data: { name: "clickable-icon" } },
      ],
    },
  ],
});

tester.run("class-in-cn", classInCn, {
  valid: [
    'const look = cn("zt:flex zt:p-2")',
    'const look = cn(["zt:flex", open && "zt:p-2"])',
    'const look = cn(base, open ? "zt:p-2" : undefined)',
    'const look = cva("zt:flex", { variants: { kind: { pill: "zt:rounded-full" } } })',
    'const look = { row: cn("zt:flex"), cell: cn("zt:p-2") }',
    "cn(`zt:flex ${extra}`)",
    '<div className="zt:flex zt:p-2" />',
    '<div className={open ? "zt:flex" : "zt:hidden"} />',
    "<div className={`zt:flex ${extra}`} />",
    'const name = "zotlit"',
    "const tag = \"{% include 'cite', zt: zt %}\"",
    'const key = "data-zt-click"',
    'const path = "src/zt:flex"',
  ],
  invalid: [
    {
      code: 'const look = "zt:flex zt:p-2"',
      errors: [{ messageId: "classOutsideCn" }],
    },
    {
      code: 'const look = { row: "zt:flex", cell: "zt:p-2" }',
      errors: [
        { messageId: "classOutsideCn" },
        { messageId: "classOutsideCn" },
      ],
    },
    {
      code: 'const look: Record<string, string> = { a: "zt:flex" }',
      errors: [{ messageId: "classOutsideCn" }],
    },
    {
      code: 'const look = "clickable zt:flex"',
      errors: [{ messageId: "classOutsideCn" }],
    },
    {
      code: "const look = `zt:flex ${extra}`",
      errors: [{ messageId: "classOutsideCn" }],
    },
    {
      code: 'el.createDiv({ cls: "zt:flex" })',
      errors: [{ messageId: "classOutsideCn" }],
    },
    {
      code: 'el.addClass(open ? "zt:flex" : "zt:hidden")',
      errors: [
        { messageId: "classOutsideCn" },
        { messageId: "classOutsideCn" },
      ],
    },
    {
      code: '<Row size="zt:p-2" />',
      errors: [{ messageId: "classOutsideCn" }],
    },
    {
      code: 'merge("zt:flex")',
      errors: [{ messageId: "classOutsideCn" }],
    },
    {
      code: 'cn()("zt:flex")',
      errors: [{ messageId: "classOutsideCn" }],
    },
  ],
});

tester.run("no-setting-in-react", noSettingInReact, {
  valid: ["new SettingsService()", "settings.Setting"],
  invalid: [
    {
      code: "new Setting(el).setName(title)",
      errors: [{ messageId: "setting" }],
    },
  ],
});

const withPrefix = (prefix: string, name: string) => [prefix, name].join(":");
const annotationCardClass = withPrefix(
  "zt",
  "group-has-[:focus-visible:not(.cm-content)]:opacity-100",
);

tester.run("no-ancestor-has-variant", noAncestorHasVariant, {
  valid: [
    'cn("zt:[:where(.zt-annot-card):has(:focus-visible:not(.cm-content))_&]:opacity-100")',
    'cn("zt:group zt:group-focus-visible:opacity-100 zt:group-hover/quote:opacity-100")',
    'cn("zt:in-[.mod-sidedock]:flex")',
    `cn("${withPrefix("zt", "peer-has-checked:opacity-100")}")`,
    'const text = "a group-has-been-made"',
  ],
  invalid: [
    {
      code: `cn("zt:opacity-0 ${annotationCardClass}")`,
      errors: [
        { messageId: "ancestorHas", data: { name: annotationCardClass } },
      ],
    },
    {
      code: `<div className="${withPrefix("zpr", "group-has-checked/row:flex")}" />`,
      errors: [{ messageId: "ancestorHas" }],
    },
    {
      code: `cva("${withPrefix("zt", "in-[.zt-card:has(:focus-visible)]:opacity-100")}")`,
      errors: [{ messageId: "ancestorHas" }],
    },
  ],
});
