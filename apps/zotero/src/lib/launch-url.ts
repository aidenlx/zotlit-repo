import { getLogger } from "@logtape/logtape";

const logger = getLogger(["zotlit", "zotero", "launch-url"]);

function isMissingPrincipalFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { result?: unknown }).result ===
      Components.results.NS_ERROR_ILLEGAL_VALUE
  );
}

export function launchExternalUrl(url: string): void {
  try {
    Zotero.launchURL(url);
    return;
  } catch (error) {
    if (!isMissingPrincipalFailure(error)) throw error;
    // The query can hold a sign-in code, so the log names the scheme and host.
    const { protocol, host } = URL.canParse(url) ? new URL(url) : {};
    logger.warn("retrying external launch with a system principal", {
      scheme: protocol,
      host,
    });
  }

  const { io, scriptSecurityManager } = Services;
  Cc["@mozilla.org/uriloader/external-protocol-service;1"]!.getService(
    Ci.nsIExternalProtocolService,
  ).loadURI(io.newURI(url), scriptSecurityManager.getSystemPrincipal());
}
