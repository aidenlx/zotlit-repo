import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noCrossWindowInstanceof,
  noGlobalResizeObserver,
  noGlobalTimer,
  noHtmlPopover,
} from "./oxlint-plugin-popout-windows.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run("no-cross-window-instanceof", noCrossWindowInstanceof, {
  valid: [
    "node.instanceOf(HTMLElement)",
    "event.instanceOf(MouseEvent)",
    "value instanceof DomainEvent",
    "node instanceof node.win.HTMLElement",
  ],
  invalid: [
    {
      code: "node instanceof HTMLElement",
      errors: [
        {
          messageId: "crossWindow",
          data: {
            type: "HTMLElement",
            replacement: "node.instanceOf(HTMLElement)",
          },
        },
      ],
    },
    {
      code: "event instanceof MouseEvent",
      errors: [
        {
          messageId: "crossWindow",
          data: {
            type: "MouseEvent",
            replacement: "event.instanceOf(MouseEvent)",
          },
        },
      ],
    },
    {
      code: "target instanceof Node",
      errors: [
        {
          messageId: "crossWindow",
          data: { type: "Node", replacement: "target.instanceOf(Node)" },
        },
      ],
    },
    {
      code: "button instanceof HTMLButtonElement",
      errors: [
        {
          messageId: "crossWindow",
          data: {
            type: "HTMLButtonElement",
            replacement: "button.instanceOf(HTMLButtonElement)",
          },
        },
      ],
    },
    {
      code: "(event.target ?? node) instanceof HTMLSelectElement",
      errors: [
        {
          messageId: "crossWindow",
          data: {
            type: "HTMLSelectElement",
            replacement: "(event.target ?? node).instanceOf(HTMLSelectElement)",
          },
        },
      ],
    },
    {
      code: "event instanceof CustomEvent",
      errors: [
        {
          messageId: "crossWindow",
          data: {
            type: "CustomEvent",
            replacement: "event.instanceOf(CustomEvent)",
          },
        },
      ],
    },
  ],
});

tester.run("no-global-timer", noGlobalTimer, {
  valid: [
    "node.win.setTimeout(save, 250)",
    "activeWindow.requestAnimationFrame(paint)",
    "pending.win.clearTimeout(pending.timer)",
    "timers.setTimeout(save, 250)",
  ],
  invalid: [
    {
      code: "window.setTimeout(save, 250)",
      errors: [{ messageId: "globalTimer", data: { name: "setTimeout" } }],
    },
    {
      code: "clearTimeout(timer)",
      errors: [{ messageId: "globalTimer", data: { name: "clearTimeout" } }],
    },
    {
      code: "requestAnimationFrame(paint)",
      errors: [
        { messageId: "globalTimer", data: { name: "requestAnimationFrame" } },
      ],
    },
    {
      code: "globalThis.setInterval(poll, 1000)",
      errors: [{ messageId: "globalTimer", data: { name: "setInterval" } }],
    },
  ],
});

tester.run("no-global-resize-observer", noGlobalResizeObserver, {
  valid: [
    "observeResize(el, [el], measure)",
    "new (el.win as typeof window).ResizeObserver(measure)",
    "const { ResizeObserver } = win as typeof window; new ResizeObserver(measure)",
    "new MutationObserver(changed)",
    "new (el.ownerDocument.defaultView as typeof window).ResizeObserver(measure)",
    "function f(activeWindow: typeof window) { new activeWindow.ResizeObserver(measure) }",
  ],
  invalid: [
    {
      code: "new ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
    {
      code: "new window.ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
    {
      code: "new globalThis.ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
    {
      code: "new self.ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
    {
      code: "new (activeWindow as typeof window).ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
    {
      code: "new (window as Window & typeof globalThis).ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
    {
      code: "new activeDocument.defaultView!.ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
    {
      code: "const { ResizeObserver } = activeWindow as typeof window; new ResizeObserver(measure)",
      errors: [{ messageId: "globalResizeObserver" }],
    },
  ],
});

const jsxTester = new RuleTester({
  languageOptions: {
    parserOptions: { lang: "tsx", ecmaFeatures: { jsx: true } },
  },
});

jsxTester.run("no-html-popover", noHtmlPopover, {
  valid: [
    "handlers.showPopover({ citekey })",
    "const host = { popover: FieldsPopover };",
    "<Workbench fieldsPopover={FieldsPopover} />",
    'el.setAttribute("aria-haspopup", "menu")',
    "el.dataset.popover = 'open'",
  ],
  invalid: [
    {
      code: "<div popover />",
      errors: [{ messageId: "topLayer" }],
    },
    {
      code: '<div popover="manual" />',
      errors: [{ messageId: "topLayer" }],
    },
    {
      code: "panel.togglePopover()",
      errors: [{ messageId: "topLayer" }],
    },
    {
      code: 'panel.setAttribute("popover", "auto")',
      errors: [{ messageId: "topLayer" }],
    },
    {
      code: 'panel.popover = "auto"',
      errors: [{ messageId: "topLayer" }],
    },
  ],
});
