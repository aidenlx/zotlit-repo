import type { WebdavLogin } from "#kit/credential-store.ts";
import type { LogRecord } from "#kit/log.ts";
import type { Fiber } from "effect";
import { Cause, Effect, Exit, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { MixedScheduler, Scheduler } from "effect/Scheduler";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { AccountPage } from "@zotlit/device-grant/cloud.ts";
import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";

import {
  credentialName,
  decodeMint,
  layerCompanionCloud,
} from "./cloud-api.ts";
import type { Flow, FlowEvent } from "./device-flow.ts";
import { paneView, refreshedFlow, signIn, step } from "./device-flow.ts";
import type { FileSyncState } from "./file-sync.ts";

import { layerCompanionHttpClient } from "#kit/http.ts";
import { layerZoteroLog, replaceLogSink } from "#kit/log.ts";

const DEVICE_CODE = "dc-91b0-secret";
const ACCESS_TOKEN = "at-77aa-secret";
const PASSWORD = "pw-5e21-secret";

const ISSUER = "https://account-beta.zotlit.com/api/auth";
const API = "https://api-beta.zotlit.com";

const codeAnswer = {
  device_code: DEVICE_CODE,
  user_code: "WDJB-MJHT",
  verification_uri: "https://account-beta.zotlit.com/device",
  verification_uri_complete:
    "https://account-beta.zotlit.com/device?user_code=WDJB-MJHT",
  expires_in: 900,
};
const tokenAnswer = {
  access_token: ACCESS_TOKEN,
  token_type: "Bearer",
  expires_in: 3600,
  scope: "webdav",
};
const credential = {
  object: "webdav_credential",
  id: "wd_8f2k",
  name: "Zotero on lab-mac",
  url: "https://storage-beta.zotlit.com",
  password: PASSWORD,
  created: "2026-12-11T08:00:00.000Z",
};
const oauthError = (error: string) => ({ status: 400, body: { error } });

interface Init extends RequestInit {
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal: AbortSignal;
}

type Fetch = (url: string, init: Init) => Promise<Response>;

const fetchOf =
  (fake: Fetch): typeof globalThis.fetch =>
  async (input, init) =>
    fake((input as URL).href, {
      ...init,
      headers: { ...(init?.headers as Record<string, string>) },
      body: new TextDecoder().decode(init?.body as Uint8Array),
      signal: init?.signal as AbortSignal,
    });

function settled<A, E>(fiber: Fiber.Fiber<A, E>): Promise<A | undefined> {
  return new Promise((resolve, reject) => {
    fiber.addObserver((exit) => {
      if (Exit.isSuccess(exit)) resolve(exit.value);
      else if (Cause.hasInterruptsOnly(exit.cause)) resolve(undefined);
      else reject(new Error(Cause.pretty(exit.cause)));
    });
  });
}

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

type Answer =
  | { status: number; body: unknown; headers?: Record<string, string> }
  | "network-error";

function server(
  tokenAnswers: Answer[],
  mint: { status: number; body: unknown },
  code: unknown = codeAnswer,
) {
  const sent: Sent[] = [];
  const fetchFn: Fetch = async (url, init) => {
    sent.push({
      url,
      headers: init.headers,
      body: init.body,
    });
    const answer: Answer = url.endsWith("/device/code")
      ? { status: 200, body: code }
      : url.endsWith("/oauth2/token")
        ? (tokenAnswers.shift() ?? oauthError("authorization_pending"))
        : mint;
    if (answer === "network-error") {
      throw new TypeError("NetworkError when attempting to fetch resource.");
    }
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: answer.headers,
    });
  };
  return { sent, fetchFn };
}

