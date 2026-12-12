import type { AccountFiles } from "#core/files.ts";
import { Context, Effect, Layer, Option } from "effect";

import { Account } from "#core/account.ts";

export class CloudFiles extends Context.Service<
  CloudFiles,
  Option.Option<AccountFiles>
>()("zotlit/account/CloudFiles") {}

export const layerCloudFiles: Layer.Layer<CloudFiles, never, Account> =
  /* @__PURE__ */ Layer.effect(
    CloudFiles,
    /* @__PURE__ */ Effect.withSpan(
      /* @__PURE__ */ Effect.map(Account, (account) =>
        CloudFiles.of(Option.some(account.api.files)),
      ),
      "CloudFiles.offered",
    ),
  );

export const layerNoCloudFiles: Layer.Layer<CloudFiles> = Layer.succeed(
  CloudFiles,
  CloudFiles.of(Option.none()),
);
