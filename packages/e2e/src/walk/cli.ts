import { connect } from "node:net";
import { join } from "node:path";

import { parseRequest } from "./request.ts";
import type { Reply, Request } from "./session.ts";
import { SESSION_SOCKET, WalkSession, serve } from "./session.ts";
import { buildFiles, copyDigest } from "./source.ts";
import { RUN_FLAGS } from "./walk-mode.ts";
import { configureZoteroPort } from "./zotero.ts";

function send(request: Request): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const socket = connect(SESSION_SOCKET);
    const chunks: Buffer[] = [];
    socket.on("error", reject);
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("end", () =>
      resolve(JSON.parse(Buffer.concat(chunks).toString()) as Reply),
    );
    socket.write(`${JSON.stringify(request)}\n`);
  });
}

function need(value: string | undefined, what: string): string {
  if (value === undefined) throw new Error(`Give ${what}`);
  return value;
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "serve") {
    const vaultId = need(argv[1], "the vault id");
    const portAt = argv.indexOf("--zotero-port");
    const zoteroPort =
      portAt === -1
        ? null
        : Number(need(argv[portAt + 1], "the Zotero RDP port"));
    configureZoteroPort(
      zoteroPort === null || Number.isNaN(zoteroPort) ? null : zoteroPort,
    );
    const out = process.env.ZOTLIT_E2E_RESULTS ?? "/results";
    const hostOut = process.env.ZOTLIT_E2E_HOST_RESULTS ?? out;
    const session = new WalkSession({
      vaultId,
      out: join(out, "walk"),
      hostOut: join(hostOut, "walk"),
      messagesFile: join(process.cwd(), "messages", "en.json"),
      record: !argv.includes("--no-record"),
      source: {
        commit: need(argv[argv.indexOf("--commit") + 1], "the commit"),
        copy: copyDigest(process.cwd()),
        build: buildFiles(process.cwd()),
        flags: Object.fromEntries(
          RUN_FLAGS.flatMap((name) => {
            const value = process.env[name];
            return value === undefined || value === "" ? [] : [[name, value]];
          }),
        ),
      },
    });
    await serve(session, async () => {});
    return 0;
  }
  let request: Request;
  try {
    request = parseRequest(argv, process.env);
  } catch (error) {
    console.error(Error.isError(error) ? error.message : String(error));
    return 1;
  }
  const reply = await send(request);
  if (!reply.ok) {
    console.error(reply.error);
    return 1;
  }
  console.log(reply.text);
  if (reply.file) console.log(`file: ${reply.file}`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
