import { Cause, Duration, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";

import type {
  ChildrenRequest,
  ClientOptions,
  WireAnnotation,
  ZoteroAnswers,
} from "./__fixtures__.ts";
import {
  annotationPage,
  ATTACHMENT_KEY,
  foreignServer,
  localApiClient,
  localApiDisabled,
  PORT,
  rateLimited,
  rootOk,
  ROUGIER_ANNOTATIONS,
  SERVER_ID,
  serverChanged,
  unreachable,
} from "./__fixtures__.ts";
import type { LocalApiResult, ZoteroLocalApi } from "./service.ts";

const listed = (
  service: ZoteroLocalApi["Service"],
  attachmentKey: string,
): Effect.Effect<LocalApiResult<readonly string[]>> =>
  Effect.map(service.readAnnotations(attachmentKey), (read) =>
    "failure" in read ? read : { value: [...read.value.items.keys()] },
  );

it("probes lazily on the first demand and names the server the probe answered", async () => {
  await using stack = new AsyncDisposableStack();
  const { requests, service, bridge } = await setup(stack);

  expect(requests).toHaveLength(0);
  const beforeProbe = bridge.runSync(service.demandSource);
  await nextChange(service, bridge);

  expect(beforeProbe).toBeNull();
  expect(bridge.runSync(service.demandSource)).toEqual({
    kind: "zotero-local-api",
    serverID: SERVER_ID,
  });
  expect(requests.map(({ url }) => url.href)).toEqual([
    `http://127.0.0.1:${PORT}/api/`,
  ]);
});

it("carries the allowed-request and API version headers, and asks no cache", async () => {
  await using stack = new AsyncDisposableStack();
  const { requests, service, bridge } = await setup(stack, {
    children: () => annotationPage(ROUGIER_ANNOTATIONS),
  });

  await bridge.runPromise(service.probe);
  await bridge.runPromise(listed(service, ATTACHMENT_KEY));

  expect(requests).toHaveLength(2);
  for (const { headers } of requests) {
    expect(headers.get("zotero-allowed-request")).toBe("1");
    expect(headers.get("zotero-api-version")).toBe("3");
    expect(headers.get("cache-control")).toBe("no-cache");
  }
  expect(requests[1]?.headers.get("zotero-api-key")).toBeNull();
  expect(requests[1]?.headers.get("zotero-server-id")).toBe(SERVER_ID);
  expect(requests[0]?.headers.get("zotero-server-id")).toBeNull();
});

const totalIssue: unknown = expect.stringContaining(
  "annotation list: total-results:",
);

it.each([null, "two"])(
  "rejects an empty page whose total header is %j",
  async (total) => {
    await using stack = new AsyncDisposableStack();
    const { service, bridge } = await setup(stack, {
      children: () => {
        const response = annotationPage([]);
        if (total === null) response.headers.delete("Total-Results");
        else response.headers.set("Total-Results", total);
        return response;
      },
    });
    await bridge.runPromise(service.probe);

    expect(await bridge.runPromise(listed(service, ATTACHMENT_KEY))).toEqual({
      failure: {
        kind: "invalid-response",
        issue: totalIssue,
      },
    });
  },
);

it("rejects a duplicate Annotation within one page", async () => {
  await using stack = new AsyncDisposableStack();
  const annotation = ROUGIER_ANNOTATIONS[0]!;
  const { service, bridge } = await setup(stack, {
    children: () => annotationPage([annotation, annotation]),
  });
  await bridge.runPromise(service.probe);

  expect(await bridge.runPromise(listed(service, ATTACHMENT_KEY))).toEqual({
    failure: {
      kind: "invalid-response",
      issue: "annotation page repeated an annotation",
    },
  });
});

it("follows the list route to its end, so an Attachment past one page is whole", async () => {
  await using stack = new AsyncDisposableStack();
  const total = 130;
  const { requests, service, bridge } = await setup(stack, {
    children: ({ start }: ChildrenRequest) =>
      annotationPage(manyAnnotations(start, Math.min(100, total - start)), {
        total,
        start,
      }),
  });
  await bridge.runPromise(service.probe);

  const result = await bridge.runPromise(listed(service, ATTACHMENT_KEY));

  expect(read(result)).toHaveLength(total);
  expect(new Set(read(result)).size).toBe(total);
  expect(
    requests.slice(1).map(({ url }) => url.searchParams.get("start")),
  ).toEqual(["0", "100"]);
  for (const { url } of requests.slice(1)) {
    expect(url.searchParams.get("limit")).toBe("100");
    expect(url.searchParams.get("sort")).toBe("dateAdded");
    expect(url.searchParams.get("direction")).toBe("asc");
  }
});

it("rejects a collection whose total changes between pages", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack, {
    children: ({ start }: ChildrenRequest) =>
      annotationPage(manyAnnotations(start, start === 0 ? 100 : 30), {
        total: start === 0 ? 130 : 131,
        start,
      }),
  });
  await bridge.runPromise(service.probe);

  expect(await bridge.runPromise(listed(service, ATTACHMENT_KEY))).toEqual({
    failure: {
      kind: "invalid-response",
      issue: "annotation total changed during pagination",
    },
  });
});

