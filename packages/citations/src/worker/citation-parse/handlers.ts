import { Effect } from "effect";

import { CitationParseRpc, ParseError } from "./rpc.ts";

import { scanNote } from "#worker/citation-index/scan-note.ts";

export const layerParseHandlers = CitationParseRpc.toLayer({
  Parse: ({ path, generation, text, indexOnly }) =>
    Effect.try({
      try: () =>
        JSON.stringify({
          path,
          generation,
          record: scanNote(text, { indexOnly: indexOnly === true }),
        }),
      catch: (error) => ParseError.make({ message: String(error) }),
    }),
});
