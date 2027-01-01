export type TextSlot = [address: number, length: number];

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
        collator = new Intl.Collator(tag, {
          sensitivity: "base",
          ignorePunctuation: true,
          numeric: true,
        });
        collators.set(tag, collator);
      }
      return collator.compare(read(a, aLength), read(b, bLength));
    },
  };
}
