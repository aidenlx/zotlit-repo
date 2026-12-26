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
  /** A build of ZotLit Reader holds only `core`. */
  let __PACK_RELEASES__: Readonly<
    Record<
      "core" | "pandoc",
      {
        readonly repo: string;
        readonly version: string;
        readonly bytes: number;
      }
    >
  >;
}

export {};
