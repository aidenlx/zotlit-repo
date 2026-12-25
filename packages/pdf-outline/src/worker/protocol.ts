import type { GeneratedEntry } from "#decode.ts";
import type { OutlineModelFiles } from "#model.ts";

import type { Backend } from "./backend.ts";

export type OutlineRequest =
  | { readonly kind: "load"; readonly files: OutlineModelFiles }
  | {
      readonly kind: "outline";
      readonly parts: readonly Uint8Array<ArrayBuffer>[];
    };

export type OutlineReply =
  | {
      readonly ok: true;
      readonly entries: readonly GeneratedEntry[];
      readonly backend: Backend;
    }
  | { readonly ok: false; readonly message: string };

export interface OutlineMessage {
  readonly request: OutlineRequest;
  readonly reply: MessagePort;
}
