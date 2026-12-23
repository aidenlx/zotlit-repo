export const supportedVersions = {
  webApi: {
    repo: "zotero-dataserver",
    minimum: "318c442",
    latest: "318c442",
    why: "one server, one version",
  },
  webWrite: {
    repo: "zotero-dataserver",
    minimum: "318c442",
    latest: "318c442",
    why: "one server, one version",
  },
  localRead: {
    repo: "zotero",
    minimum: "9.0.0",
    latest: "05bb142",
    why: "the Companion range 9.0 – 11.* (apps/zotero/package.json); 05bb142 is 11.0, which has no tag; server_localAPI.js has no commit in 9.0.0..9.0.6",
  },
  localWrite: {
    repo: "zotero",
    minimum: "10.0.0",
    latest: "05bb142",
    why: "writes and Zotero-Server-ID start at 10.0.0 (77f2432, a37a9e7); 05bb142 is 11.0, which has no tag",
  },
  stream: {
    repo: "zotero-stream-server",
    minimum: "fdf7e9f0",
    latest: "fdf7e9f0",
    why: "one server, one version",
  },
  betterBibtex: {
    repo: "zotero-better-bibtex",
    minimum: "v9.0.28",
    latest: "v9.0.77",
    why: "the first release that declares Zotero 8.0.1 – 10.*; v8.0.26 – v9.0.25 stop at 9.*, v9.0.26 – 27 declare 19.* by mistake (fixed in 7b7237e60)",
  },
} as const;
