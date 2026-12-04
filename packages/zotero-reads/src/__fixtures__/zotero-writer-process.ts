import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

import type {
  WriterCommand,
  WriterForm,
  WriterReply,
} from "./zotero-writer.ts";

const WRITER = fileURLToPath(new URL("zotero-writer.ts", import.meta.url));

export interface Writer {
  readonly send: (command: WriterCommand) => Promise<WriterReply>;
  readonly close: () => Promise<void>;
}

export async function startWriter(
  path: string,
  form: WriterForm,
): Promise<Writer> {
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    [WRITER, path, form],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const replies: WriterReply[] = [];
  const waiters: ((reply: WriterReply) => void)[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line) as WriterReply;
    const waiter = waiters.shift();
    if (waiter) waiter(reply);
    else replies.push(reply);
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  const next = () => {
    const queued = replies.shift();
    if (queued) return Promise.resolve(queued);
    return Promise.race([
      new Promise<WriterReply>((resolve) => waiters.push(resolve)),
      exited.then(() => {
        throw new Error(`The writer exited: ${stderr}`);
      }),
    ]);
  };
  await next();
  return {
    send: async (command) => {
      child.stdin.write(`${JSON.stringify(command)}\n`);
      const reply = await next();
      if (!reply.ok) throw new Error(reply.error);
      return reply;
    },
    close: async () => {
      if (child.exitCode === null) {
        child.stdin.write(`${JSON.stringify({ op: "close" })}\n`);
        await exited;
      }
    },
  };
}

