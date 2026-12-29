import { Option, Schema } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

export interface CloudConfig {
  readonly accountOrigin: string;
  readonly apiOrigin: string;
  readonly apiAudience: string;
  readonly issuer: string;
}

const pagePaths = {
  account: "account",
  files: "files",
  billing: "billing",
  "zotero-access": "account?zotero=access",
};

export type CloudPage = keyof typeof pagePaths;

declare const onAccountSite: unique symbol;

export type AccountPage = string & { readonly [onAccountSite]: true };

export function accountPage(
  { accountOrigin }: CloudConfig,
  text: string,
): Option.Option<AccountPage> {
  const url = URL.parse(text);
  return url?.origin === accountOrigin &&
    url.username === "" &&
    url.password === ""
    ? Option.some(url.href as AccountPage)
    : Option.none();
}

export const linePricingUrl = () => {
  if (__CLOUD_LINE__ === null)
    throw new Error("A build without a cloud line offers no plan.");
  return lineOrigins(__CLOUD_LINE__).pricingUrl;
};

export const cloudPageUrl = ({ accountOrigin }: CloudConfig, page: CloudPage) =>
  `${accountOrigin}/${pagePaths[page]}` as AccountPage;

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
