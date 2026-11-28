import type { Effect, Option } from "effect";
import { Context } from "effect";

import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";

export class VaultDisk extends Context.Service<
  VaultDisk,
  {
    readonly basePath: string;
    fullPath(path: string): Effect.Effect<string>;
    reconcileFile(path: string): Effect.Effect<void, VaultError>;
  }
>()("zotlit/obsidian/VaultDisk") {}

export class VaultDiskOption extends Context.Service<
  VaultDiskOption,
  Option.Option<VaultDisk["Service"]>
>()("zotlit/obsidian/VaultDiskOption") {}
