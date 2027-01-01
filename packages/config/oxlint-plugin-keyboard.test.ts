import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import {
  imeGuard,
  noKeyEventProperty,
  noLayerCheck,
} from "./oxlint-plugin-keyboard.ts";

RuleTester.describe = (name, fn) => {
  describe(name, fn);
};
RuleTester.it = (name, fn) => {
  it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});

const layerCheck = [{ messageId: "layerCheck" }];

tester.run("no-layer-check", noLayerCheck, {
  valid: [
    '<div onKeyDown={(e) => { if (e.target.closest("input, textarea, [contenteditable], .cm-editor")) return; }} />',
    '<div onKeyDown={(e) => { if (e.target.closest(\'[role="listbox"], [role="combobox"]\')) return; }} />',
    "<div onKeyDown={(e) => { if (inTextEntry(e.target)) return; }} />",
    'const parent = dom.closest("[popover]") ?? dom.ownerDocument.body;',
    '<div onClick={(e) => e.target.closest(".menu")} />',
    'el.addEventListener("focusout", (e) => e.relatedTarget?.closest(".modal-container"));',
    "this.register(() => el.querySelector('.menu')?.remove());",
    "<div onKeyDown={(e) => e.target.closest(selectorFor(e))} />",
  ],
  invalid: [
    {
      code: '<section onKeyDown={(event) => { if ((event.target as Element).closest("[popover]")) return; }} />',
      errors: layerCheck,
    },
    {
      code: 'el.addEventListener("keydown", (e) => { if (e.target.matches(":popover-open")) return; });',
      errors: layerCheck,
    },
    {
      code: 'registerDomEvent(el, "keyup", function (e) { if (el.querySelector(\'[aria-expanded="true"]\')) return; });',
      errors: layerCheck,
    },
    {
      code: 'scope.register(["Mod"], "Z", () => { if (doc.querySelector(".suggestion-container")) return; });',
      errors: layerCheck,
    },
    {
      code: 'registerKeymap(scope, [], "Escape", (e) => { if (e.target.closest(".modal, .menu")) return; });',
      errors: layerCheck,
    },
    {
      code: 'registerKeymap(scope, [], "Enter", (e) => { const open = items.some((el) => el.hasClass("has-active-menu")); });',
      errors: layerCheck,
    },
    {
      code: '<div onKeyDown={(e) => { if (trigger.classList.contains("is-open")) return; }} />',
      errors: layerCheck,
    },
    {
      code: '<div onKeyUp={(e) => { if (e.target.getAttribute("aria-haspopup")) return; }} />',
      errors: layerCheck,
    },
    {
      code: 'const OWN_KEYS = \'button, [role="menu"], [role="menuitem"]\';\nscope.register([], "Enter", (e) => { if (e.target.closest(OWN_KEYS)) return; });',
      errors: layerCheck,
    },
    {
      code: "const MENU = 'menuitem';\nscope.register([], 'Enter', (e) => e.target.closest(`[role=\"${MENU}\"]`));",
      errors: layerCheck,
    },
  ],
});

const keyEventProperty = [{ messageId: "keyEventProperty" }];

tester.run("no-key-event-property", noKeyEventProperty, {
  valid: [
    "if (composing(event)) return;",
    'const init = { key: "Escape", isComposing: true };',
    "const code = event.code;",
  ],
  invalid: [
    { code: "if (event.isComposing) return;", errors: keyEventProperty },
    {
      code: "if (event.nativeEvent.keyCode === 229) return;",
      errors: keyEventProperty,
    },
    { code: "const key = event.which;", errors: keyEventProperty },
    { code: "const { isComposing } = event;", errors: keyEventProperty },
  ],
});

const unguarded = [{ messageId: "composing" }];

tester.run("ime-guard", imeGuard, {
  valid: [
    '<input onKeyDown={(e) => { if (composing(e)) return; if (e.key === "Enter") save(); }} />',
    '<input onKeyDown={unlessComposing((e) => { if (e.key === "Escape") close(); })} />',
    '<input onKeyDown={(e) => { if (e.key === "ArrowDown") next(); }} />',
    '<button onKeyDown={(e) => { if (e.key === "Enter") open(); }} />',
    '<SearchInput onKeyDown={(e) => { if (e.key === "Escape") close(); }} />',
    'const onKey = (e) => { if (composing(e) || e.key !== "Enter") return; save(); };\n<textarea onKeyDown={onKey} />;',
    'const area = win.createEl("textarea");\nconst scope = new Scope(app.scope);\nscope.register([], "Escape", (e) => { if (composing(e)) return; finish(); });\nholdScopeWhileFocused(area, scope, { keymap });',
    'const button = win.createEl("button");\nconst scope = new Scope(app.scope);\nscope.register([], "Enter", () => button.click());\nholdScopeWhileFocused(button, scope, { keymap });',
    'const area = win.createEl("textarea");\nconst scope = new Scope(app.scope);\nconst menuKeys = new Scope(app.scope);\nmenuKeys.register([], "Escape", () => menu.hide());\nholdScopeWhileFocused(area, scope, { keymap });',
    {
      code: '<input onKeyDown={(e) => e.key === "Enter" && save()} />',
      filename: "/repo/packages/ui/src/field.test.tsx",
    },
  ],
  invalid: [
    '<input onKeyDown={(e) => e.key === "Enter" && save()} />',
    '<textarea onKeyDownCapture={(e) => { switch (e.key) { case "Escape": close(); } }} />',
    '<div contentEditable onKeyDown={function (e) { if (e.key === "Enter") e.preventDefault(); }} />',
    'const onKey = (e) => { if (e.key === "Escape") close(); };\n<input onKeyDown={onKey} />;',
    'function onKey(e) { if (e.key === "Enter") save(); }\n<input onKeyDown={onKey} />;',
    'const area = win.createEl("textarea");\nconst scope = new Scope(app.scope);\nscope.register([], "Escape", () => finish());\nholdScopeWhileFocused(area, scope, { keymap });',
  ].map((code) =>
    typeof code === "string" ? { code, errors: unguarded } : code,
  ),
});
