import type { FluentMessage } from "#lib/l10n.ts";
import { Context, Effect, Layer } from "effect";

import { getLogger } from "./log.ts";

import { FLUENT_FILE_NAME } from "#constant.ts";

const logger = getLogger(["zotlit", "zotero", "l10n"]);

const FTL_FILES = [FLUENT_FILE_NAME];

export const localization = new Localization(FTL_FILES);

export class L10n extends Context.Service<
  L10n,
  {
    readonly formatValue: (
      message: FluentMessage,
    ) => Effect.Effect<string | null>;
    readonly attachWindow: (window: Window) => void;
  }
>()("zotlit/zotero/L10n") {}

function attachWindow(window: Window): void {
  for (const path of FTL_FILES) window.MozXULElement.insertFTLIfNeeded(path);
  logger.debug("attached fluent files to window", {
    paths: FTL_FILES,
    href: window.location.href,
  });
}

function detachWindow(window: Window): void {
  for (const path of FTL_FILES)
    for (const link of window.document.querySelectorAll(
      `link[rel="localization"][href="${path}"]`,
    ))
      link.remove();
}

export const layerL10n = Layer.effect(
  L10n,
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        for (const window of Zotero.getMainWindows()) attachWindow(window);
      }),
      () =>
        Effect.sync(() => {
          for (const window of Zotero.getMainWindows()) detachWindow(window);
        }),
    );
    return L10n.of({
      formatValue: Effect.fnUntraced(function* (message: FluentMessage) {
        return yield* Effect.promise(() =>
          localization.formatValue(
            message.id,
            "args" in message ? message.args : undefined,
          ),
        );
      }),
      attachWindow,
    });
  }),
);
