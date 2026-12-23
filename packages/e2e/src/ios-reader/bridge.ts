import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

const POLL_MS = 10_000;

export type Answer = { readonly value?: unknown } | { readonly error: string };

export interface ServedFile {
  readonly type: string;
  readonly body: string | Uint8Array;
}

export interface Bridge extends AsyncDisposable {
  readonly origin: string;
  readonly ask: (
    party: Party,
    request: unknown,
    timeoutMs: number,
  ) => Promise<Answer>;
  /** Answers each open and each later question with this error. */
  readonly fail: (error: string) => void;
}

/** The two sides in the simulator: the XCUITest driver and the page with the Reader. */
export type Party = "driver" | "page";

interface Command {
  readonly id: string;
  readonly request: unknown;
}

interface Channel {
  readonly queue: Command[];
  readonly polls: ServerResponse[];
}

/**
 * Carries each question of a test to a party in the simulator, and its answer
 * back. A party asks for its next command with a long poll, because the page
 * and the driver can only open connections.
 */
export async function startBridge(
  file: (path: string) => Promise<ServedFile | undefined>,
): Promise<Bridge> {
  const channels = new Map<string, Channel>();
  const open = new Map<string, (answer: Answer) => void>();
  let failure: string | undefined;
  /** Each PDF opens in a new load of the page, with a channel of its own, so the page that leaves gets no command of the next one. */
  let load = 0;

  const channel = (name: string): Channel => {
    const found = channels.get(name) ?? { queue: [], polls: [] };
    channels.set(name, found);
    return found;
  };
  const channelOf = (party: Party) =>
    channel(party === "page" ? `page-${load}` : party);

  const ask = async (
    { queue, polls }: Channel,
    request: unknown,
    timeoutMs: number,
  ): Promise<Answer> => {
    if (failure !== undefined) return { error: failure };
    const command = { id: randomUUID(), request };
    const { promise, resolve } = Promise.withResolvers<Answer>();
    open.set(command.id, resolve);
    const timer = setTimeout(
      () =>
        resolve({
          error: `The simulator gave no answer in ${timeoutMs} ms: ${JSON.stringify(request).slice(0, 200)}`,
        }),
      timeoutMs,
    );
    const poll = polls.shift();
    if (poll) sendJson(poll, command);
    else queue.push(command);
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      open.delete(command.id);
      const waiting = queue.indexOf(command);
      if (waiting !== -1) queue.splice(waiting, 1);
    }
  };

  const openPdf = async (pdf: string, timeoutMs: number): Promise<Answer> => {
    const leaving = channelOf("page");
    load++;
    const url = `/?${new URLSearchParams({ load: String(load), pdf })}`;
    const left = await ask(leaving, { open: url }, timeoutMs);
    return "error" in left
      ? left
      : ask(channelOf("page"), { source: "() => null" }, timeoutMs);
  };

  const poll = (name: string, response: ServerResponse) => {
    const { queue, polls } = channel(name);
    const command = queue.shift();
    if (command) {
      sendJson(response, command);
      return;
    }
    polls.push(response);
    const leave = () => {
      clearTimeout(timer);
      const waiting = polls.indexOf(response);
      if (waiting !== -1) polls.splice(waiting, 1);
    };
    const timer = setTimeout(() => {
      leave();
      response.writeHead(204).end();
    }, POLL_MS);
    response.on("close", leave);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const { pathname } = new URL(request.url ?? "/", "http://bridge");
    const [, verb, name = ""] = pathname.split("/");
    const json = async <T>() => JSON.parse(await text(request)) as T;
    if (verb === "poll") {
      poll(name, response);
    } else if (verb === "answer") {
      open.get(name)?.(await json<Answer>());
      response.writeHead(204).end();
    } else if (verb === "ask") {
      const asked = await json<{ request: unknown; timeoutMs: number }>();
      sendJson(
        response,
        await ask(channelOf(name as Party), asked.request, asked.timeoutMs),
      );
    } else if (verb === "open") {
      const asked = await json<{ pdf: string; timeoutMs: number }>();
      sendJson(response, await openPdf(asked.pdf, asked.timeoutMs));
    } else {
      const served = await file(decodeURIComponent(pathname));
      if (served)
        response
          .writeHead(200, {
            "Content-Type": served.type,
            "Cache-Control": "no-store",
          })
          .end(served.body);
      else response.writeHead(404).end();
    }
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ask: (party, request, timeoutMs) =>
      ask(channelOf(party), request, timeoutMs),
    fail: (error) => {
      failure = error;
      for (const answer of open.values()) answer({ error });
    },
    [Symbol.asyncDispose]: async () => {
      const closed = new Promise((done) => server.close(done));
      server.closeAllConnections();
      await closed;
    },
  };
}

function sendJson(response: ServerResponse, body: unknown): void {
  response
    .writeHead(200, { "Content-Type": "application/json" })
    .end(JSON.stringify(body));
}
