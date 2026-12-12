import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

const BUILD = "node apps/obsidian/scripts/attachment-store-phone/build.ts";
const PLATFORMS = ["android", "ios"] as const;
const DEVICES = { android: "pixel", ios: "iphone" } as const;

const { platform, many } = await yargs(hideBin(process.argv))
  .command("$0 <platform>", false, (command) =>
    command.positional("platform", {
      describe: "the platform of the held device",
      choices: PLATFORMS,
      demandOption: true,
    }),
  )
  .option("many", {
    type: "number",
    describe:
      "instead: store this many files of 1 KiB in the probe's folder, then in a new Worker count them, evict all but 100, open one more, and clear the folder",
  })
  .usage(
    "$0 <platform>\n\nRuns the attachment store probe on a held device: the write phase, app:reload, then the read phase.",
  )
  .epilogue(
    [
      `Build the probe first: ${BUILD}`,
      "",
      ...PLATFORMS.map(
        (name) =>
          `  pnpm device-slot run --device ${DEVICES[name]} -- node apps/obsidian/scripts/attachment-store-phone/run.ts ${name}`,
      ),
    ].join("\n"),
  )
  .strict()
  .help()
  .parse();

/** The variable that pnpm device-slot run sets to the held device of the platform. */
const held =
  platform === "ios"
    ? ({ platform: "ios", variable: "PYMOBILEDEVICE3_UDID" } as const)
    : ({ platform: "android", variable: "ANDROID_SERIAL" } as const);
if (!process.env[held.variable]) {
  process.stderr.write(
    `run.ts ${held.platform} runs inside a hold of the ${DEVICES[held.platform]}, and reaches only the held device:\n  pnpm device-slot run --device ${DEVICES[held.platform]} -- node apps/obsidian/scripts/attachment-store-phone/run.ts ${held.platform}\n`,
  );
  process.exit(2);
}

const root = await getWorkspaceRoot(import.meta.dirname);
const probePath = join(root, ".scratch", "attachment-store-phone", "probe.js");
const probe = await readFile(probePath, "utf8").catch((error: unknown) => {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  throw new Error(`${probePath} is missing; build the probe first: ${BUILD}`);
});
const evalScript = join(
  root,
  ".agents/skills/obsidian-debug-mobile/scripts/eval.mjs",
);

/** Evaluates the expression with eval.mjs, which finds the held device by the token of the hold. */
function evaluate(step: string, expression: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [evalScript, "-", "--seconds", "120"],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 && !out.startsWith("ERROR")
        ? resolve(out.trim())
        : reject(new Error(`${step} failed: eval.mjs exited ${code}: ${out}`)),
    );
    child.stdin.end(expression);
  });
}

/** One expression, not statements: the iPhone evaluator awaits (<expression>). */
const phase = (name: string, files?: number) =>
  evaluate(
    `${name} phase`,
    `(globalThis.zotlitAttachmentStoreProbe = ${JSON.stringify(name)}, globalThis.zotlitAttachmentStoreProbeFiles = ${files}, ${probe.trim()})`,
  );

if (many !== undefined) {
  process.stdout.write(`${await phase("many", many)}\n`);
  process.exit(0);
}

const write = await phase("write");
await evaluate(
  "app:reload",
  '(setTimeout(() => app.commands.executeCommandById("app:reload"), 100), "reloading")',
);
await new Promise((resolve) => setTimeout(resolve, 15_000));
const read = await phase("read");
process.stdout.write(`${JSON.stringify({ write, read })}\n`);