function run(
  fetchFn: Fetch,
  controller = new AbortController(),
  realTimers = false,
) {
  let flow: Flow = { _tag: "Requesting" };
  const flows: Flow[] = [];
  const sleeps: number[] = [];
  let login: WebdavLogin | undefined;
  let endedAt: number;
  const opened: string[] = [];
  const virtual = !realTimers && !vi.isFakeTimers();
  if (virtual) vi.useFakeTimers();
  const dispatch = (event: FlowEvent) => {
    flow = step(flow, event);
    flows.push(flow);
    return flow;
  };
  endedAt = Date.now();
  const timedFetch: Fetch = async (url, init) => {
    if (url.endsWith("/oauth2/token")) sleeps.push(Date.now() - endedAt);
    const end = () => {
      endedAt = Date.now();
    };
    init.signal.addEventListener("abort", end);
    return fetchFn(url, init).finally(end);
  };
  const fiber = Effect.runFork(
    signIn(
      {
        credentialName: "Zotero on lab-mac",
        openPage: (url) => Effect.sync(() => opened.push(url)),
        keepLogin: (kept) =>
          Effect.sync(() => {
            login = kept;
          }),
      },
      (event) => Effect.sync(() => dispatch(event)),
    ).pipe(
      Effect.provide(
        layerCompanionCloud("beta", "2.3.0").pipe(
          Layer.provide(layerCompanionHttpClient),
        ),
      ),
      Effect.provide(logging),
      Effect.provideService(FetchHttpClient.Fetch, fetchOf(timedFetch)),
      Effect.provideService(Scheduler, new MixedScheduler("sync")),
    ),
  );
  controller.signal.addEventListener("abort", () => fiber.interruptUnsafe());
  const done = settled(fiber).then(() => login);
  const result = virtual
    ? (async () => {
        let over = false;
        void done.finally(() => {
          over = true;
        });
        while (!over) await vi.runAllTimersAsync();
        vi.useRealTimers();
        return await done;
      })()
    : done;
  return { result, flows, sleeps, opened, last: () => flow, dispatch };
}

