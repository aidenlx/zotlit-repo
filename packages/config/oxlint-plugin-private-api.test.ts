import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { hostTypeOwner } from "./oxlint-plugin-private-api.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
const repo = join(import.meta.dirname, "../..");
const filename = join(repo, "packages/notes/src/obsidian/host.ts");
const errors = [{ messageId: "hostTypeOwner" }];
const hostExamples = [
  'declare module "obsidian" { interface MetadataCache { initialized: boolean; on(name: "initialized", callback: () => any, ctx?: any): EventRef; } }',
  'declare module "obsidian" { interface WorkspaceLeaf { updateHeader(): void; recordHistory(state: unknown): void; } }',
  'declare module "obsidian" { interface App { embedRegistry?: Partial<EmbedRegistry>; } }',
];

tester.run("host-type-owner", hostTypeOwner, {
  valid: [
    ...hostExamples.map((code) => ({
      code,
      filename: join(repo, "packages/obsidian-kit/src/typings/workspace.d.ts"),
    })),
    ...[
      "packages/obsidian-kit/src/profile-recovery.ts",
      "packages/notes/src/obsidian/template/workbench-recovery.ts",
      "packages/obsidian-kit/src/menu-events.ts",
    ].map((path) => ({
      code: readFileSync(join(repo, path), "utf8"),
      filename: join(repo, path),
    })),
    {
      code: 'declare module "obsidian" { interface Workspace { on(name: "zotlit:open", callback: () => void): EventRef; } }',
      filename,
    },
    {
      code: 'declare module "./menu-events.ts" { interface ZotLitMenuEvents { "zotlit:menu": Info; } }',
      filename,
    },
    {
      code: "interface WorkspaceShape { readWorkspaceFile(): unknown; }",
      filename,
    },
  ],
  invalid: [
    ...hostExamples.map((code, index) => ({
      code,
      filename:
        index === 0
          ? join(repo, "apps/obsidian/src/typings/obsidian-ex.d.ts")
          : filename,
      errors,
    })),
    {
      code: 'declare module "obsidian" { interface Workspace { on(name: "quick-preview", callback: () => void): EventRef; } }',
      filename,
      errors,
    },
    {
      code: 'declare module "obsidian" { interface Workspace { on(name: string, callback: () => void): EventRef; } }',
      filename,
      errors,
    },
    {
      code: 'declare module "obsidian" { interface Workspace { on(name: "zotlit:open", callback: () => void): EventRef; getActiveFileView(): FileView; } }',
      filename,
      errors,
    },
    {
      code: 'declare module "obsidian" { interface Workspace extends PrivateWorkspace { on(name: "zotlit:open", callback: () => void): EventRef; } }',
      filename,
      errors,
    },
    {
      code: 'declare module "obsidian" { interface Workspace { on<E extends ZotLitMenuEvent>(name: E, callback: () => void): EventRef; } }',
      filename,
      errors,
    },
    ...hostExamples.map((code) => ({
      code,
      filename: join(repo, "packages/obsidian-kit/src/typings/accidental.ts"),
      errors,
    })),
  ],
});
