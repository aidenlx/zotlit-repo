import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

const USAGE = `Runs the attachment store probe on a phone: the write phase, app:reload, then the read phase.
Build the probe first: node apps/obsidian/scripts/attachment-store-phone/build.ts

  node apps/obsidian/scripts/attachment-store-phone/run.ts --android <serial> --port <free local port>
  node apps/obsidian/scripts/attachment-store-phone/run.ts --ios`;

const { values } = parseArgs({
  options: {
    android: { type: "string" },
    port: { type: "string" },
    ios: { type: "boolean" },
  },
});
const root = await getWorkspaceRoot(import.meta.dirname);
const probe = await readFile(
  join(root, ".scratch", "attachment-store-phone", "probe.js"),
  "utf8",
);
const mobile = join(root, ".agents", "skills", "obsidian-debug", "mobile");

function run(command: string, args: readonly string[], input?: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(out.trim())
        : reject(new Error(`${command} exited ${code}: ${out}`)),
    );
    child.stdin.end(input ?? "");
  });
}

async function cdpEvaluate(port: number, expression: string) {
  const targets = (await fetch(`http://127.0.0.1:${port}/json/list`).then(
    (response) => response.json(),
  )) as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const page =
    targets.find(
      (target) =>
        target.type === "page" && target.url.startsWith("http://localhost"),
    ) ?? targets.find((target) => target.type === "page");
  if (!page) throw new Error("No WebView page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const answer = await new Promise<string>((resolve) => {
    socket.addEventListener("message", ({ data }) => {
      const reply = JSON.parse(String(data)) as {
        id?: number;
        result?: { result?: { value?: unknown }; exceptionDetails?: unknown };
      };
      if (reply.id !== 1) return;
      resolve(
        reply.result?.exceptionDetails
          ? `ERROR ${JSON.stringify(reply.result.exceptionDetails)}`
          : JSON.stringify(reply.result?.result?.value),
      );
    });
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true, awaitPromise: true },
      }),
    );
  });
  socket.close();
  return answer;
}

async function android(serial: string, port: number) {
  const adb = (...args: string[]) => run("adb", ["-s", serial, ...args]);
  const forward = async () => {
    const pid = await adb("shell", "pidof", "md.obsidian");
    if (!pid) throw new Error(`Obsidian is not running on ${serial}`);
    await adb(
      "forward",
      `tcp:${port}`,
      `localabstract:webview_devtools_remote_${pid}`,
    );
  };
  await forward();
  try {
    return await phases((expression) => cdpEvaluate(port, expression));
  } finally {
    await adb("forward", "--remove", `tcp:${port}`);
  }
}

function ios() {
  return phases((expression) =>
    run(
      "uv",
      [
        "run",
        "--no-project",
        "--with",
        "pymobiledevice3==11.54.0",
        "python",
        join(mobile, "ios-eval.py"),
        "-",
        "120",
      ],
      expression,
    ),
  );
}

async function phases(evaluate: (expression: string) => Promise<string>) {
  const phase = (name: string) =>
    evaluate(
      `globalThis.zotlitAttachmentStoreProbe = ${JSON.stringify(name)};\n${probe}`,
    );
  const write = await phase("write");
  await evaluate(
    'setTimeout(() => app.commands.executeCommandById("app:reload"), 100); "reloading"',
  );
  await new Promise((resolve) => setTimeout(resolve, 15_000));
  const read = await phase("read");
  return { write, read };
}

let result: unknown;
if (values.android && values.port)
  result = await android(values.android, Number(values.port));
else if (values.ios) result = await ios();
else {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
