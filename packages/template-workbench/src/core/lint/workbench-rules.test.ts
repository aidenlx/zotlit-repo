import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import { assertRuleDescriptions } from "@zotlit/config/oxlint-rule-docs";

import plugin, {
  noControllerSourceSlice,
  noCoreScope,
  tooltipOwner,
  unitOrder,
} from "./oxlint-plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run("no-controller-source-slice", noControllerSourceSlice, {
  valid: [
    "controller.sliceText(entrySlice(entry.position))",
    "controller.state.doc.sliceString(range.from, range.to)",
    "caller.source.slice(site.from, site.to)",
    "controller.source",
  ],
  invalid: [
    {
      code: "controller.source.slice(entry.expression.from, entry.expression.to)",
      errors: [{ messageId: "sourceSlice" }],
    },
    {
      code: "editor.controller.source.slice(from, to)",
      errors: [{ messageId: "sourceSlice" }],
    },
  ],
});

const tooltips = [{ messageId: "tooltips" }];

tester.run("tooltip-owner", tooltipOwner, {
  valid: [
    'import { EditorView, showTooltip } from "@codemirror/view";',
    'import type { TooltipConfig } from "@codemirror/view";',
    'import { tooltips } from "./tooltips.ts";\ntooltips();',
    'import * as view from "@codemirror/view";\nview.showTooltip.of(null);',
  ],
  invalid: [
    'import { tooltips } from "@codemirror/view";',
    'import { tooltips as place } from "@codemirror/view";',
    'import * as view from "@codemirror/view";\nview.tooltips({ parent });',
    'import * as view from "@codemirror/view";\nview["tooltips"]({ parent });',
    'export { tooltips } from "@codemirror/view";',
  ].map((code) => ({ code, errors: tooltips })),
});

tester.run("no-core-scope", noCoreScope, {
  valid: [
    "fieldPopupKeyHost.of(host)",
    "view.state.facet(fieldPopupKeyHost)",
    "const scope = view.scope;",
  ],
  invalid: [
    "app.keymap.pushScope(scope);",
    "app.keymap.popScope(scope);",
    'keymap["pushScope"](scope);',
    "const { pushScope } = keymap; const push = keymap.pushScope;",
    "const scope = new Scope(app.scope);",
    "const scope = new obsidian.Scope();",
  ].map((code) => ({
    code,
    errors: code.startsWith("const { pushScope }")
      ? [{ messageId: "scope" }, { messageId: "scope" }]
      : [{ messageId: "scope" }],
  })),
});

const SRC = "/repo/packages/template-workbench/src";
const order = [
  {
    units: ["render", "workbench-ui", "editor", "view"],
    testUnits: ["workbench-ui"],
  },
];
const at = (filename: string, code: string) => ({
  code,
  filename: `${SRC}/${filename}`,
  options: order,
});

tester.run("unit-order", unitOrder, {
  valid: [
    at(
      "obsidian/editor/host.tsx",
      'import { x } from "#obsidian/workbench-ui/index.tsx";',
    ),
    at("obsidian/editor/host.tsx", 'import { x } from "./item-choice.ts";'),
    at("obsidian/feature.ts", 'import { x } from "#desktop/view/view.tsx";'),
    at(
      "core/render/index.test.ts",
      'import { x } from "#obsidian/workbench-ui/problems.ts";',
    ),
    at(
      "obsidian/editor/host.tsx",
      'import { x } from "#obsidian/view/__fixtures__/host.ts";',
    ),
    at(
      "obsidian/editor/host.tsx",
      'import { x } from "@zotlit/notes/desktop/batch/run.ts";',
    ),
  ],
  invalid: [
    {
      ...at(
        "obsidian/workbench-ui/slice-editor.tsx",
        'import { x } from "#obsidian/editor/editor-extension.ts";',
      ),
      errors: [{ messageId: "later" }],
    },
    {
      ...at(
        "obsidian/workbench-ui/model.ts",
        'import type { X } from "#core/editor/selection-data.ts";',
      ),
      errors: [{ messageId: "later" }],
    },
    {
      ...at(
        "obsidian/editor/host.tsx",
        'export * from "@zotlit/template-workbench/desktop/view/open.ts";',
      ),
      errors: [{ messageId: "later" }],
    },
    {
      ...at(
        "obsidian/editor/host.tsx",
        'const open = () => import("#desktop/view/open.ts");',
      ),
      errors: [{ messageId: "later" }],
    },
    {
      ...at(
        "obsidian/editor/host.tsx",
        'type Open = import("#desktop/view/open.ts").Open;',
      ),
      errors: [{ messageId: "later" }],
    },
    {
      ...at("obsidian/editor/host.tsx", 'import { x } from "../view/open.ts";'),
      // A path of the system that runs the test: on Windows, it starts with a drive letter.
      filename: join(import.meta.dirname, "../../obsidian/editor/host.tsx"),
      errors: [{ messageId: "later" }],
    },
    {
      ...at(
        "obsidian/editor/host.tsx",
        'import { x } from "#obsidian/feature.ts";',
      ),
      errors: [{ messageId: "later" }],
    },
    {
      ...at(
        "core/render/index.test.ts",
        'import { x } from "#obsidian/editor/host.tsx";',
      ),
      errors: [{ messageId: "later" }],
    },
    {
      ...at(
        "obsidian/editor/host.tsx",
        'import { x } from "#obsidian/sidebar/panel.tsx";',
      ),
      errors: [{ messageId: "unknown" }],
    },
    {
      ...at("obsidian/sidebar/panel.tsx", "export const x = 1;"),
      errors: [{ messageId: "unknown" }],
    },
  ],
});

it("each rule states what it rejects in meta.docs.description", () => {
  assertRuleDescriptions([plugin]);
});
