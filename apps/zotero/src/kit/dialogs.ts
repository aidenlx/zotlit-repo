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

export interface Question {
  readonly title: string;
  readonly message: string;
  /** The verb of each button. */
  readonly confirm: string;
  readonly cancel: string;
}

/** PROTOTYPE. A question with a verb on each button, in place of OK and Cancel. */
export function ask(window: Window, question: Question): boolean {
  const { prompt } = Services;
  const flags =
    (prompt.BUTTON_POS_0 + prompt.BUTTON_POS_1) * prompt.BUTTON_TITLE_IS_STRING;
  const { title, message, confirm, cancel } = question;
  return (
    prompt.confirmEx(
      window,
      title,
      message,
      flags,
      confirm,
      cancel,
      null,
      null,
      {},
    ) === 0
  );
}
