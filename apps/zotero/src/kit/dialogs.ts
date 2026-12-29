import { Context, Effect, Layer } from "effect";

export class Dialogs extends Context.Service<
  Dialogs,
  {
    readonly alert: (title: string, message: string) => Effect.Effect<void>;
    readonly confirm: (
      window: Window,
      title: string,
      message: string,
    ) => Effect.Effect<boolean>;
  }
>()("zotlit/zotero/Dialogs") {}

export const layerDialogs = Layer.succeed(Dialogs, {
  alert: Effect.fn("Dialogs.alert")((title: string, message: string) =>
    Effect.sync(() => Zotero.alert(Zotero.getMainWindow(), title, message)),
  ),
  confirm: Effect.fn("Dialogs.confirm")(
    (window: Window, title: string, message: string) =>
      Effect.sync(() => Services.prompt.confirm(window, title, message)),
  ),
});
