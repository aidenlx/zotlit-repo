import { Option, Schema } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

export interface CloudConfig {
  readonly accountOrigin: string;
  readonly apiOrigin: string;
  readonly apiAudience: string;
  readonly issuer: string;
}

export type CloudPage = "account" | "billing";

export const cloudPageUrl = ({ accountOrigin }: CloudConfig, page: CloudPage) =>
  `${accountOrigin}/${page}`;

const CloudOrigins = Schema.Struct({
  accountOrigin: Schema.String,
  apiOrigin: Schema.String,
});

const decodeOrigins = Schema.decodeUnknownOption(CloudOrigins);

export function cloudConfig(line: WorkerLine, override?: unknown): CloudConfig {
  return Option.match(decodeOrigins(override), {
    onNone: () => lineOrigins(line),
    onSome: ({ accountOrigin, apiOrigin }) => ({
      accountOrigin,
      apiOrigin,
      apiAudience: `${apiOrigin}/`,
      issuer: `${accountOrigin}/api/auth`,
    }),
  });
}
