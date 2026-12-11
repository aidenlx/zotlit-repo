import { getLogger } from "@logtape/logtape";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

declare const onAccountSite: unique symbol;

export type SignInPage = string & { readonly [onAccountSite]: true };

function onAccountSiteOf(line: WorkerLine, text: string) {
  const url = URL.parse(text);
  if (
    url?.origin === lineOrigins(line).accountOrigin &&
    url.username === "" &&
    url.password === ""
  ) {
    return url.href as SignInPage;
  }
  logger.warning(
    "the sign-in page is not on the account site; opened nothing",
    {
      scheme: url?.protocol,
      host: url?.host,
    },
  );
  return undefined;
}

export function signInPage(
  line: WorkerLine,
  uri: string,
  complete: string | undefined,
): SignInPage | undefined {
  const page = onAccountSiteOf(line, uri);
  if (page === undefined || complete === undefined) return page;
  return onAccountSiteOf(line, complete);
}
