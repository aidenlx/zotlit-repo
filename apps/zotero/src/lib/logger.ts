import type { LogLevel } from "#kit/log.ts";
import { Effect, Layer, Stream } from "effect";

import { isLogLevel, layerZoteroLog, setConsoleLevel } from "#kit/log.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const CONSOLE_LEVEL = "extensions.zotlit.log.console-level";

function consoleLevelOf(pref: unknown): LogLevel {
  const level = isLogLevel(pref) ? pref : "warning";
  return __DEV__ && level !== "trace" ? "debug" : level;
}

export const layerLogging = Layer.effectDiscard(
  Effect.gen(function* () {
    const prefs = yield* CompanionPrefs;
    const initial = yield* prefs.get(CONSOLE_LEVEL);
    setConsoleLevel(consoleLevelOf(initial));
    yield* prefs.changes(CONSOLE_LEVEL).pipe(
      Stream.runForEach((value) =>
        Effect.sync(() => setConsoleLevel(consoleLevelOf(value))),
      ),
      Effect.forkScoped,
    );
  }),
).pipe(Layer.provideMerge(layerZoteroLog));
