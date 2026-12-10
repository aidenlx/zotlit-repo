import { assert, describe, it } from "@effect/vitest";
import { Context, Duration, Effect, Layer, Redacted } from "effect";
import { Base64Url } from "effect/encoding";
import { TestClock } from "effect/testing";
import { onTestFinished, vi } from "vitest";

import {
  enableStartupLogging,
  logServices,
  releaseLogOutputs,
} from "@zotlit/plugin-kernel/effect-log.ts";

import { Account, layerAccount } from "./account.ts";

import { fetchCloud } from "#__fixtures__/fetch-cloud.ts";
import { textIn } from "#__fixtures__/log-values.ts";
import {
  memoryPendingStore,
  memoryRevocationStore,
  memoryTokenStore,
  recordingBrowser,
} from "#__fixtures__/ports.ts";
import { SCRIPTED_CLOUD } from "#__fixtures__/scripted-cloud.ts";

const SECRETS = {
  code: "CodeMarker",
  access: "AccessMarker",
  refresh: "RefreshMarker",
  id: [
    "e30",
    Base64Url.encode(JSON.stringify({ sid: "IdMarker" })),
    "sig",
  ].join("."),
  body: "BodyMarker",
};
const REQUEST_ID = "req_LogMarker";
const granted = () =>
  Response.json({
    access_token: SECRETS.access,
    refresh_token: SECRETS.refresh,
    id_token: SECRETS.id,
    token_type: "Bearer",
    expires_in: 900,
  });
const rejected = () =>
  Response.json(
    { error: "invalid_grant", error_description: SECRETS.body },
    { status: 400 },
  );

const refusedWith = (error: string) => () =>
  Response.json({ error }, { status: 400 });

describe("what the account writes to the console of the plugin", () => {
  it.effect("names each failed request and holds no credential of it", () => {
    const consoles = (
      ["log", "info", "debug", "warn", "error", "trace"] as const
    ).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    enableStartupLogging();
    onTestFinished(() => {
      releaseLogOutputs();
      for (const spy of consoles) spy.mockRestore();
    });
    return Effect.gen(function* () {
      const cloud = fetchCloud();
      const pending = memoryPendingStore();
      const browser = recordingBrowser();
      const context = yield* Layer.build(
        layerAccount({
          vaultId: "vault-a",
          clientVersion: "2.3.0",
          config: Effect.succeed(SCRIPTED_CLOUD),
        }).pipe(
          Layer.provide([
            pending.layer,
            browser.layer,
            memoryTokenStore().layer,
            memoryRevocationStore().layer,
            cloud.layer,
          ]),
        ),
      );
      const service = Context.get(context, Account);
      const verifiers: string[] = [];
      const signInWith = Effect.gen(function* () {
        yield* service.signIn;
        verifiers.push(
          ...Array.from(pending.transactions.values(), ({ codeVerifier }) =>
            Redacted.value(codeVerifier),
          ),
        );
        yield* service.receiveCallback({
          state: new URL(browser.opened.at(-1)!).searchParams.get("state")!,
          code: Redacted.make(SECRETS.code),
          iss: SCRIPTED_CLOUD.issuer,
        });
      });

      cloud.script.token = refusedWith(SECRETS.body);
      yield* signInWith;
      cloud.script.token = () => new Response(SECRETS.body);
      yield* signInWith;
      cloud.script.token = () => Promise.reject(new TypeError(SECRETS.body));
      yield* signInWith;
      cloud.script.token = granted;
      cloud.script.me = () =>
        new Response(SECRETS.body, {
          status: 500,
          headers: { "request-id": REQUEST_ID },
        });
      yield* signInWith;
      yield* TestClock.adjust(Duration.minutes(16));
      cloud.script.token = rejected;
      yield* service.reload;
      cloud.script.token = granted;
      yield* signInWith;
      cloud.script.revoke = refusedWith(SECRETS.body);
      yield* service.signOut;
      const unreadable = `{"refreshToken":"${SECRETS.refresh}"}`;
      yield* Layer.build(
        layerAccount({
          vaultId: "vault-b",
          clientVersion: "2.3.0",
          config: Effect.succeed(SCRIPTED_CLOUD),
        }).pipe(
          Layer.provide([
            memoryPendingStore().layer,
            recordingBrowser().layer,
            memoryTokenStore(unreadable).layer,
            memoryRevocationStore().layer,
            cloud.layer,
          ]),
        ),
      );

      const written = consoles.flatMap((spy) => spy.mock.calls);
      const text = textIn(written);
      assert.lengthOf(verifiers, 5);
      assert.include(browser.ended.at(-1), "id_token_hint=");
      for (const secret of [...Object.values(SECRETS), ...verifiers])
        assert.notInclude(text, secret);
      assert.lengthOf(
        written.filter((line) => !textIn(line).includes("Refused an event")),
        9,
      );
      assert.lengthOf(
        written.filter((line) => textIn(line).includes("Refused an event")),
        6,
      );
      assert.lengthOf(
        written.filter((line) =>
          textIn(line).includes("Removed a stored account session"),
        ),
        1,
      );
      for (const part of [
        "exchange",
        "refresh",
        "read-account",
        "revoke",
        "refused",
        "Removed a stored account session that this build cannot use",
        REQUEST_ID,
      ])
        assert.include(text, part);
    }).pipe(Effect.provide(logServices));
  });
});
