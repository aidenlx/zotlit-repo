import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { parseRequest } from "./request.ts";
import type { Reply, Request } from "./session.ts";
import { WalkSession, serve } from "./session.ts";
import {
  EXIT_SESSION_GONE,
  requestSocket,
  sessionSocket,
  SocketGoneError,
} from "./socket.ts";
import { buildFiles, copyDigest } from "./source.ts";
import { RUN_FLAGS } from "./walk-mode.ts";
import { configureZoteroPort } from "./zotero.ts";

async function serveSession(args: readonly string[]): Promise<void> {
  const { vaultId, commit, zoteroPort, record } = await yargs([...args])
    .command("serve <vault-id>", "Serve the walk session of a vault.")
    .positional("vault-id", { type: "string", demandOption: true })
    .option("commit", {
      type: "string",
      demandOption: true,
      requiresArg: true,
      describe: "the commit of the copied files",
    })
    .option("zotero-port", {
      type: "number",
      requiresArg: true,
      describe: "the Zotero RDP port of a paired walk",
    })
    .option("record", {
      type: "boolean",
      default: true,
      describe: "record the display; --no-record leaves it out",
    })
    .strict()
    .version(false)
    .parse();
  configureZoteroPort(
    zoteroPort === undefined || Number.isNaN(zoteroPort) ? null : zoteroPort,
  );
  const out = process.env.ZOTLIT_E2E_RESULTS ?? "/results";
  const hostOut = process.env.ZOTLIT_E2E_HOST_RESULTS ?? out;
  const session = new WalkSession({
    vaultId,
    out: join(out, "walk"),
    hostOut: join(hostOut, "walk"),
    messagesFile: join(process.cwd(), "messages", "en.json"),
    record,
    source: {
      commit,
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
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "serve") {
    await serveSession(argv);
    return 0;
  }
  let request: Request;
  try {
    request = parseRequest(argv, process.env);
  } catch (error) {
    console.error(Error.isError(error) ? error.message : String(error));
    return 1;
  }
  let reply: Reply;
  try {
    reply = await requestSocket(sessionSocket(), request);
  } catch (error) {
    if (error instanceof SocketGoneError) {
      console.error(error.message);
      return EXIT_SESSION_GONE;
    }
    throw error;
  }
  if (!reply.ok) {
    console.error(reply.error);
    return 1;
  }
  console.log(reply.text);
  if (reply.file) console.log(`file: ${reply.file}`);
  return 0;
}

process.exitCode = await main(hideBin(process.argv));
