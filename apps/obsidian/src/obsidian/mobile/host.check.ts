import type { obsidianFeatures } from "#obsidian/features.ts";

import type { MissingServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
import { defineHost } from "@zotlit/plugin-shell/obsidian/compose.ts";
import type { platform } from "@zotlit/plugin-shell/obsidian/platform.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { mobileHost } from "./host.ts";

export const checkedMobileHost = defineHost(mobileHost);

type Expect<T extends true> = T;
type Equals<A, B> = [A, B] extends [B, A] ? true : false;
type _WithoutCapabilities = Expect<
  Equals<
    Extract<
      MissingServices<readonly [typeof platform, ...typeof obsidianFeatures]>,
      ZoteroReads
    >,
    ZoteroReads
  >
>;
