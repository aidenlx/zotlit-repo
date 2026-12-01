import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { profileRevisionAtom } from "@zotlit/notes/obsidian/profile/atoms.ts";
import { templateRevisionAtom } from "@zotlit/notes/obsidian/template/atoms.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  noteIndexSnapshotAtom,
  noteIndexStructureRevisionAtom,
} from "@zotlit/plugin-services/obsidian/note-index/atoms.ts";

import { NoteReplacedKeys } from "./note-ports.ts";

const noteRevisionAtom = Atom.family((path: string) =>
  Atom.map(noteIndexSnapshotAtom, (snapshot) => snapshot.paths[path] ?? 0),
);

export const replacedKeysAtom = Atom.family((path: string) =>
  viewRuntime.atom((get) => {
    get(noteRevisionAtom(path));
    get(noteIndexStructureRevisionAtom);
    get(profileRevisionAtom);
    get(templateRevisionAtom);
    return Effect.gen(function* () {
      const file = yield* (yield* Vault).getFileByPath(path);
      if (!file) return new Set<string>();
      return yield* (yield* NoteReplacedKeys).replacedKeys(file);
    });
  }),
);
