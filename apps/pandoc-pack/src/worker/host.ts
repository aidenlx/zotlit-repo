export type TextSlot = [address: number, length: number];

const options: Intl.CollatorOptions = {
  sensitivity: "base",
  ignorePunctuation: true,
  numeric: true,
};

function collatorFor(tag: string) {
  try {
    return new Intl.Collator(tag, options);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    const [language] = tag.split("-", 1);
    const locales =
      language?.length === 2 || language?.length === 3
        ? [language, "en-US"]
        : ["en-US"];
    return new Intl.Collator(locales, options);
  }
}

export function pandocHost(memory: () => WebAssembly.Memory) {
  const collators = new Map<string, Intl.Collator>();
  const decoder = new TextDecoder();
  const read = (address: number, length: number) =>
    decoder.decode(new Uint8Array(memory().buffer, address, length));

  return {
    collate(
      ...[a, aLength, b, bLength, lang, langLength]: [
        ...TextSlot,
        ...TextSlot,
        ...TextSlot,
      ]
    ): number {
      const tag = read(lang, langLength);
      let collator = collators.get(tag);
      if (!collator) {
        collator = collatorFor(tag);
        collators.set(tag, collator);
      }
      return collator.compare(read(a, aLength), read(b, bLength));
    },
  };
}
