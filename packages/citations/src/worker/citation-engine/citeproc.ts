type RenderExport = (...slots: number[]) => number;

interface CiteprocExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  readonly malloc: (bytes: number) => number;
  readonly free: (address: number) => void;
  readonly renderBibliography: RenderExport;
  readonly renderCitations: RenderExport;
  readonly openSession: RenderExport;
  readonly editSession: RenderExport;
}

type Text = string | undefined;
type TextSlot = [address: number, length: number];

interface CitationInput {
  blocksJson: string;
  items: string;
  style?: Text;
  locale?: Text;
}

export type CiteprocAnswer =
  | { readonly kind: "answer"; readonly json: string }
  | { readonly kind: "refused"; readonly message: string };

export interface Citeproc {
  bibliography(items: string, style: Text, locale: Text): CiteprocAnswer;
  citations(
    request: CitationInput & { bibliography?: "entries" | "order" },
  ): CiteprocAnswer;
  openSession(request: CitationInput): CiteprocAnswer;
  editSession(request: {
    at: number;
    remove: number;
    blocksJson?: Text;
  }): CiteprocAnswer;
}

const NO_TEXT = -1;
const ANSWER_HEADER_BYTES = 8;
const REPLAY_LOCATORS = 2;

export async function loadCiteproc(
  content: ReadableStream<Uint8Array<ArrayBuffer>>,
): Promise<Citeproc> {
  const module = await WebAssembly.compileStreaming(
    new Response(content, { headers: { "Content-Type": "application/wasm" } }),
  );
  const instance = await WebAssembly.instantiate(module, { host: { collate } });
  const {
    memory,
    malloc,
    free,
    renderBibliography,
    renderCitations,
    openSession,
    editSession,
  } = instance.exports as CiteprocExports;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const read = (address: number, length: number) =>
    decoder.decode(new Uint8Array(memory.buffer, address, length));
  const collators = new Map<string, Intl.Collator>();

  function collate(
    ...[a, aLength, b, bLength, lang, langLength]: [
      ...TextSlot,
      ...TextSlot,
      ...TextSlot,
    ]
  ): number {
    const tag = read(lang, langLength) || "en-US";
    let collator = collators.get(tag);
    if (!collator) {
      collator = new Intl.Collator(tag, {
        sensitivity: "base",
        ignorePunctuation: true,
        numeric: true,
      });
      collators.set(tag, collator);
    }
    return collator.compare(read(a, aLength), read(b, bLength));
  }

  const put = (text: Text): TextSlot => {
    if (text === undefined) return [0, NO_TEXT];
    const bytes = encoder.encode(text);
    const address = malloc(Math.max(bytes.length, 1));
    new Uint8Array(memory.buffer).set(bytes, address);
    return [address, bytes.length];
  };

  const call = (
    render: RenderExport,
    texts: readonly Text[],
    ...flags: number[]
  ) => {
    const slots = texts.map(put);
    const answer = render(...slots.flat(), ...flags);
    for (const [address, length] of slots)
      if (length !== NO_TEXT) free(address);
    const header = new DataView(memory.buffer, answer, ANSWER_HEADER_BYTES);
    const refused = header.getUint32(0, true) !== 0;
    const text = read(answer + ANSWER_HEADER_BYTES, header.getUint32(4, true));
    free(answer);
    return refused
      ? ({ kind: "refused", message: text.trim() } as const)
      : ({ kind: "answer", json: text } as const);
  };

  return {
    bibliography: (...texts) => call(renderBibliography, texts),
    citations: ({ blocksJson, items, style, locale, bibliography }) =>
      call(
        renderCitations,
        [blocksJson, items, style, locale],
        bibliography === "entries" ? 1 : bibliography === "order" ? 2 : 0,
      ),
    openSession: ({ blocksJson, items, style, locale }) =>
      call(openSession, [blocksJson, items, style, locale]),
    editSession: ({ at, remove, blocksJson }) =>
      call(
        (...slots) => editSession(REPLAY_LOCATORS, at, remove, ...slots, 0),
        [blocksJson, undefined],
      ),
  };
}
