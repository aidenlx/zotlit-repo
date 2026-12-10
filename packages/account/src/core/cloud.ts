import { Option, Schema } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

export interface CloudConfig {
  readonly accountOrigin: string;
  readonly apiOrigin: string;
  readonly apiAudience: string;
  readonly issuer: string;
}

export type CloudPage = "account";

declare const onAccountSite: unique symbol;

// An address on the account site of the line. Only this type reaches the browser.
export type AccountPage = string & { readonly [onAccountSite]: true };

export function accountPage(
  { accountOrigin }: CloudConfig,
  text: string,
): Option.Option<AccountPage> {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return url?.origin === accountOrigin &&
    url.username === "" &&
    url.password === ""
    ? Option.some(url.href as AccountPage)
    : Option.none();
}

export const cloudPageUrl = ({ accountOrigin }: CloudConfig, page: CloudPage) =>
  `${accountOrigin}/${page}` as AccountPage;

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
