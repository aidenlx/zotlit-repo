import type { AccountFiles } from "#core/files.ts";
import { Context, Effect, Layer, Option } from "effect";

import { Account } from "#core/account.ts";

export class CloudFiles extends Context.Service<
  CloudFiles,
  Option.Option<AccountFiles>
>()("zotlit/account/CloudFiles") {}

export const layerCloudFiles: Layer.Layer<CloudFiles, never, Account> =
  Layer.effect(
    CloudFiles,
    Effect.map(Account, (account) =>
      CloudFiles.of(Option.some(account.api.files)),
    ),
  );

export const layerNoCloudFiles: Layer.Layer<CloudFiles> = Layer.succeed(
  CloudFiles,
  CloudFiles.of(Option.none()),
);
