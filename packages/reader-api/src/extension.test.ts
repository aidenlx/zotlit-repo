import { expectTypeOf, it } from "vitest";

import type { ReaderExtension } from "./index.ts";

it("types each attach by what is open: a vault file or a source with no file", () => {
  const extension: ReaderExtension = {
    id: "probe",
    attach: ({ host }) => {
      expectTypeOf(host.file.path).toBeString();
    },
    attachSource: ({ host }) => {
      expectTypeOf(host.source).toEqualTypeOf<{
        readonly key: string;
        readonly name: string;
        readonly owner: string | null;
      }>();
      // @ts-expect-error a source context has no vault file
      void host.file;
    },
  };
  expectTypeOf(extension.id).toBeString();
});
