import preact from "@preact/preset-vite";
import { fileURLToPath } from "node:url";

import { buildConstants, defineConfig } from "@zotlit/config/vitest";
import { effectEntry } from "@zotlit/plugin-kernel/vite";

import {
  obsidianMock,
  obsidianSetupFile,
  reactDependents,
} from "./vitest.preset.ts";

export default defineConfig({
  resolve: {
    alias: {
      obsidian: obsidianMock,
    },
  },
  define: buildConstants,
  plugins: [
    effectEntry("renderer", {
      vitest: true,
      scopes: [fileURLToPath(new URL("./src/", import.meta.url))],
    }),
    preact(),
  ],
  test: {
    environment: "node",
    clearMocks: true,
    server: {
      deps: {
        inline: reactDependents(import.meta.dirname),
      },
    },
    setupFiles: [obsidianSetupFile],
    globalSetup: [
      fileURLToPath(
        import.meta.resolve("@zotlit/plugin-messages/vitest-setup"),
      ),
    ],
    projects: [
      {
        extends: true,
        test: {
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
          exclude: ["src/**/*.dom.test.{ts,tsx}"],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          include: ["src/**/*.dom.test.{ts,tsx}"],
          environment: "happy-dom",
        },
      },
    ],
  },
});
