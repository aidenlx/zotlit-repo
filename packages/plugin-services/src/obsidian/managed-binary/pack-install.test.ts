import { expect, it } from "@effect/vitest";
import { Effect, Fiber, SubscriptionRef } from "effect";

import { makePackInstall } from "./pack-install.ts";

import { packRelease } from "#core/managed-binary/resource-pack.ts";

it.effect("joins a second select to the install that runs", () =>
  Effect.gen(function* () {
    const answer = Promise.withResolvers<boolean>();
    const versions: string[] = [];
    const install = yield* makePackInstall("core", {
      installPlugin: (_repo, version) => {
        versions.push(version);
        return answer.promise;
      },
    });
    const first = yield* Effect.forkChild(install.run(), {
      startImmediately: true,
    });
    const second = yield* Effect.forkChild(install.run(), {
      startImmediately: true,
    });
    const during = yield* SubscriptionRef.get(install.state);
    expect(during).toBe("installing");
    answer.resolve(true);
    const answers = yield* Fiber.joinAll([first, second]);
    const after = yield* SubscriptionRef.get(install.state);
    expect(answers).toEqual([true, true]);
    expect(versions).toEqual([packRelease("core").version]);
    expect(after).toBe("installed");
  }),
);

it.effect("installs again after a failure, at the version of the caller", () =>
  Effect.gen(function* () {
    const answers = [
      () => Promise.reject(new Error("offline")),
      async () => true,
    ];
    const versions: string[] = [];
    const install = yield* makePackInstall("core", {
      installPlugin: (_repo, version) => {
        versions.push(version);
        return answers.shift()!();
      },
    });
    const first = yield* install.run("8.0.0");
    const between = yield* SubscriptionRef.get(install.state);
    const second = yield* install.run("8.0.0");
    expect([first, between, second]).toEqual([false, "failed", true]);
    expect(versions).toEqual(["8.0.0", "8.0.0"]);
  }),
);
