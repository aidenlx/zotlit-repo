import { Context, Effect, Layer } from "effect";

export class Clipboard extends Context.Service<
  Clipboard,
  { readonly copy: (text: string) => Effect.Effect<void> }
>()("zotlit/zotero/Clipboard") {}

export const layerClipboard = Layer.succeed(Clipboard, {
  copy: Effect.fn("Clipboard.copy")((text: string) =>
    Effect.sync(() => Zotero.Utilities.Internal.copyTextToClipboard(text)),
  ),
});
