import { win32 } from "node:path";
import type { Plugin } from "vite";
import { expect, test, vi } from "vitest";

import { effectEntry, effectEntryCheck } from "./effect-entry.ts";

vi.mock("node:path", async (importOriginal) => {
  const { win32 } = await importOriginal<typeof import("node:path")>();
  return { ...win32, default: win32 };
});

const viteId = (path: string) => path.replaceAll("\\", "/");
const src = viteId(win32.resolve(import.meta.dirname, "../src"));

function hook<T>(plugin: Plugin, name: "resolveId" | "generateBundle"): T {
  return plugin[name] as T;
}

test("on Windows, plugin code resolves Effect to the kernel wrapper", () => {
  const resolveId = hook<(id: string, importer: string) => string | null>(
    effectEntry("renderer"),
    "resolveId",
  );

  expect(resolveId.call({}, "effect/Effect", `${src}/clock.ts?v=1`)).toBe(
    `${src}/effect-runtime.ts`,
  );
  expect(
    resolveId.call({}, "effect/Effect", `${src}/effect-runtime.ts`),
  ).toBeNull();
});

test("on Windows, the check accepts an entry chunk that runs the wrapper", () => {
  const generateBundle = hook<(options: unknown, bundle: unknown) => void>(
    effectEntryCheck("renderer"),
    "generateBundle",
  );
  const chunk = (moduleIds: string[]) => ({
    "main.js": { type: "chunk", isEntry: true, fileName: "main.js", moduleIds },
  });
  const context = {
    error: (message: string) => {
      throw new Error(message);
    },
  };

  expect(() =>
    generateBundle.call(context, {}, chunk([`${src}/effect-runtime.ts`])),
  ).not.toThrow();
  expect(() =>
    generateBundle.call(
      context,
      {},
      chunk([`${src}/effect-runtime.ts`, `${src}/effect-worker-runtime.ts`]),
    ),
  ).toThrow("includes");
});
