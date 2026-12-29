import { Context, Effect, Layer } from "effect";

export interface Question {
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
  readonly cancel: string;
}

export class Dialogs extends Context.Service<
  Dialogs,
  {
    readonly alert: (title: string, message: string) => Effect.Effect<void>;
    readonly confirm: (
      window: Window,
      question: Question,
    ) => Effect.Effect<boolean>;
  }
>()("zotlit/zotero/Dialogs") {}

export const layerDialogs = Layer.succeed(Dialogs, {
  alert: Effect.fn("Dialogs.alert")((title: string, message: string) =>
    Effect.sync(() => Zotero.alert(Zotero.getMainWindow(), title, message)),
  ),
  confirm: Effect.fn("Dialogs.confirm")(
    (window: Window, { title, message, confirm, cancel }: Question) =>
      Effect.sync(() => {
        const { prompt } = Services;
        const pressed = prompt.confirmEx(
          window,
          title,
          message,
          (prompt.BUTTON_POS_0 + prompt.BUTTON_POS_1) *
            prompt.BUTTON_TITLE_IS_STRING,
          confirm,
          cancel,
          null,
          null,
          {},
        );
        return pressed === 0;
      }),
  ),
});
