import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { regex } from "@zotlit/config/regex";

import { loadOxlintConfig } from "./oxlint-configs.ts";
import { writingOf } from "./oxlint-package-writing.ts";
import {
  classInCn,
  nativeControlLayout,
  noAncestorHasVariant,
  noHiddenAttribute,
  noObsidianClass,
  noOpenHasArgument,
  noRawInset,
  noSettingInReact,
  styleProperty,
  uiRoot,
} from "./oxlint-plugin-obsidian-css.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: {
    parserOptions: { lang: "tsx", ecmaFeatures: { jsx: true } },
  },
});

const reader = {
  zotlit: writingOf(
    await loadOxlintConfig("packages/pdf-reader/oxlint.config.ts"),
  ),
};
const names = (name: string) => ({
  message: regex(`"${RegExp.escape(name)}"`),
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
      errors: [names("clickable-icon")],
    },
    {
      code: "<div className={`setting-item ${extra}`} />",
      errors: [names("setting-item")],
    },
    {
      code: 'cn("zt:p-2", primary && "mod-cta")',
      errors: [names("mod-cta")],
    },
    {
      code: '<p className={cn("setting-item-description")} />',
      errors: [names("setting-item-description")],
    },
    {
      code: 'const chipIcon = "clickable-icon zt:p-1"',
      errors: [names("clickable-icon")],
    },
    {
      code: '<div className="bases-td zt:flex" />',
      errors: [names("bases-td")],
    },
    {
      code: 'cn("zt:p-2", "metadata-input-longtext")',
      errors: [names("metadata-input-longtext")],
    },
    {
      code: 'cva("zt:flex", { variants: { kind: { pill: "multi-select-pill" } } })',
      errors: [names("multi-select-pill")],
    },
    {
      code: '<select className="dropdown" />',
      errors: [names("dropdown")],
    },
    {
      code: 'cva(["zt:flex", "clickable-icon"])',
      errors: [names("clickable-icon")],
    },
    {
      code: '<button className="mod-cta" />',
      settings: reader,
      errors: [
        {
          message:
            /with zpr: utilities over Obsidian's variables, or use the wrapper in packages\/pdf-reader\/src\/core\/chrome\/native\/ \("Choose a control"/,
        },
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
    {
      code: "new Setting(el)",
      settings: reader,
      errors: [
        {
          message:
            /the control from packages\/pdf-reader\/src\/core\/chrome\/native\/, and zpr: utilities/,
        },
      ],
    },
  ],
});

// The class of the Annotation View card that 2.2.4 shipped, which made each
// insert restyle the whole page.
const annotationCardClass =
  "zt:group-has-[:focus-visible:not(.cm-content)]:opacity-100";

// The arbitrary variant that replaced it: its argument holds :not(), so each
// insert still walks up to the card.
const annotationCardVariant =
  "zt:[:where(.zt-annot-card):has(:focus-visible:not(.cm-content))_&]:opacity-100";

