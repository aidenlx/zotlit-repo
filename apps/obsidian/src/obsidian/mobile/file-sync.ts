import { Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";

import {
  cloudSource,
  layerFileHttpClient,
  openCloudFile,
} from "@zotlit/account/core/file-source.ts";
import type { AccountFiles } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type {
  FileSyncSource,
  RangedFileSyncSource,
} from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { layerFileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";

/**
 * ZotLit Cloud as a source: it reads ranges on demand, a signed-out account
 * signs in first, and ZotLit Cloud answers whether the account has a plan.
 */
export const zotlitCloudSource = (
  files: AccountFiles,
  plan: AccountPlan["Service"],
  http: HttpClient.HttpClient,
): RangedFileSyncSource => ({
  id: "zotlit-cloud",
  shape: "ranged",
  need: Option.match(plan, {
    onNone: () => Effect.succeed(null),
    onSome: ({ current }) =>
      Effect.map(current, (state) =>
        state === "signed-out" ? ({ kind: "signed-out" } as const) : null,
      ),
  }),
  locate: ({ key }) =>
    openCloudFile(files, key).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    ),
  network: (key) =>
    cloudSource(files, key).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    ),
});

/** The sources of a Mobile build: ZotLit Cloud when the build has its line. */
export const mobileFileSources = Effect.gen(function* () {
  const cloud = yield* CloudFiles;
  const plan = yield* AccountPlan;
  const http = yield* HttpClient.HttpClient;
  return Option.match(cloud, {
    onNone: (): FileSyncSource[] => [],
    onSome: (files) => [zotlitCloudSource(files, plan, http)],
  });
});

export const layerMobileFileSync = layerFileSync(
  mobileFileSources,
  Effect.succeed("zotlit-cloud" as const),
).pipe(Layer.provide(layerFileHttpClient));