it("answers an empty list for a key Zotero does not hold", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack);
  await bridge.runPromise(service.probe);

  expect(read(await bridge.runPromise(listed(service, "ABSENT24")))).toEqual(
    [],
  );
});

it("reads a group library through its own route", async () => {
  await using stack = new AsyncDisposableStack();
  const { requests, service, bridge } = await setup(stack, {
    children: ({ groupID, key }: ChildrenRequest) =>
      annotationPage([{ ...ROUGIER_ANNOTATIONS[0]!, groupID: groupID ?? 0 }], {
        parentItem: key,
      }),
  });
  await bridge.runPromise(service.probe);

  const result = await bridge.runPromise(listed(service, "SHAREPDFg42"));

  expect(requests[1]?.url.pathname).toBe(
    "/api/groups/42/items/SHAREPDF/children",
  );
  expect(read(result)).toEqual(["PUPR5FG5g42"]);
});

it("names the field when an item is not the shape this client reads", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack, {
    children: () =>
      new Response(JSON.stringify([{ key: "PUPR5FG5", version: 11 }]), {
        status: 200,
        headers: {
          "Zotero-API-Version": "3",
          "Zotero-Server-ID": SERVER_ID,
          "Content-Type": "application/json",
        },
      }),
  });
  await bridge.runPromise(service.probe);

  const result = await bridge.runPromise(listed(service, ATTACHMENT_KEY));

  const issue: unknown = expect.stringContaining("annotation list: 0.library");
  expect(result).toEqual({
    failure: { kind: "invalid-response", issue },
  });
});

it("refuses a probe that answers no Zotero server id", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack, {
    root: () => rootOk({ "Zotero-Server-ID": "short" }),
  });

  await bridge.runPromise(service.probe);

  expect(bridge.runSync(service.demandSource)).toBeNull();
  expect(bridge.runSync(service.state)).toEqual({
    kind: "unavailable",
    failure: { kind: "invalid-response", issue: "server id short" },
  });
});

it("reads a Zotero that sends no server id as too old to edit", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack, {
    root: () => {
      const reply = rootOk();
      reply.headers.delete("Zotero-Server-ID");
      return reply;
    },
  });

  await bridge.runPromise(service.probe);

  expect(bridge.runSync(service.demandSource)).toBeNull();
  expect(bridge.runSync(service.state)).toEqual({
    kind: "unavailable",
    failure: { kind: "incompatible-zotero" },
  });
});

it.each([
  ["a connection nothing answers", unreachable, "unreachable"],
  ["the local API switched off", localApiDisabled, "local-api-disabled"],
  ["another server on Zotero's port", () => foreignServer(), "unreachable"],
] as const)("stands the source down on %s", async (_case, answer, kind) => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack, { root: answer });

  await bridge.runPromise(service.probe);

  expect(bridge.runSync(service.demandSource)).toBeNull();
  expect(bridge.runSync(service.state)).toEqual({
    kind: "unavailable",
    failure: { kind },
  });
});

it("reads a Zotero that speaks another API version off the root route's own header", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack, {
    root: () => rootOk({ "Zotero-API-Version": "4" }),
  });

  await bridge.runPromise(service.probe);

  expect(bridge.runSync(service.state)).toEqual({
    kind: "unavailable",
    failure: { kind: "incompatible-zotero" },
  });
});

it("stands the source down when its own deadline ends the probe", async () => {
  await using stack = new AsyncDisposableStack();
  const { requests, requested, runtime, service, bridge } = await setup(stack, {
    root: () => new Promise<Response>(() => undefined),
  });

  const probing = bridge.runPromise(service.probe);
  await requested((all) => all.length === 1);
  await runtime.runPromise(TestClock.adjust("5 seconds"));
  await probing;

  expect(requests).toHaveLength(1);
  expect(bridge.runSync(service.state)).toEqual({
    kind: "unavailable",
    failure: { kind: "unreachable" },
  });
});

