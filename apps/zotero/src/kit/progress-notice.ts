import { Context, Effect, Layer } from "effect";

const CLOSE_MS = 8000;

export interface ProgressResult {
  readonly title: string;
  readonly message: string;
}

export class ProgressNotice extends Context.Service<
  ProgressNotice,
  {
    readonly during: <E, R>(
      running: string,
      work: Effect.Effect<ProgressResult, E, R>,
      window?: Window,
    ) => Effect.Effect<void, E, R>;
  }
>()("zotlit/zotero/ProgressNotice") {}

export const layerProgressNotice = Layer.succeed(ProgressNotice, {
  during: Effect.fnUntraced(function* <E, R>(
    running: string,
    work: Effect.Effect<ProgressResult, E, R>,
    window?: Window,
  ) {
    const progress = new Zotero.ProgressWindow({
      window: window ?? Zotero.getMainWindow(),
    });
    progress.changeHeadline(running);
    progress.show();
    yield* work.pipe(
      Effect.map(({ title, message }) => {
        progress.changeHeadline(title);
        progress.addDescription(message);
      }),
      Effect.ensuring(Effect.sync(() => progress.startCloseTimer(CLOSE_MS))),
      Effect.onInterrupt(() => Effect.sync(() => progress.close())),
    );
  }),
});
