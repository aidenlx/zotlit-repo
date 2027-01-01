import type { UpstreamPackage } from "#upstream-package";

export const UPSTREAM_PACKAGES: Readonly<Record<string, UpstreamPackage>> = {
  "citation-reader-data": {
    description: "Pandoc and citeproc data for the citation reader",
    upstreamByFolder: {
      pandoc: {
        repository: "jgm/pandoc",
        commit: "b9c90f7a582ebfc4ae4b5b8a9bd10c6e1ed92ab9",
        paths: [
          "COPYING.md",
          "COPYRIGHT",
          "data/abbreviations",
          "src/Text/Pandoc/URI.hs",
          "src/Text/Pandoc/Citeproc/Locator.hs",
          "src/Text/Pandoc/Readers/HTML/TagCategories.hs",
          "src/Text/Pandoc/Readers/LaTeX.hs",
        ],
      },
      citeproc: {
        repository: "jgm/citeproc",
        commit: "51d3b81728b1c8909afac2c45b768c11415098a5",
        paths: ["LICENSE", "locales/en-US.xml"],
      },
    },
    dataFolders: ["pandoc", "citeproc"],
    pathByImportPrefix: {},
    entries: [],
    upstreamPathByPackedFile: {},
  },
  "jsquash-webp": {
    description: "The lossless WebP encoder for excerpt images on iOS",
    upstreamByFolder: {
      jsquash: {
        repository: "jamsinclair/jSquash",
        commit: "733991edf75b54f0796f5d0d0f621fe66b8f903f",
        paths: [
          "LICENSE",
          "packages/webp/codec/LICENSE.codec.md",
          "packages/webp/codec/enc/webp_enc_simd.js",
          "packages/webp/codec/enc/webp_enc_simd.wasm",
          "packages/webp/meta.ts",
        ],
      },
    },
    dataFolders: [],
    pathByImportPrefix: {},
    entries: ["encoder"],
    upstreamPathByPackedFile: {
      LICENSE: "jsquash/LICENSE",
      "LICENSE.codec.md": "jsquash/packages/webp/codec/LICENSE.codec.md",
      "webp_enc_simd.wasm":
        "jsquash/packages/webp/codec/enc/webp_enc_simd.wasm",
    },
  },
  "opencc-data": {
    description:
      "The dictionaries of OpenCC that ZotLit makes its table of Chinese variants from",
    upstreamByFolder: {
      opencc: {
        repository: "BYVoid/OpenCC",
        commit: "553a89715de7a5dabcd5706b8987179e7fe82eec",
        paths: [
          "LICENSE",
          "data/dictionary/HKVariants.txt",
          "data/dictionary/STCharacters.txt",
          "data/dictionary/STPhrases.txt",
          "data/dictionary/TSCharacters.txt",
          "data/dictionary/TWVariants.txt",
        ],
      },
    },
    dataFolders: ["opencc"],
    pathByImportPrefix: {},
    entries: [],
    upstreamPathByPackedFile: {},
  },
  "remark-obsidian-parity": {
    description:
      "The Markdown cases of remark-obsidian with what Obsidian reads in each, to test the note scanner of ZotLit with",
    upstreamByFolder: {
      "remark-obsidian": {
        repository: "quartz-community/remark-obsidian",
        commit: "a80395a3d80f351e67a0afdb63b51a604e010c8e",
        paths: [
          "LICENSE",
          "LICENSE-THIRD-PARTY.md",
          "test/parity/goldens/obsidian.json",
        ],
      },
    },
    dataFolders: ["remark-obsidian"],
    pathByImportPrefix: {},
    entries: [],
    upstreamPathByPackedFile: {},
  },
  "zotero-data": {
    description:
      "The schema, client data and test data of Zotero that ZotLit generates code from and tests with",
    upstreamByFolder: {
      "zotero-schema": {
        repository: "zotero/zotero-schema",
        commit: "d090a8bb9967e135e8c2951002abd13a14275ca8",
        paths: ["schema.json"],
      },
      zotero: {
        repository: "zotero/zotero",
        commit: "213b0d7d76bbda3881337b868c05dc114365d8c9",
        paths: [
          "COPYING",
          "app/assets/multilocale.txt",
          "chrome/content/zotero/xpcom/isbn.js",
          "chrome/locale/*/zotero/zotero.properties",
          "resource/schema/dateFormats.json",
          "test/tests/data/allTypesAndFields.js",
        ],
      },
      utilities: {
        repository: "zotero/utilities",
        commit: "4051881d59c6c12d34417d4c226f37218051be90",
        paths: ["COPYING", "test/data/citeProcJSExport.json"],
      },
    },
    dataFolders: ["zotero-schema", "zotero", "utilities"],
    pathByImportPrefix: {},
    entries: [],
    upstreamPathByPackedFile: {},
  },
  "zotero-pdf-structure": {
    description:
      "The PDF text structure of Zotero Reader, and Zotero's own reading of a PDF to test it with",
    upstreamByFolder: {
      reader: {
        repository: "zotero/reader",
        commit: "132bb787937a540a09513415fd507654eb0e88f9",
        paths: ["COPYING", "src/pdf"],
      },
      "pdf.js": {
        repository: "zotero/pdf.js",
        commit: "f57fc80d1c07e4cdc50a767ae0b500b5272123b4",
        paths: [
          "LICENSE",
          "external/brotli",
          "external/jbig2",
          "external/openjpeg",
          "external/qcms",
          "src",
        ],
      },
    },
    dataFolders: [],
    pathByImportPrefix: {
      pdfjs: "pdf.js/src",
      "display-binary_data_factory":
        "pdf.js/src/display/binary_data_factory.js",
      "display-network_stream": "pdf.js/src/display/stubs.js",
      "display-node_utils": "pdf.js/src/display/node_utils.js",
    },
    entries: ["port", "oracle"],
    upstreamPathByPackedFile: {
      LICENSE: "reader/COPYING",
      "LICENSE-APACHE": "pdf.js/LICENSE",
      "licences/brotli.txt": "pdf.js/external/brotli/LICENSE_BROTLI",
      "licences/jbig2.txt": "pdf.js/external/jbig2/LICENSE_JBIG2",
      "licences/openjpeg.txt": "pdf.js/external/openjpeg/LICENSE_OPENJPEG",
      "licences/pdfjs-openjpeg.txt":
        "pdf.js/external/openjpeg/LICENSE_PDFJS_OPENJPEG",
      "licences/pdfjs-qcms.txt": "pdf.js/external/qcms/LICENSE_PDFJS_QCMS",
      "licences/qcms.txt": "pdf.js/external/qcms/LICENSE_QCMS",
    },
  },
};