it.each([
  [1, 10],
  [97, 97],
])(
  "waits at least ten seconds for Zotero's cooldown of %i seconds",
  async (retryAfter, expected) => {
    await using stack = new AsyncDisposableStack();
    const { service, bridge } = await setup(stack, {
      authorize: () => rateLimited({ retryAfter }),
    });
    await bridge.runPromise(service.probe);

    const result = await bridge.runPromise(service.authorize);

    expect(result).toEqual({
      failure: {
        kind: "cooldown",
        retryAfter: Duration.seconds(expected),
      },
    });
  },
);

it("falls back to Zotero's dialog window when a rate limit names no delay", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge } = await setup(stack, {
    authorize: () => rateLimited({ retryAfter: null }),
  });
  await bridge.runPromise(service.probe);

  const result = await bridge.runPromise(service.authorize);

  expect(result).toEqual({
    failure: {
      kind: "cooldown",
      retryAfter: Duration.seconds(60),
    },
  });
});

it("reports whether a Remembered Write Authorization exists for the session", async () => {
  await using stack = new AsyncDisposableStack();
  const key = "XmplApiKey0000000000000000000002";
  const { credentials, service, bridge } = await setup(stack, {}, { key });
  const { service: unauthorized, bridge: unauthorizedBridge } =
    await setup(stack);

  await bridge.runPromise(service.probe);
  await unauthorizedBridge.runPromise(unauthorized.probe);

  expect(credentials.read).toHaveBeenCalledWith(SERVER_ID);
  expect(bridge.runSync(service.state)).toMatchObject({
    kind: "available",
    authorized: true,
  });
  expect(unauthorizedBridge.runSync(unauthorized.state)).toMatchObject({
    kind: "available",
    authorized: false,
  });
});

it("takes a Zotero database swapped under the port as a changed server", async () => {
  await using stack = new AsyncDisposableStack();
  let answering = SERVER_ID;
  const { service, bridge } = await setup(stack, {
    root: () => rootOk({ "Zotero-Server-ID": answering }),
    children: () => serverChanged("Zzzz11119999"),
  });
  await bridge.runPromise(service.probe);

  answering = "Zzzz11119999";
  const result = await bridge.runPromise(listed(service, ATTACHMENT_KEY));

  expect(result).toEqual({ failure: { kind: "server-changed" } });
  expect(bridge.runSync(service.demandSource)).toBeNull();
  expect(bridge.runSync(service.state)).toEqual({
    kind: "unavailable",
    failure: { kind: "server-changed" },
  });

  await bridge.runPromise(service.probe);

  expect(bridge.runSync(service.demandSource)).toEqual({
    kind: "zotero-local-api",
    serverID: "Zzzz11119999",
  });
});

it("leaves the session standing when a read is interrupted", async () => {
  await using stack = new AsyncDisposableStack();
  const { requested, service, bridge } = await setup(stack, {
    children: () => new Promise<Response>(() => undefined),
  });
  await bridge.runPromise(service.probe);

  const cancel = new AbortController();
  const reading = bridge.runPromiseExit(listed(service, ATTACHMENT_KEY), {
    signal: cancel.signal,
  });
  await requested((all) => all.length === 2);
  cancel.abort();
  const exit = await reading;

  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
    true,
  );
  expect(bridge.runSync(service.demandSource)).not.toBeNull();
});

it("lets the caller of a probe see a defect of the probe", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, bridge, credentials } = await setup(stack);
  credentials.read.mockRejectedValueOnce(new Error("keychain locked"));

  await expect(bridge.runPromise(service.probe)).rejects.toMatchObject({
    message:
      "The write authorization store answers a keychain refusal as no key",
    cause: { cause: new Error("keychain locked") },
  });
});

it("refuses to read at all while no session stands, rather than sending a request", async () => {
  await using stack = new AsyncDisposableStack();
  const { requests, service, bridge } = await setup(stack, {
    root: localApiDisabled,
  });
  await bridge.runPromise(service.probe);

  const result = await bridge.runPromise(listed(service, ATTACHMENT_KEY));

  expect(result).toEqual({ failure: { kind: "local-api-disabled" } });
  expect(requests).toHaveLength(1);
});

it("probes again on a resolved-paths change", async () => {
  await using stack = new AsyncDisposableStack();
  const { requests, prefEvents, service, bridge } = await setup(stack);
  await bridge.runPromise(service.probe);

  const moved = nextChange(service, bridge);
  prefEvents.emit("resolved-changed");
  await moved;

  expect(requests.map(({ url }) => url.pathname)).toEqual(["/api/", "/api/"]);
});

