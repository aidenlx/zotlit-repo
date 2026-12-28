import type { PdfReaderRegistration } from "#/obsidian/register.ts";
import * as Redacted from "effect/Redacted";

import type { ReaderApi } from "@zotlit/reader-api";

export function makeReaderApi(
  registration: Omit<PdfReaderRegistration, "api">,
  pdfjsBuild: string,
): ReaderApi {
  return {
    pdfjsBuild,
    viewType: registration.viewType,
    addExtension: (extension) => registration.addExtension(extension),
    open: async (file, options) =>
      (await registration.open(file, options)) === null
        ? "file-missing"
        : "opened",
    openSource: async (source, options) =>
      (await registration.openSource(source, options))?.reader ?? null,
    openPending: async (source, options) =>
      (await registration.openPending(source, options)) !== null,
    readerOf: (view) => registration.readerOf(view),
    loadDocument: (source, options = {}) => {
      const { password, ...rest } = options;
      return registration.engine.load(source, {
        ...rest,
        ...(password === undefined
          ? {}
          : { password: Redacted.make(password) }),
      });
    },
    onClose: (listener) => registration.onClose(listener),
    routeEmbeds: (route) => registration.routeEmbeds(route),
    addSourceResolver: (resolver) => registration.addSourceResolver(resolver),
    addressLinks: (address) => registration.addressLinks(address),
  };
}