tester.run("no-ancestor-has-variant", noAncestorHasVariant, {
  valid: [
    'cn("zt:[:where(.zt-annot-card):where(:has(:focus-visible)):not(:has(.cm-content:focus-visible))_&]:opacity-100")',
    'cn("zt:group zt:group-focus-visible:opacity-100 zt:group-hover/quote:opacity-100")',
    'cn("zt:in-[.mod-sidedock]:flex zt:not-in-[.is-mobile]:flex")',
    'cn("zt:has-checked:bg-muted zt:*:has-checked:flex")',
    'const text = "a group-has-been-made"',
  ],
  invalid: [
    {
      code: `cn("zt:opacity-0 ${annotationCardClass}")`,
      errors: [names(annotationCardClass)],
    },
    {
      code: 'cn("zpr:group-has-checked:flex")',
      settings: reader,
      errors: [{ message: /zpr:\[:where\(\.zpr-owner\)/ }],
    },
    ...[
      '<div className="zpr:group-has-checked/row:flex" />',
      'cva("zt:in-[.zt-card:has(:focus-visible)]:opacity-100")',
      'cn("zt:peer-has-checked:opacity-100")',
      'cn("zt:group-not-has-checked:opacity-100")',
      'cn("zt:not-group-has-checked:opacity-100")',
      'cn("zt:not-in-[.zt-card:has(.zt-open)]:hidden")',
      'cn("zt:has-checked:*:opacity-100")',
      'cn("zt:has-[.zt-open]:**:opacity-100")',
    ].map((code) => ({ code, errors: [{ messageId: "ancestorHas" }] })),
  ],
});

tester.run("no-open-has-argument", noOpenHasArgument, {
  valid: [
    'cn("zt:[:where(.zt-annot-card):where(:has(:focus-visible)):not(:has(.cm-content:focus-visible))_&]:opacity-100")',
    'cn("zt:has-checked:bg-muted zt:has-[.zt-open]:flex zt:has-[>.zt-query-note]:m-0")',
    'cn("zt:data-invalid:ring-(--background-modifier-error)")',
    'cn("zt:has-[:nth-child(odd)]:flex")',
  ],
  invalid: [
    {
      code: `cn("${annotationCardVariant}")`,
      errors: [names(annotationCardVariant)],
    },
    {
      code: 'cn("zpr:has-aria-invalid:flex")',
      settings: reader,
      errors: [{ message: /read it with zpr:data-\*:/ }],
    },
    ...[
      'cn("zt:[&:has([aria-invalid=true])]:ring-(--background-modifier-error)")',
      'cn("zt:not-has-[[aria-invalid=true]]:hover:border-border-hover")',
      'cn("zt:has-[[data-library-card]:not([hidden])]:min-h-[min(36rem,100%)]")',
      'cn("zt:has-aria-invalid:border-(--text-error)")',
      'cn("zt:has-data-open:flex")',
      'cn("zt:has-[input]:flex")',
      'cn("zt:has-[>label]:flex")',
      'cn("zt:has-[.zt-row_span]:flex")',
      'cn("zt:has-[:is(.zt-a,li)]:flex")',
      'cn("zt:has-[*]:flex")',
    ].map((code) => ({ code, errors: [{ messageId: "openArgument" }] })),
  ],
});

tester.run("style-property", styleProperty, {
  valid: [
    '<div style={{ "--zt-annot-color": color }} />',
    'const shown = open ? ({ "--zt-panel-width": width } as CSSProperties) : undefined; <div style={shown} />',
    "<div style={{ color }} />",
    'swatch.style.setProperty("--zt-annot-color", color)',
    'const COLUMN_WIDTH = "--zt-column-width"; th.style.setProperty(COLUMN_WIDTH, width)',
    'const { style } = el; style.setProperty(vertical ? "--zt-panel-height" : "--zt-panel-width", size)',
    "el.style.setProperty(`--zt-${name}`, value)",
    'el.style.setProperty("font-variant", "small-caps")',
    "pane.style.setProperty(this.property, width)",
    'area.setCssProps({ "--zt-text-draft-left": left, top })',
  ],
  invalid: [
    {
      code: 'el.style.setProperty("--gap", gap)',
      errors: [{ messageId: "property", data: { name: "--gap" } }],
    },
    {
      code: 'el.setCssProps({ "--gap": gap, left })',
      errors: [{ messageId: "property", data: { name: "--gap" } }],
    },
    {
      code: 'const GAP = "--gap"; const { style } = el; style.setProperty(GAP, gap)',
      errors: [{ messageId: "property", data: { name: "--gap" } }],
    },
    {
      code: "el.style.setProperty(`--row-${index}`, height)",
      errors: [{ messageId: "property", data: { name: "--row-" } }],
    },
    {
      code: '<div style={{ "--annot-color": color }} />',
      errors: [{ messageId: "property", data: { name: "--annot-color" } }],
    },
    {
      code: 'const vars = { "--icon-size": size }; <i style={vars as CSSProperties} />',
      errors: [{ messageId: "property", data: { name: "--icon-size" } }],
    },
    {
      code: 'const base = { "--gap": gap }; <i style={{ ...base, "--zt-gap": gap }} />',
      errors: [{ messageId: "property", data: { name: "--gap" } }],
    },
    {
      code: "<i style={{ [`--row`]: height }} />",
      errors: [{ messageId: "property", data: { name: "--row" } }],
    },
  ],
});

tester.run("native-control-layout", nativeControlLayout, {
  valid: [
    '<button className="zt:flex zt:w-full zt:mt-2 zt:gap-1" />',
    '<button className="zt:[&_svg]:size-4 zt:*:p-1" />',
    '<button className="zt:text-sm zt:text-start zt:text-(length:--font-ui-small)" />',
    '<div className="zt:bg-muted zt:p-2 zt:rounded-sm" />',
    '<Button className="zt:p-2" />',
    'el.createEl("div", { cls: "zt:p-2" })',
    'el.createEl("button", { cls: "zt:flex" })',
    'text.inputEl.addClass("zt:w-full")',
  ],
  invalid: [
    {
      code: '<button className="zt:bg-muted zt:flex" />',
      errors: [
        {
          messageId: "appearance",
          data: { element: "button", name: "zt:bg-muted" },
        },
      ],
    },
    {
      code: '<input className={cn("zt:w-full", open && "zt:rounded-sm")} />',
      errors: [
        {
          messageId: "appearance",
          data: { element: "input", name: "zt:rounded-sm" },
        },
      ],
    },
    {
      code: 'const look = cn("zt:hover:bg-(--background-modifier-hover)"); <select className={look} />',
      errors: [
        {
          messageId: "appearance",
          data: {
            element: "select",
            name: "zt:hover:bg-(--background-modifier-hover)",
          },
        },
      ],
    },
    {
      code: "<textarea className={`zt:border-0 ${extra}`} />",
      errors: [
        {
          messageId: "appearance",
          data: { element: "textarea", name: "zt:border-0" },
        },
      ],
    },
    {
      code: '<button className="zt:px-2 zt:h-8 zt:text-(--text-accent)" />',
      errors: [
        {
          messageId: "appearance",
          data: { element: "button", name: "zt:px-2" },
        },
        {
          messageId: "appearance",
          data: { element: "button", name: "zt:h-8" },
        },
        {
          messageId: "appearance",
          data: { element: "button", name: "zt:text-(--text-accent)" },
        },
      ],
    },
    {
      code: 'el.createEl("button", { cls: cn("zt:p-2") })',
      errors: [
        {
          messageId: "appearance",
          data: { element: "button", name: "zt:p-2" },
        },
      ],
    },
    {
      code: 'text.inputEl.addClasses(["zt:w-full", "zt:bg-transparent"])',
      errors: [
        {
          messageId: "appearance",
          data: { element: "inputEl", name: "zt:bg-transparent" },
        },
      ],
    },
    {
      code: 'button.buttonEl.classList.add("zt:rounded-full")',
      errors: [
        {
          messageId: "appearance",
          data: { element: "buttonEl", name: "zt:rounded-full" },
        },
      ],
    },
  ],
});

tester.run("no-hidden-attribute", noHiddenAttribute, {
  valid: [
    "button.buttonEl.toggle(action !== null)",
    'el.createDiv({ attr: { "aria-hidden": "true" } })',
    "const panel = { hidden: false }",
  ],
  invalid: [
    {
      code: "button.buttonEl.hidden = line.action === null",
      errors: [{ messageId: "hidden" }],
    },
    {
      code: 'el.createDiv({ attr: { "data-card": "", hidden: "" } })',
      errors: [{ messageId: "hidden" }],
    },
    {
      code: 'el.toggleAttribute("hidden", !open)',
      errors: [{ messageId: "hidden" }],
    },
  ],
});

tester.run("no-raw-inset", noRawInset, {
  valid: [
    'cn("zt:mb-(--zotlit-covered-bottom) zt:pt-(--safe-area-inset-top)")',
    'el.setCssProps({ "--zt-keyboard-height": "0px" })',
  ],
  invalid: [
    ...[
      'cn("zt:mb-[calc(var(--native-toolbar-clearance)-var(--keyboard-height))]")',
      "cn(`zt:pb-(--safe-area-inset-bottom) ${extra}`)",
      'style.paddingTop = "env( safe-area-inset-top)"',
    ].map((code) => ({ code, errors: [{ messageId: "rawInset" }] })),
    {
      code: 'const inset = "--keyboard-height"',
      settings: reader,
      errors: [{ message: /and ReaderHost\.lowerEdge .+ in code/ }],
    },
  ],
});

tester.run("ui-root", uiRoot, {
  valid: [
    'import { ItemView } from "obsidian"; class View extends ItemView { onOpen() { this.contentEl.addClass("zt-root"); } }',
    'import { Modal } from "obsidian"; class Dialog extends Modal { onOpen() { frameDialog(this); } }',
    'import { TextFileView } from "obsidian"; class View extends TextFileView { onload() { this.contentEl.addClass("zt-root", "zt-query-file"); } }',
    'import { HoverPopover } from "@zotlit/obsidian-kit/hover-popover.ts"; class Popup extends HoverPopover { constructor() { super(); this.hoverEl.addClasses(["zt-root zt-popup"]); } }',
    'import { SuggestModal } from "obsidian"; class Picker extends SuggestModal {}',
    "class View extends Base {}",
    'import { Modal } from "obsidian"; function open(app) { const modal = new Modal(app); modal.contentEl.addClass("zt-root"); }',
  ],
  invalid: [
    {
      code: 'import { ItemView } from "obsidian"; class View extends ItemView { onOpen() { createRoot(this.contentEl); } }',
      errors: [{ messageId: "root", data: { name: "ItemView" } }],
    },
    {
      code: 'import { ItemView as Base } from "obsidian"; export default class extends Base { /* zt-root */ }',
      errors: [{ messageId: "root", data: { name: "ItemView" } }],
    },
    {
      code: 'import { FileView } from "obsidian"; const View = class extends FileView { onOpen() { this.contentEl.addClass("zt-rooted"); } };',
      errors: [{ messageId: "root", data: { name: "FileView" } }],
    },
    {
      code: 'import { SingletonHoverPopover } from "@zotlit/obsidian-kit/singleton-hover-popover.ts"; class Popup extends SingletonHoverPopover {}',
      errors: [{ messageId: "root", data: { name: "SingletonHoverPopover" } }],
    },
    {
      code: 'import { Modal } from "obsidian"; function open(app) { const modal = new Modal(app); modal.open(); }',
      errors: [{ messageId: "root", data: { name: "Modal" } }],
    },
  ],
});