it("probes the new port when the resolved paths move while a probe is running, and shows no surface the old port's answer", async () => {
  await using stack = new AsyncDisposableStack();
  const held = Promise.withResolvers<Response>();
  const reached = Promise.withResolvers<void>();
  let probes = 0;
  const { requests, zoteroPref, prefEvents, service, bridge } = await setup(
    stack,
    {
      root: () => {
        probes += 1;
        if (probes > 1) unreachable();
        reached.resolve();
        return held.promise;
      },
    },
  );
  const seen: unknown[] = [];
  stack.defer(
    bridge.subscribe(service.capabilityChanges, () =>
      seen.push(bridge.runSync(service.state)),
    ),
  );
  stack.defer(bridge.subscribe(service.serverChanges, (id) => seen.push(id)));

  const probing = bridge.runPromise(service.probe);
  await reached.promise;
  zoteroPref.httpPort = PORT + 1;
  prefEvents.emit("resolved-changed");
  held.resolve(localApiDisabled());
  await probing;

  const offline = { kind: "unavailable", failure: { kind: "unreachable" } };
  expect(bridge.runSync(service.state)).toEqual(offline);
  expect(seen).toEqual([offline]);
  expect(requests.map(({ url }) => Number(url.port))).toEqual([PORT, PORT + 1]);
});

it("probes the new port when the resolved paths move after a probe commits its answer", async () => {
  await using stack = new AsyncDisposableStack();
  let probes = 0;
  const { requests, zoteroPref, prefEvents, service, bridge } = await setup(
    stack,
    {
      root: () => {
        probes += 1;
        return probes > 1 ? unreachable() : localApiDisabled();
      },
    },
  );
  const moveOnce = bridge.subscribe(service.capabilityChanges, () => {
    moveOnce();
    zoteroPref.httpPort = PORT + 1;
    prefEvents.emit("resolved-changed");
  });
  stack.defer(moveOnce);

  await bridge.runPromise(service.probe);

  expect(bridge.runSync(service.state)).toEqual({
    kind: "unavailable",
    failure: { kind: "unreachable" },
  });
  expect(requests.map(({ url }) => Number(url.port))).toEqual([PORT, PORT + 1]);
});

it("holds the source it has while a second probe runs, and joins one in flight", async () => {
  await using stack = new AsyncDisposableStack();
  const { requests, service, bridge } = await setup(stack);
  await bridge.runPromise(service.probe);

  await Promise.all([
    bridge.runPromise(service.probe),
    bridge.runPromise(service.probe),
  ]);

  expect(bridge.runSync(service.demandSource)).not.toBeNull();
  expect(requests).toHaveLength(2);
});

it("announces a capability change only when a probe changes what it learned", async () => {
  await using stack = new AsyncDisposableStack();
  let enabled = true;
  const { service, bridge } = await setup(stack, {
    root: () => (enabled ? rootOk() : localApiDisabled()),
  });
  await bridge.runPromise(service.probe);
  let announced = 0;
  stack.defer(
    bridge.subscribe(service.capabilityChanges, () => (announced += 1)),
  );

  await bridge.runPromise(service.probe);
  expect(announced).toBe(0);

  enabled = false;
  await bridge.runPromise(service.probe);
  expect(announced).toBe(1);
});

function read(result: LocalApiResult<readonly string[]>) {
  if ("failure" in result) {
    throw new Error(`Expected a list, got ${result.failure.kind}`);
  }
  return result.value;
}

function manyAnnotations(start: number, count: number): WireAnnotation[] {
  return Array.from({ length: count }, (_, index) => ({
    ...ROUGIER_ANNOTATIONS[0]!,
    key: pageKey(start + index),
    version: 100 + start + index,
    sortIndex: `00000|${String(start + index).padStart(6, "0")}|00000`,
  }));
}

function pageKey(index: number): string {
  const alphabet = "23456789";
  const tail = [0, 1, 2, 3]
    .map((shift) => alphabet[(index >> (shift * 3)) & 7])
    .join("");
  return `PAGE${tail}`;
}

function nextChange(
  service: ZoteroLocalApi["Service"],
  bridge: EffectBridge,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const off = bridge.subscribe(service.changes, () => {
      off();
      resolve();
    });
  });
}

async function setup(
  stack: AsyncDisposableStack,
  answers: ZoteroAnswers = {},
  options: ClientOptions = {},
) {
  const harness = await localApiClient(answers, options);
  stack.use(harness.disposable);
  return harness;
}
