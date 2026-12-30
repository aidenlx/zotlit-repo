import type { UpstreamPackage } from "#upstream-package";

export const UPSTREAM_PACKAGES: Readonly<Record<string, UpstreamPackage>> = {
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
