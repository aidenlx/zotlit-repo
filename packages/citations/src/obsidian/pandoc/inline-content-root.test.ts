import type { Inlines } from "#worker/citation-engine/ast.ts";
import { describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

function emptyContainer(): Element {
  let held: unknown[] = [];
  return stubService<Element>("Element", {
    hasChildNodes: () => held.length > 0,
    replaceChildren: (...nodes: unknown[]) => {
      held = nodes;
    },
  });
}

const logRecords: { level: string; message: string; fields: unknown }[] = [];

describe("renderInlineContent", () => {
  const nodes: Inlines = [{ t: "Str", c: "A study" }];

  it("reports a render that left the container empty", async () => {
    vi.resetModules();
    vi.doMock("react-dom/client", () => ({
      createRoot: () => ({ render: () => {}, unmount: () => {} }),
    }));
    try {
      const deferred = await import("./inline-content.tsx");
      const freshLogs =
        await import("@zotlit/plugin-kernel/__fixtures__/log-capture.ts");
      using _forwarding = freshLogs.forwardLogRecords((record) => {
        logRecords.push({
          level: record.level,
          message: record.rawMessage,
          fields: record.properties,
        });
      });
      const container = emptyContainer();

      deferred.renderInlineContent(container, { nodes });

      expect(logRecords).toEqual([
        {
          level: "error",
          message: "Detached render left the container empty",
          fields: { inlines: nodes.length },
        },
      ]);
    } finally {
      vi.doUnmock("react-dom/client");
      vi.resetModules();
    }
  });

  it("clears the container through the root that drew it, as react-dom requires", async () => {
    vi.resetModules();
    const drawnBy = new WeakMap<Element, object>();
    vi.doMock("react-dom/client", () => ({
      createRoot: (container: Element) => {
        const root = {
          render: () => {
            drawnBy.set(container, root);
            container.replaceChildren("drawn");
          },
          unmount: () => {
            if (drawnBy.get(container) === root) container.replaceChildren();
          },
        };
        return root;
      },
    }));
    try {
      const deferred = await import("./inline-content.tsx");
      const container = emptyContainer();

      deferred.renderInlineContent(container, { nodes });
      deferred.renderInlineContent(container, { nodes });
      deferred.unmountInlineContent(container);

      expect(container.hasChildNodes()).toBe(false);
    } finally {
      vi.doUnmock("react-dom/client");
      vi.resetModules();
    }
  });
});
