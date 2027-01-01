import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { zoteroPrefFixture } from "./__fixtures__/zotero-pref.ts";

it.effect(
  "keeps released reads and no-op writes after the whole runtime closes",
  () =>
    Effect.gen(function* () {
      const f = yield* zoteroPrefFixture(() =>
        Effect.succeed(
          'user_pref("extensions.zotero.baseAttachmentPath", "/attachments");',
        ),
      );
      const pref = f.pref;
      yield* pref.setDataDir("/last-data");
      yield* f.runtime.disposeEffect;
      const last = yield* f.pref.current;
      expect(last.dataDir).toBe("/last-data");
      const getResult = yield* pref.get("baseAttachmentPath");
      expect(getResult).toBe("/attachments");
      const missingPref = yield* pref.get("missing");
      expect(missingPref).toBeUndefined();
      const setDataDirResult = yield* pref.setDataDir("/after-close");
      expect(setDataDirResult).toBeUndefined();
      const setProfileDirResult = yield* pref.setProfileDir("/after-close");
      expect(setProfileDirResult).toBeUndefined();
      const current = yield* pref.current;
      expect(current).toEqual(last);
      expect(f.saved()).toEqual({
        profileDir: "/profile",
        dataDir: "/last-data",
      });
    }),
);