const logs: LogRecord[] = [];
let capture: Disposable;
const logging = Effect.runSync(Effect.scoped(Layer.build(layerZoteroLog)));
beforeAll(() => {
  capture = replaceLogSink((record) => logs.push(record));
});
afterAll(() => {
  capture[Symbol.dispose]();
});
beforeEach(() => {
  logs.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("sign-in deadlines", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const approved = (expires_in: number) =>
    server(
      [{ status: 200, body: tokenAnswer }],
      { status: 201, body: credential },
      { ...codeAnswer, expires_in },
    );

  it.each(["headers", "body"] as const)(
    "limits every request that stalls at the %s",
    async (stall) => {
      const trace = approved(30);
      expect((await run(trace.fetchFn).result)?.username).toBe(credential.id);
      vi.useFakeTimers();
      for (const [index, target] of trace.sent.entries()) {
        for (const seconds of [6, 30]) {
          const { fetchFn } = approved(seconds);
          const requests: AbortSignal[] = [];
          const flow = run(async (url, init) => {
            if (url !== target.url) return fetchFn(url, init);
            requests.push(init.signal);
            if (stall === "headers") return new Promise<Response>(() => {});
            return new Response(new ReadableStream());
          });
          const initial = index === 0;
          const mint = target.url.endsWith("/webdav_credentials");
          const started = initial ? 0 : 5000;
          const budget = initial
            ? CLOUD_REQUEST_DEADLINE_MS
            : Math.min(CLOUD_REQUEST_DEADLINE_MS, seconds * 1000 - started);
          await vi.advanceTimersByTimeAsync(started + budget - 1);
          expect(requests[0]?.aborted, target.url).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
          expect(requests[0]?.aborted, target.url).toBe(true);
          await vi.runAllTimersAsync();
          expect(flow.last()).toEqual({
            _tag: "Failed",
            reason: initial ? "offline" : mint ? "mint-unknown" : "expired",
          });
          expect(paneView(flow.last())).toMatchObject({
            idle: !mint,
            failure: { account: mint, checkAccount: mint },
          });
          expect(await flow.result).toBeUndefined();
          expect(requests).toHaveLength(1);
        }
      }
    },
  );

  it("ignores an approval at expiry even when the timer has not fired", async () => {
    vi.useFakeTimers();
    const { fetchFn, sent } = approved(6);
    const flow = run(async (url, init) => {
      const response = await fetchFn(url, init);
      if (url.endsWith("/oauth2/token")) vi.setSystemTime(Date.now() + 1000);
      return response;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await flow.result).toBeUndefined();
    expect(flow.last()).toEqual({ _tag: "Failed", reason: "expired" });
    expect(sent).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries a timed-out poll with a fresh signal and the longer interval", async () => {
    vi.useFakeTimers();
    const { fetchFn } = approved(60);
    const polls: AbortSignal[] = [];
    const flow = run(async (url, init) => {
      if (url.endsWith("/oauth2/token")) {
        polls.push(init.signal);
        if (polls.length === 1) return new Response(new ReadableStream());
      }
      return fetchFn(url, init);
    });
    await vi.advanceTimersByTimeAsync(
      5000 + CLOUD_REQUEST_DEADLINE_MS + 10_000,
    );
    expect((await flow.result)?.username).toBe(credential.id);
    expect(polls.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(flow.sleeps).toEqual([5000, 10_000]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels an active request and removes its timer even if the body stays open", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal>();
    const flow = run(async (_url, init) => {
      started.resolve(init.signal);
      return new Response(new ReadableStream());
    }, controller);
    const active = await started.promise;
    flow.dispatch({ _tag: "Cancel" });
    controller.abort();
    expect(await flow.result).toBeUndefined();
    expect(active.aborted).toBe(true);
    expect(flow.last()).toEqual({ _tag: "Idle" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends at expiry when the next poll would start too late", async () => {
    vi.useFakeTimers();
    const { fetchFn, sent } = approved(3);
    const flow = run(fetchFn);
    await vi.advanceTimersByTimeAsync(3000);
    expect(flow.last()).toEqual({ _tag: "Failed", reason: "expired" });
    expect(sent).toHaveLength(1);
    await flow.result;
  });
});

describe("signing in with the device flow", () => {
  it("polls until approval, raises the interval on slow_down, and mints a credential", async () => {
    const { sent, fetchFn } = server(
      [
        oauthError("authorization_pending"),
        oauthError("slow_down"),
        { status: 200, body: tokenAnswer },
      ],
      { status: 201, body: credential },
    );
    const flow = run(fetchFn);

    const login = await flow.result;

    expect(login?.username).toBe("wd_8f2k");
    expect(login && Redacted.value(login.password)).toBe(PASSWORD);
    expect(flow.sleeps).toEqual([5000, 5000, 10000]);
    expect(flow.opened).toEqual([codeAnswer.verification_uri_complete]);
    expect(flow.last()).toEqual({ _tag: "Writing" });
    expect(flow.flows).toContainEqual(
      expect.objectContaining({ _tag: "Code", userCode: "WDJB-MJHT" }),
    );

    const [code, , , token, mint] = sent;
    expect(code?.url).toBe(`${ISSUER}/device/code`);
    expect(Object.fromEntries(new URLSearchParams(code?.body))).toEqual({
      client_id: "zotlit-zotero",
      scope: "webdav",
      resource: `${API}/`,
    });
    expect(token?.url).toBe(`${ISSUER}/oauth2/token`);
    expect(Object.fromEntries(new URLSearchParams(token?.body))).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      client_id: "zotlit-zotero",
      device_code: DEVICE_CODE,
      resource: `${API}/`,
    });
    expect(mint?.url).toBe(`${API}/v1/webdav_credentials`);
    expect(mint?.headers).toMatchObject({
      authorization: `Bearer ${ACCESS_TOKEN}`,
      "x-zotlit-client-version": "2.3.0",
    });
    expect(JSON.parse(mint?.body ?? "")).toEqual({ name: "Zotero on lab-mac" });
  });

  it("keeps polling through a 5xx and a network failure, and doubles the interval after each", async () => {
    const { fetchFn } = server(
      [
        { status: 502, body: undefined },
        "network-error",
        oauthError("authorization_pending"),
        { status: 200, body: tokenAnswer },
      ],
      { status: 201, body: credential },
    );
    const flow = run(fetchFn);

    const login = await flow.result;

    expect(login?.username).toBe("wd_8f2k");
    expect(flow.sleeps).toEqual([5000, 10000, 20000, 5000]);
  });

  it("waits after a 429 as long as ZotLit Cloud asks, then polls again and signs in", async () => {
    const { fetchFn } = server(
      [
        {
          status: 429,
          body: { message: "Too many requests" },
          headers: { "retry-after": "20" },
        },
        { status: 200, body: tokenAnswer },
      ],
      { status: 201, body: credential },
    );
    const flow = run(fetchFn);

    const login = await flow.result;

    expect(login?.username).toBe("wd_8f2k");
    expect(flow.sleeps).toEqual([5000, 20_000]);
  });

  it("keeps an interval of 90 s from ZotLit Cloud after a 5xx", async () => {
    const { fetchFn } = server(
      [
        { status: 503, body: undefined },
        { status: 200, body: tokenAnswer },
      ],
      { status: 201, body: credential },
      { ...codeAnswer, interval: 90 },
    );
    const flow = run(fetchFn);

    await flow.result;

    expect(flow.sleeps).toEqual([90_000, 90_000]);
  });

  it("opens the checked address, not the text of the answer", async () => {
    const { fetchFn } = server(
      [{ status: 200, body: tokenAnswer }],
      { status: 201, body: credential },
      {
        ...codeAnswer,
        verification_uri_complete:
          "HTTPS://ACCOUNT-BETA.ZOTLIT.COM:443/x/../device?user_code=WDJB-MJHT",
      },
    );
    const flow = run(fetchFn);

    await flow.result;

    expect(flow.opened).toEqual([
      "https://account-beta.zotlit.com/device?user_code=WDJB-MJHT",
    ]);
  });

  it("ends as expired when ZotLit Cloud gives no answer until the code expires", async () => {
    const { sent, fetchFn } = server(
      Array.from({ length: 100 }, () => "network-error" as const),
      { status: 201, body: credential },
    );
    const flow = run(fetchFn);

    expect(await flow.result).toBeUndefined();
    expect(flow.last()).toEqual({ _tag: "Failed", reason: "expired" });
    expect(flow.sleeps.every((ms) => ms <= 60_000)).toBe(true);
    expect(sent.some((s) => s.url.includes("/webdav_credentials"))).toBe(false);
  });

  it("refuses a redirect, so the address it names gets no request", async () => {
    const stolen: string[] = [];
    const local = createServer((request, response) => {
      if (request.url === "/stolen") {
        stolen.push(request.method ?? "");
        response.writeHead(200).end("{}");
        return;
      }
      response.writeHead(307, { location: "/stolen" }).end();
    });
    await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve));
    await using _server = local;
    const { port } = local.address() as AddressInfo;
    const flow = run(
      (url, init) =>
        fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, init),
      undefined,
      true,
    );

    expect(await flow.result).toBeUndefined();
    expect(flow.last()).toEqual({ _tag: "Failed", reason: "offline" });
    expect(stolen).toEqual([]);
  });

  it.each([
    ["expired", oauthError("expired_token")],
    ["denied", oauthError("access_denied")],
  ])("ends as %s", async (reason, answer) => {
    const { sent, fetchFn } = server([answer], {
      status: 201,
      body: credential,
    });
    const flow = run(fetchFn);

    expect(await flow.result).toBeUndefined();
    expect(flow.last()).toEqual({ _tag: "Failed", reason });
    expect(sent.some((s) => s.url.includes("/webdav_credentials"))).toBe(false);
  });

  it.each([201, 502, 504])(
    "requires an account check before another attempt after HTTP %i with no credential",
    async (status) => {
      const { fetchFn, sent } = server([{ status: 200, body: tokenAnswer }], {
        status,
        body: undefined,
      });
      const flow = run(fetchFn);
      expect(await flow.result).toBeUndefined();
      expect(
        sent.filter(({ url }) => url.endsWith("/webdav_credentials")),
      ).toHaveLength(1);
      expect(flow.last()).toEqual({ _tag: "Failed", reason: "mint-unknown" });
      expect(paneView(flow.last())).toMatchObject({
        idle: false,
        failure: { account: true, checkAccount: true },
      });
      const start = { _tag: "Start", otherServer: undefined } as const;
      expect(flow.dispatch(start)._tag).toBe("Failed");
      expect(flow.dispatch({ _tag: "Failed", reason: "failed" })).toEqual({
        _tag: "Failed",
        reason: "mint-unknown",
      });
      expect(flow.dispatch({ _tag: "AccountChecked" })._tag).toBe("Idle");
      expect(flow.dispatch(start)._tag).toBe("Requesting");
    },
  );

  it("ends as plan-required when the account has no plan", async () => {
    const { fetchFn } = server([{ status: 200, body: tokenAnswer }], {
      status: 402,
      body: {
        code: "plan_required",
        pricing_url: "https://account-beta.zotlit.com/billing",
      },
    });
    const flow = run(fetchFn);

    expect(await flow.result).toBeUndefined();
    expect(flow.last()).toEqual({ _tag: "Failed", reason: "plan-required" });
  });

  it("ends as offline when ZotLit Cloud cannot be reached", async () => {
    const flow = run(async () => {
      throw new TypeError("NetworkError when attempting to fetch resource.");
    });

    expect(await flow.result).toBeUndefined();
    expect(flow.last()).toEqual({ _tag: "Failed", reason: "offline" });
  });

  it("stops polling after Cancel and ignores what arrives later", async () => {
    const controller = new AbortController();
    const { sent, fetchFn } = server([], { status: 201, body: credential });
    const flow = run(async (url, init) => {
      if (url.endsWith("/oauth2/token")) {
        flow.dispatch({ _tag: "Cancel" });
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      }
      return fetchFn(url, init);
    }, controller);

    expect(await flow.result).toBeUndefined();
    expect(flow.last()).toEqual({ _tag: "Idle" });
    expect(sent).toHaveLength(1);
  });
});

describe("the sign-in page", () => {
  const minted = { status: 201, body: credential };

  it("opens verification_uri with the code when the answer has no verification_uri_complete", async () => {
    const { verification_uri_complete: _, ...plain } = codeAnswer;
    const { fetchFn } = server(
      [{ status: 200, body: tokenAnswer }],
      minted,
      plain,
    );
    const flow = run(fetchFn);

    await flow.result;

    expect(flow.opened).toEqual([
      "https://account-beta.zotlit.com/device?user_code=WDJB-MJHT",
    ]);
  });

  it.each([
    ["a file", "file:///Applications/Calculator.app"],
    ["a script", "javascript:alert(document.domain)"],
    ["http on the account host", "http://account-beta.zotlit.com/device"],
    ["another host", "https://evil.example/device"],
    ["the account host of another line", "https://account.zotlit.com/device"],
    [
      "a host that only starts with the account host",
      "https://account-beta.zotlit.com.evil.example/device",
    ],
    [
      "the account host as user info",
      "https://account-beta.zotlit.com@evil.example/device",
    ],
    [
      "user info on the account host",
      "https://someone@account-beta.zotlit.com/device",
    ],
    ["text that is no address", "account-beta.zotlit.com/device"],
  ])(
    "opens nothing and ends the sign-in as failed for %s",
    async (_, address) => {
      const { sent, fetchFn } = server(
        [{ status: 200, body: tokenAnswer }],
        minted,
        {
          ...codeAnswer,
          verification_uri: address,
          verification_uri_complete: `${address}?user_code=WDJB-MJHT`,
        },
      );
      const flow = run(fetchFn);

      expect(await flow.result).toBeUndefined();
      expect(flow.opened).toEqual([]);
      expect(flow.last()).toEqual({ _tag: "Failed", reason: "failed" });
      expect(sent.map((s) => s.url)).toEqual([`${ISSUER}/device/code`]);
      expect(logs.some((record) => record.level === "warning")).toBe(true);
      expect(JSON.stringify(logs)).not.toContain("WDJB-MJHT");
    },
  );

  it("checks verification_uri too when verification_uri_complete is on the account site", async () => {
    const { fetchFn } = server([], minted, {
      ...codeAnswer,
      verification_uri: "file:///Applications/Calculator.app",
    });
    const flow = run(fetchFn);

    expect(await flow.result).toBeUndefined();
    expect(flow.opened).toEqual([]);
  });
});

describe("the flow", () => {
  const code: Flow = {
    _tag: "Code",
    userCode: "WDJB-MJHT",
    page: "https://account-beta.zotlit.com/device" as AccountPage,
  };

  it("asks first when Zotero syncs with another WebDAV server", () => {
    const confirm = step(
      { _tag: "Idle" },
      { _tag: "Start", otherServer: "https://dav.example.org" },
    );
    expect(confirm).toEqual({
      _tag: "Confirm",
      server: "https://dav.example.org",
    });
    expect(step(confirm, { _tag: "Cancel" })).toEqual({ _tag: "Idle" });
    expect(step(confirm, { _tag: "Confirmed" })).toEqual({
      _tag: "Requesting",
    });
  });

  it("returns to Idle on Cancel from the code and goes on to InUse after the write and Verify Server", () => {
    expect(step(code, { _tag: "Cancel" })).toEqual({ _tag: "Idle" });
    const steps: FlowEvent[] = [
      { _tag: "Approved" },
      { _tag: "Minted" },
      { _tag: "Written" },
      { _tag: "Verified" },
    ];
    expect(steps.reduce(step, code)).toEqual({ _tag: "InUse", justMade: true });
    expect(
      step({ _tag: "InUse", justMade: true }, { _tag: "Stopped" }),
    ).toEqual({ _tag: "Idle" });
  });
});

describe("what the pane shows", () => {
  const shown = {
    idle: false,
    status: undefined,
    failure: undefined,
    userCode: undefined,
    inUse: undefined,
  };

  it.each<[string, Flow, Partial<ReturnType<typeof paneView>>]>([
    ["Idle", { _tag: "Idle" }, { idle: true }],
    ["Confirm", { _tag: "Confirm", server: "https://dav.example.org" }, {}],
    [
      "Requesting",
      { _tag: "Requesting" },
      { status: "zotlit-prefs-cloud-requesting" },
    ],
    [
      "Code",
      {
        _tag: "Code",
        userCode: "WDJB-MJHT",
        page: "https://account-beta.zotlit.com/device" as AccountPage,
      },
      { userCode: "WDJB-MJHT" },
    ],
    ["Minting", { _tag: "Minting" }, { status: "zotlit-prefs-cloud-minting" }],
    [
      "Writing",
      { _tag: "Writing" },
      { status: "zotlit-prefs-cloud-verifying" },
    ],
    [
      "Verifying",
      { _tag: "Verifying" },
      { status: "zotlit-prefs-cloud-verifying" },
    ],
    ["InUse", { _tag: "InUse", justMade: true }, { inUse: { justMade: true } }],
    [
      "Failed offline",
      { _tag: "Failed", reason: "offline" },
      {
        idle: true,
        failure: {
          text: "zotlit-prefs-cloud-failed-offline",
          pricing: false,
          account: false,
          checkAccount: false,
        },
      },
    ],
    [
      "Failed plan-required",
      { _tag: "Failed", reason: "plan-required" },
      {
        idle: true,
        failure: {
          text: "zotlit-prefs-cloud-failed-plan",
          pricing: true,
          account: false,
          checkAccount: false,
        },
      },
    ],
    [
      "Failed not-saved",
      { _tag: "Failed", reason: "not-saved" },
      {
        idle: true,
        failure: {
          text: "zotlit-prefs-cloud-failed-not-saved",
          pricing: false,
          account: true,
          checkAccount: false,
        },
      },
    ],
  ])("%s", (_, flow, view) => {
    expect(paneView(flow)).toEqual({ ...shown, ...view });
  });
});

describe("the flow after Zotero's file sync settings change", () => {
  const off: FileSyncState = { _tag: "Off" };
  const inUse: FileSyncState = {
    _tag: "InUse",
    record: {
      line: "beta",
      username: "wd_8f2k",
      prior: {
        enabled: false,
        protocol: "zotero",
        scheme: "https",
        url: "",
        username: "",
      },
    },
    address: { scheme: "https", url: "storage-beta.zotlit.com" },
  };
  const requesting: Flow = { _tag: "Requesting" };
  const shownInUse: Flow = { _tag: "InUse", justMade: true };

  it("shows ZotLit Cloud in use once Zotero uses it, and Idle once Zotero stops", () => {
    expect(refreshedFlow({ _tag: "Idle" }, inUse)).toEqual({
      _tag: "InUse",
      justMade: false,
    });
    expect(refreshedFlow({ _tag: "Failed", reason: "offline" }, inUse)).toEqual(
      { _tag: "InUse", justMade: false },
    );
    expect(refreshedFlow(shownInUse, off)).toEqual({ _tag: "Idle" });
  });

  it("keeps the flow when nothing changed or a sign-in runs", () => {
    expect(refreshedFlow(shownInUse, inUse)).toBe(shownInUse);
    expect(refreshedFlow(requesting, inUse)).toBe(requesting);
  });
});

describe("decoding the answers of ZotLit Cloud", () => {
  it("reads a device code and takes 5 s when no interval is given", async () => {
    const { fetchFn } = server([{ status: 200, body: tokenAnswer }], {
      status: 201,
      body: credential,
    });
    const flow = run(fetchFn);
    await flow.result;
    expect(flow.flows[0]).toMatchObject({
      _tag: "Code",
      userCode: "WDJB-MJHT",
    });
    expect(flow.sleeps).toEqual([5000]);

    const broken = run(
      server([], { status: 201, body: credential }, { user_code: "X" }).fetchFn,
    );
    await broken.result;
    expect(broken.last()).toEqual({ _tag: "Failed", reason: "failed" });
  });

  it("reads a token answer with no refresh token and no id token", async () => {
    const minted = { status: 201, body: credential };
    const approved = run(
      server([{ status: 200, body: tokenAnswer }], minted).fetchFn,
    );
    await approved.result;
    expect(approved.flows).toContainEqual({ _tag: "Minting" });

    const refused = run(server([oauthError("invalid_grant")], minted).fetchFn);
    await refused.result;
    expect(refused.last()).toEqual({ _tag: "Failed", reason: "failed" });
  });

  it("reads the credential and flags an uncertain connection if its password is missing", () => {
    expect(decodeMint(201, credential)).toMatchObject({
      _tag: "Minted",
      login: { username: "wd_8f2k" },
    });
    expect(decodeMint(201, { ...credential, password: undefined })).toEqual({
      _tag: "Unknown",
    });
  });

  it("names the credential in at most 100 characters", () => {
    expect(credentialName(`  Zotero on ${"x".repeat(200)}`)).toHaveLength(100);
    expect(credentialName(" Zotero on lab-mac ")).toBe("Zotero on lab-mac");
  });
});

describe("secrets", () => {
  it("keeps the device code, the token and the password out of the flow states and the log records", async () => {
    const { fetchFn } = server(
      [oauthError("slow_down"), { status: 200, body: tokenAnswer }],
      { status: 201, body: credential },
    );
    const flow = run(fetchFn);
    await flow.result;
    const offline = run(async () => {
      throw new TypeError("NetworkError when attempting to fetch resource.");
    });
    await offline.result;

    const seen = JSON.stringify([flow.flows, offline.flows, logs]);
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [DEVICE_CODE, ACCESS_TOKEN, PASSWORD]) {
      expect(seen).not.toContain(secret);
    }
  });
});
