import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  constantLogMessage,
  effectLoggingOnly,
} from "./oxlint-plugin-logging.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const repoFile = (path: string) => join("/repo", path);
const filename = repoFile("packages/citations/src/obsidian/example.ts");
const kernelFile = repoFile("packages/plugin-kernel/src/example.ts");

tester.run("effect-logging-only", effectLoggingOnly, {
  valid: [
    {
      code: 'import { Effect } from "effect";\nimport { logServices, withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";\nEffect.runSyncWith(logServices)(Effect.logWarning("Lost").pipe(withLogCategory("views")));',
      filename,
    },
    {
      code: 'import { Console } from "effect";\nConsole.error("Could not apply the log settings");',
      filename,
    },
    {
      code: "console.info(...args);",
      filename: repoFile("packages/plugin-kernel/src/log-console.ts"),
    },
    {
      code: 'console.error("ZotLit worker log port failed:", kind);',
      filename: repoFile(
        "packages/plugin-kernel/src/worker/effect-log-port.ts",
      ),
    },
    {
      code: 'import { getLogger } from "./third-party-logger.ts";',
      filename,
    },
    {
      code: 'console.log("pandoc version");',
      filename: repoFile(
        "packages/citations/src/core/pandoc/filter/zotlit-cite.pandoc.test.ts",
      ),
    },
  ],
  invalid: [
    {
      code: 'import { getLogger } from "@logtape/logtape";',
      filename,
      errors: [{ messageId: "logtape" }],
    },
    {
      code: 'import type { LogRecord } from "@logtape/logtape";',
      filename,
      errors: [{ messageId: "logtape" }],
    },
    {
      code: 'export { configure } from "@logtape/logtape";',
      filename,
      errors: [{ messageId: "logtape" }],
    },
    {
      code: 'const logtape = await import("@logtape/logtape");',
      filename,
      errors: [{ messageId: "logtape" }],
    },
    {
      code: 'import { getLogger } from "@zotlit/plugin-kernel/log.ts";',
      filename,
      errors: [{ messageId: "getLogger" }],
    },
    {
      code: 'import { getLogger } from "#log.ts";',
      filename: kernelFile,
      errors: [{ messageId: "getLogger" }],
    },
    {
      code: 'export { getLogger } from "./log.ts";',
      filename: kernelFile,
      errors: [{ messageId: "getLogger" }],
    },
    {
      code: 'console.log("opened");',
      filename,
      errors: [{ messageId: "console" }],
    },
    {
      code: 'console.error("ZotLit cleanup error:", error);',
      filename: repoFile("packages/plugin-shell/src/obsidian/plugin.ts"),
      errors: [{ messageId: "console" }],
    },
  ],
});

const effect = 'import { Effect } from "effect";\n';

tester.run("constant-log-message", constantLogMessage, {
  valid: [
    {
      code: `${effect}Effect.logWarning("Malformed data").pipe(Effect.annotateLogs({ reason: \`got \${kind}\` }));`,
      filename,
    },
    { code: `${effect}Effect.logInfo(\`Plain text\`);`, filename },
    {
      code: "const Effect = { logInfo };\nEffect.logInfo(`Opened ${path}`);",
      filename,
    },
  ],
  invalid: [
    {
      code: `${effect}Effect.logWarning(\`Malformed data (\${reason})\`);`,
      filename,
      errors: [{ messageId: "template" }],
    },
    {
      code: `${effect}Effect.logError("Could not save", \`at \${path}\`);`,
      filename,
      errors: [{ messageId: "template" }],
    },
    {
      code: `${effect}Effect.logWithLevel("Info")(\`Opened \${path}\`);`,
      filename,
      errors: [{ messageId: "template" }],
    },
    {
      code: 'import * as Fx from "effect/Effect";\nFx.logDebug(`Opened ${path}`);',
      filename,
      errors: [{ messageId: "template" }],
    },
  ],
});
