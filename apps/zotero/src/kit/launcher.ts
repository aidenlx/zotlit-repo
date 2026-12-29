import { Context, Effect, Layer, Schema } from "effect";

import { getLogger } from "./log.ts";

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
    const { protocol, host } = URL.parse(url) ?? {};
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

export class LaunchError extends Schema.TaggedError<
  LaunchError,
  { readonly brand: unique symbol }
>()("LaunchError", { cause: Schema.Defect() }) {}

export class Launcher extends Context.Service<
  Launcher,
  { readonly open: (url: string) => Effect.Effect<void, LaunchError> }
>()("zotlit/zotero/Launcher") {}

export const layerLauncher = Layer.succeed(Launcher, {
  open: Effect.fn("Launcher.open")((url: string) =>
    Effect.try({
      try: () => launchExternalUrl(url),
      catch: (cause) => LaunchError.make({ cause }),
    }),
  ),
});
