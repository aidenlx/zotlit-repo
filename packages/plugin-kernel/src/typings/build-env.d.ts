declare global {
  let __ANNOTATION_SUGGESTER_ENABLED__: boolean;
  let __DOCS_SITE_URL__: string;
  let __ACCEPTED_BINARIES__: Readonly<
    Record<
      string,
      {
        readonly version: string;
        readonly sha256: string;
        readonly tokenizerVersion?: number;
      }
    >
  >;
  let __PACK_RELEASES__: Readonly<
    Record<
      "core" | "reader" | "pandoc",
      {
        readonly repo: string;
        readonly version: string;
        readonly bytes: number;
      }
    >
  >;
}

export {};
