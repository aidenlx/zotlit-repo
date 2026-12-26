import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { held, viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { PackInstallState } from "@zotlit/plugin-services/obsidian/managed-binary/pack-install.ts";

import { BibliographyRender } from "./render-cache.ts";
import type { PandocEngineStatus } from "./service.ts";
import { PandocEngine } from "./service.ts";

export const pandocEngineAtom = held<PandocEngineStatus>(
  Stream.unwrap(
    Effect.map(PandocEngine, (engine) =>
      Stream.concat(Stream.fromEffect(engine.current), engine.changes),
    ),
  ),
  null,
);

export const pandocPackInstallAtom = held<PackInstallState>(
  Stream.unwrap(Effect.map(PandocEngine, ({ installs }) => installs)),
  "idle",
);

export const installPandocPackCommand = viewRuntime.fn(() =>
  Effect.flatMap(PandocEngine, ({ install }) => install),
);

export const bibliographyRevisionsAtom = held(
  Stream.unwrap(
    Effect.map(BibliographyRender, (renders) =>
      Stream.scan(
        renders.events,
        (): Readonly<Record<string, number>> => ({}),
        (revisions, event) => {
          const key = event._tag === "invalidated" ? "*" : event.key;
          return { ...revisions, [key]: (revisions[key] ?? 0) + 1 };
        },
      ),
    ),
  ),
  {},
);

export const bibliographyRevisionAtom = Atom.map(
  bibliographyRevisionsAtom,
  (revisions) => revisions["*"] ?? 0,
);
