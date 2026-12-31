import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { loadOxlintConfig } from "./oxlint-configs.ts";
import { writingOf } from "./oxlint-package-writing.ts";
import {
  annotationDesign,
  containerName,
  tooltipAttrs,
} from "./oxlint-plugin-design.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});
const design = [{ messageId: "design" }];
tester.run("annotation-view", annotationDesign, {
  valid: [
    '<div className="zt:[margin-inline-start:4px]" />',
    '<div className="zt:ms-2 zt:text-xs zt:line-clamp-2 zt:leading-normal" aria-label="Open" />',
    '<><div className="zt:line-clamp-2" /><div className="zt:leading-tight" /></>',
    'el.setAttribute("aria-label", "Open")',
    {
      filename: join(import.meta.dirname, "__fixtures__/design/register.ts"),
      code: 'import "./valid.css"',
    },
  ],
  invalid: [
    '<div className="zt:hover:pl-2" />',
    '<div className="zt:text-right" />',
    '<div className="zt:[margin-left:4px]" />',
    '<div className="zt:hover:[right:0]" />',
    '<div className="zt:text-[10px]" />',
    '<div className="zt:uppercase" />',
    '<div className="zt:md:columns-2" />',
    '<div className="zt:transition-all" />',
    '<div className={cn("zt:line-clamp-3", active && "zt:leading-none")} />',
    '<div className="zt:line-clamp-2 zt:leading-tight" />',
    {
      filename: join(import.meta.dirname, "__fixtures__/design/register.ts"),
      code: 'import "./invalid.css"',
      errors: Array.from({ length: 8 }, () => ({ messageId: "design" })),
    },
    {
      filename: join(import.meta.dirname, "__fixtures__/design/register.ts"),
      code: 'import "./apply.css"',
      errors: design,
    },
  ].map((test) =>
    typeof test === "string" ? { code: test, errors: design } : test,
  ),
});

const reader = {
  zotlit: writingOf(
    await loadOxlintConfig("packages/pdf-reader/oxlint.config.ts"),
  ),
};
const headless = {
  zotlit: writingOf(await loadOxlintConfig("packages/ui/oxlint.config.ts")),
};

tester.run("tooltip-attrs", tooltipAttrs, {
  valid: [
    "<button {...tooltipAttrs(label)} />",
    "<Banner title={heading} />",
    "<Chooser.PageHeader title={heading} />",
    "<svg><title>{name}</title></svg>",
    'el.setAttribute("aria-label", label)',
    "setTooltip(el, label)",
    'el.createDiv({ cls: "row", text: label })',
    "const note = { title: label }",
  ],
  invalid: [
    { code: "<div title={label} />", errors: [{ messageId: "jsx" }] },
    { code: "<span {...{ title: label }} />", errors: [{ messageId: "jsx" }] },
    { code: 'el.setAttribute("title", label)', errors: [{ messageId: "dom" }] },
    { code: 'el.setAttr("title", label)', errors: [{ messageId: "dom" }] },
    {
      code: 'const TITLE = "title"; el.setAttribute(TITLE, label)',
      errors: [{ messageId: "dom" }],
    },
    {
      code: "el.createDiv({ title: label })",
      errors: [{ messageId: "dom" }],
    },
    {
      code: 'el.createEl("span", { attr: { title: label } })',
      errors: [{ messageId: "dom" }],
    },
    { code: "el.setAttrs({ title: label })", errors: [{ messageId: "dom" }] },
    {
      code: "<div title={label} />",
      settings: reader,
      errors: [{ message: /^Write aria-label instead/ }],
    },
    {
      code: 'el.setAttribute("title", label)',
      settings: reader,
      errors: [{ message: /^Set aria-label instead/ }],
    },
    {
      code: "<div title={label} />",
      settings: headless,
      errors: [{ message: /^Take aria-label from the props of the part/ }],
    },
  ],
});

const container = [{ messageId: "container" }];
tester.run("container-name", containerName, {
  valid: [
    '<button aria-label="Close" />',
    '<div role="button" aria-label="Close" />',
    '<span {...tooltipAttrs("Drag to reorder")} />',
    '<div role="tablist" aria-labelledby={id} />',
    "<section aria-labelledby={id} />",
    '<li role="tab" aria-label="Fields" />',
    'el.createDiv({ attr: { role: "button", "aria-label": label } })',
  ],
  invalid: [
    '<div role="tablist" aria-label="Tabs" />',
    '<div role="region" {...tooltipAttrs(label)} />',
    '<div role="toolbar group" aria-label={label} />',
    "<section aria-label={label} />",
    "<dl aria-label={label} />",
    "<div contentEditable aria-label={label} />",
    'const REGION = "region"; <div role={REGION} aria-label={label} />',
    '<div {...{ role: "group", "aria-label": label }} />',
    'el.createDiv({ attr: { role: "region", "aria-label": label } })',
    'EditorView.contentAttributes.of({ "aria-label": label })',
  ].map((code) => ({ code, errors: container })),
});
