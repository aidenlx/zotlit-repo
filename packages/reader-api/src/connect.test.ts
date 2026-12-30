import { Events } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ConnectHandlers,
  ConnectRequest,
  ReaderApi,
  RefuseReason,
} from "./index.ts";
import {
  answerConnect,
  CONNECT_EVENT,
  connectReader,
  READER_API,
} from "./index.ts";

function readerApi(): ReaderApi {
  return {
    pdfjsBuild: "fork-build",
    viewType: "zotlit-pdf",
    addExtension: () => () => {},
    open: async () => "opened",
    openSource: async () => null,
    openPending: async () => false,
    readerOf: () => null,
    loadDocument: () => Promise.reject(new Error("not loaded in this test")),
    onClose: () => () => {},
    routeEmbeds: () => () => {},
    addSourceResolver: () => () => {},
    addressLinks: () => () => {},
  };
}

type Answer =
  | { readonly kind: "accept"; readonly api: ReaderApi }
  | { readonly kind: "refuse"; readonly reason: RefuseReason }
  | { readonly kind: "absent" };

function listen() {
  const answers: Answer[] = [];
  const handlers: ConnectHandlers = {
    onAccept: (api) => answers.push({ kind: "accept", api }),
    onRefuse: (reason) => answers.push({ kind: "refuse", reason }),
    onAbsent: () => answers.push({ kind: "absent" }),
  };
  return { answers, handlers };
}

function client(workspace: Events) {
  const { answers, handlers } = listen();
  const disconnect = connectReader(workspace, "zotlit", handlers);
  return { answers, disconnect };
}

function clientBuiltWith(
  workspace: Events,
  version: { readonly major: number; readonly minor: number },
) {
  const { answers, handlers } = listen();
  workspace.trigger(CONNECT_EVENT, {
    client: "zotlit",
    ...version,
    accept: (api) => handlers.onAccept(api),
    refuse: (reason) => handlers.onRefuse(reason),
  } satisfies ConnectRequest);
  return answers;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the handshake between a client and ZotLit Reader", () => {
  it("accepts in the same call when the Reader loaded first", () => {
    const workspace = new Events();
    const api = readerApi();
    answerConnect(workspace, api);

    const { answers } = client(workspace);

    expect(answers).toEqual([{ kind: "accept", api }]);
  });

  it("reports absent, then accepts once the Reader announces it is ready", () => {
    const workspace = new Events();
    const api = readerApi();
    const { answers } = client(workspace);

    expect(answers).toEqual([{ kind: "absent" }]);

    answerConnect(workspace, api);

    expect(answers).toEqual([{ kind: "absent" }, { kind: "accept", api }]);
  });

  const { major, minor } = READER_API;

  it("accepts a client built with an older minor", () => {
    const workspace = new Events();
    const api = readerApi();
    answerConnect(workspace, api);

    const answers = clientBuiltWith(workspace, { major, minor: minor - 1 });

    expect(answers).toEqual([{ kind: "accept", api }]);
  });

  it.each([
    ["a newer major", { major: major + 1, minor: 0 }, "reader"],
    ["a newer minor", { major, minor: minor + 1 }, "reader"],
    [
      "an older major with a higher minor",
      { major: major - 1, minor: minor + 1 },
      "client",
    ],
  ] as const)(
    "refuses a client built with %s, names the plugin to update, and tells the Reader which request it refused",
    (_name, version, outdated) => {
      const workspace = new Events();
      const refused: unknown[] = [];
      answerConnect(workspace, readerApi(), {
        onRefuse: ({ client: name, major, minor }) =>
          refused.push({ client: name, major, minor }),
      });

      const answers = clientBuiltWith(workspace, version);
      client(workspace);

      expect(answers).toEqual([{ kind: "refuse", reason: { outdated } }]);
      expect(refused).toEqual([{ client: "zotlit", ...version }]);
    },
  );

  it("stops connecting after the client unsubscribes", () => {
    const workspace = new Events();
    const { answers, disconnect } = client(workspace);
    disconnect();

    answerConnect(workspace, readerApi());

    expect(answers).toEqual([{ kind: "absent" }]);
  });

  it("stops answering after the Reader unsubscribes", () => {
    const workspace = new Events();
    const stopAnswering = answerConnect(workspace, readerApi());
    stopAnswering();

    expect(client(workspace).answers).toEqual([{ kind: "absent" }]);
  });

  it("keeps the Reader answering when a client's listener throws", () => {
    vi.useFakeTimers();
    const workspace = new Events();
    const failure = new Error("the client failed on accept");
    connectReader(workspace, "failing", {
      onAccept: () => {
        throw failure;
      },
      onRefuse: () => {},
      onAbsent: () => {},
    });
    const api = readerApi();

    answerConnect(workspace, api);

    expect(client(workspace).answers).toEqual([{ kind: "accept", api }]);
    expect(() => vi.runAllTimers()).toThrow(failure);
  });
});
