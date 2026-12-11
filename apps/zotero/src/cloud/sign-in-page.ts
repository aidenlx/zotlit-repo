import { getLogger } from "@logtape/logtape";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

declare const onAccountSite: unique symbol;

// An address on the account site of the add-on's line. Zotero hands most
// schemes to the operating system, so only this type reaches the browser.
export type SignInPage = string & { readonly [onAccountSite]: true };

function onAccountSiteOf(line: WorkerLine, text: string) {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (
    url?.origin === lineOrigins(line).accountOrigin &&
    url.username === "" &&
    url.password === ""
  ) {
    return url.href as SignInPage;
  }
  // The query holds the user code, so the log names only the scheme and host.
  logger.warning(
    "the sign-in page is not on the account site; opened nothing",
    {
      scheme: url?.protocol,
      host: url?.host,
    },
  );
  return undefined;
}

// verification_uri_complete when the answer has one, else verification_uri.
// Both must be on the account site.
export function signInPage(
  line: WorkerLine,
  uri: string,
  complete: string | undefined,
): SignInPage | undefined {
  const page = onAccountSiteOf(line, uri);
  if (page === undefined || complete === undefined) return page;
  return onAccountSiteOf(line, complete);
}
