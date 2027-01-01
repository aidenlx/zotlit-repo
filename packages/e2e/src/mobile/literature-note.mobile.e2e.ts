import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { excerptAssetIdentity } from "@zotlit/annotations/obsidian/excerpt-image/contract.ts";
import { excerptKey } from "@zotlit/annotations/obsidian/excerpt-image/key.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { FILE_SYNC_SOURCE_KEY } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import {
  startFakeFileHost,
  startFakeZoteroServer,
} from "@zotlit/web-library/fake-zotero-api/server";

import {
  activeFile,
  adb,
  closeNotices,
  inObsidian,
  nativeElement,
  putInDownloads,
  reverse,
  runCommand,
  savedLogcat,
  screenshot,
  tap,
  tapElement,
  waitForDevice,
} from "./android.ts";
import { PDF_PATH, replaceFileHost } from "./online-library.ts";
import { pageShown } from "./reader-tabs.ts";

import { e2eResultsDir } from "#results-dir.ts";

const ZOTERO = { userID: 7_700_105, username: "e2e-literature-note" } as const;
const ZOTERO_KEY = "e2e0000000000000000000n8";
const SETUP_MARKER = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";
const FIRST = {
  item: "LNFRST22",
  pdf: "LNFRPD22",
  name: "Tidal marsh 2021.pdf",
  title: "Tidal marsh survey",
};
const READING = { id: "rEadInGpRof1", name: "Reading log" };
const SEMINAR = { id: "sEmInArPrOf2", name: "Seminar prep" };
const PICKS = [
  { item: "LNARTA22", title: "Glacier retreat survey", profile: SEMINAR },
  { item: "LNARTB22", title: "Coastal erosion survey", profile: READING },
  { item: "LNARTC22", title: "Moraine plant survey", profile: SEMINAR },
];

const FIGURE = {
  item: "LNFGRE22",
  pdf: "LNFGPD22",
  annotation: "LNFGAN22",
  annotationNotSynced: "LNFGNS22",
  annotationNew: "LNFGNW22",
  title: "Dune vegetation survey",
  newTitle: "Dune vegetation survey, revised",
  titleWithNewFigure: "Dune vegetation survey, with a new figure",
};
const FIGURES = { id: "fIgUrEsPrOf3", name: "Figures" };
const FIGURE_RECT: [number, number, number, number] = [100, 200, 300, 400];
const FIGURE_POSITION = { pageIndex: 1, rects: [FIGURE_RECT] };
const desktopImageName = (annotation: string) =>
  `zotlit-excerpt-${excerptAssetIdentity(FIGURE.pdf, annotation)}-${excerptKey({
    attachmentKey: FIGURE.pdf,
    syncedPdfMd5: null,
    annotation: {
      key: annotation,
      parentKey: FIGURE.pdf,
      type: "image",
      color: "#ffd400",
      text: null,
      comment: null,
      pageLabel: "2",
      sortIndex: "",
      tags: [],
      version: 1,
      lock: null,
      position: { kind: "pdf-rects", ...FIGURE_POSITION },
    },
  })}.webp`;
const IMAGE_NOT_SYNCED = desktopImageName(FIGURE.annotationNotSynced);
const DESKTOP_IMAGE_NAME = desktopImageName(FIGURE.annotation);
const DESKTOP_IMAGE = {
  path: `assets/${DESKTOP_IMAGE_NAME}`,
  base64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
};
const OWN_WORDS = "My own words below the block.";

const ARCHIVE = {
  id: "aRcHiVePrOf4",
  name: "Archive",
  folder: "archive",
  file: "zotlit-e2e-archive.md",
};
const archiveDocument = `---
id: ${ARCHIVE.id}
name: ${ARCHIVE.name}
version: 1.0.0
contract: 2
filename: "{{ zt.title }}"
folder: ${ARCHIVE.folder}
---
{% managed %}Written with ${ARCHIVE.name}{% endmanaged %}
--- zotlit:annotation ---
{{ zt.text }}
`;

const figuresDocument = `---
id: ${FIGURES.id}
name: ${FIGURES.name}
version: 1.0.0
contract: 2
filename: "{{ zt.title }}"
---
{% managed %}Figures of {{ zt.title }}
{% for annot in zt.annotations %}{{ annot | img_link | embed }}
{% endfor %}{% endmanaged %}
--- zotlit:annotation ---
{{ zt.text }}
`;

const desktopNote = `---
title: ${FIGURE.title}
zotero-key: ${FIGURE.item}
zotlit-profile: ${FIGURES.name} (${FIGURES.id})
---
# My heading

%%zt-managed%%
Figures of ${FIGURE.title}
![[${DESKTOP_IMAGE_NAME}]]
![[${IMAGE_NOT_SYNCED}]]

%%/zt-managed%%

${OWN_WORDS}
`;

const profileDocument = ({ id, name }: { id: string; name: string }) => `---
id: ${id}
name: ${name}
version: 1.0.0
contract: 2
filename: "{{ zt.title }}"
match: itemType == "journalArticle"
---
# {{ zt.title }}
{% managed %}Written with ${name}{% endmanaged %}
--- zotlit:annotation ---
{{ zt.text }}
`;

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `literature-note-${name}.png`));

const ADDED = "2026-12-01T10:00:00Z";

const putFigure = (api: FakeZoteroApi, key: string, index: number) =>
  api.user.putItem({
    key,
    itemType: "annotation",
    parentItem: FIGURE.pdf,
    annotationType: "image",
    annotationComment: "",
    annotationColor: "#ffd400",
    annotationPageLabel: "2",
    annotationSortIndex: `00001|00012${index}|00200`,
    annotationPosition: JSON.stringify(FIGURE_POSITION),
    tags: [],
    relations: {},
    dateAdded: ADDED,
    dateModified: ADDED,
  });

function libraryOf(api: FakeZoteroApi) {
  for (const { item, title } of [FIRST, ...PICKS, FIGURE])
    api.user.putItem({
      key: item,
      itemType: "journalArticle",
      title,
      creators: [
        { creatorType: "author", firstName: "Ada", lastName: "Reader" },
      ],
      date: "2021",
      tags: [],
      collections: [],
      relations: {},
      dateAdded: ADDED,
      dateModified: ADDED,
    });
  for (const { item, pdf, name } of [
    FIRST,
    { ...FIGURE, name: "Dune 2021.pdf" },
  ])
    api.user.putItem({
      key: pdf,
      itemType: "attachment",
      parentItem: item,
      linkMode: "imported_file",
      title: "Full Text PDF",
      contentType: "application/pdf",
      charset: "",
      filename: name,
      md5: null,
      mtime: null,
      tags: [],
      relations: {},
      dateAdded: ADDED,
      dateModified: ADDED,
    });
  putFigure(api, FIGURE.annotation, 0);
  putFigure(api, FIGURE.annotationNotSynced, 1);
}

const noteOf = (title: string) => `literatures/${title}.md`;

const noteFiles = () =>
  inObsidian(
    async ({ app }) =>
      Promise.all(
        app.vault
          .getMarkdownFiles()
          .filter(({ path }) => path.startsWith("literatures/"))
          .map(async (file) => {
            const text = await app.vault.read(file);
            const field = (name: string) =>
              text
                .split("\n")
                .find((line) => line.startsWith(`${name}: `))
                ?.slice(name.length + 2) ?? null;
            return {
              path: file.path,
              title: field("title"),
              item: field("zotero-key"),
              profile: field("zotlit-profile"),
            };
          }),
      ),
    undefined,
  );

async function pressNoteButton({
  item,
  title,
}: {
  item: string;
  title: string;
}) {
  await waitForDevice(
    async () => {
      await runCommand("zotlit:open-library-view");
      return inObsidian(
        ({ all }, { item }) =>
          all(`[data-query-papers-row="${item}"]`).some(
            (row) => row.offsetParent !== null,
          ),
        { item },
      );
    },
    { ready: (shown) => shown, what: `the Library View to list ${title}` },
  );
  if (
    await inObsidian(
      ({ all }) =>
        all("[data-library-card-close]").some(
          (close) => close.offsetParent !== null,
        ),
      undefined,
    )
  )
    await tap("[data-library-card-close]", "");
  await tap(`[data-query-papers-row="${item}"]`, title);
  await waitForDevice(
    () =>
      inObsidian(
        ({ all }) =>
          all("[data-library-card-title]").find(
            (shown) => shown.offsetParent !== null,
          )?.textContent ?? null,
        undefined,
      ),
    {
      ready: (shown) => shown?.trim() === title,
      what: `the Reading Card to show ${title}`,
    },
  );
  await closeNotices();
  await tap('[data-library-card-action="note"]', "");
}

async function restartZotLit() {
  await inObsidian(async ({ app }) => {
    await app.plugins.disablePlugin("zotlit");
    await app.plugins.enablePlugin("zotlit");
  }, undefined);
  await runCommand("zotlit:open-library-view");
  await waitForDevice(
    () =>
      inObsidian(({ all }) => all("[data-query-papers-row]").length, undefined),
    {
      ready: (rows) => rows === PICKS.length + 2,
      what: "the Library View to list the papers of the online library",
      timeoutMs: 180_000,
    },
  );
}

async function syncTitle(api: FakeZoteroApi, title: string) {
  api.user.updateItem(FIGURE.item, { title });
  await runCommand("zotlit:sync-online-library");
  await waitForDevice(
    () =>
      inObsidian(
        ({ all }, { item }) =>
          all(`[data-query-papers-row="${item}"]`).map(
            (row) => row.textContent,
          ),
        { item: FIGURE.item },
      ),
    {
      ready: (rows) => rows.some((row) => row.includes(title)),
      what: "the Library View to show the new title",
      timeoutMs: 60_000,
    },
  );
}

/** The leaf has the path of the note before its text, and Obsidian brings the leaf to the front again when the text is there. */
const opened = (title: string) =>
  waitForDevice(
    async () => ({
      path: await activeFile(),
      shown: await inObsidian(
        ({ app }) =>
          app.workspace
            .getMostRecentLeaf()
            ?.view.containerEl.querySelector(".metadata-container") !== null,
        undefined,
      ),
    }),
    {
      ready: ({ path, shown }) => path === noteOf(title) && shown,
      what: `the literature note of ${title} to open`,
    },
  );

const readNote = (path: string) =>
  inObsidian(({ app }, { path }) => app.vault.adapter.read(path), { path });

const noteWithNotices = (path: string) => {
  const notices = new Set<string>();
  return async () => {
    const { text, shown } = await inObsidian(
      async ({ app, all }, { path }) => ({
        text: await app.vault.adapter.read(path),
        shown: all(".notice").map(({ textContent }) => textContent),
      }),
      { path },
    );
    for (const notice of shown) notices.add(notice);
    return { text, notices: [...notices] };
  };
};

describe("Literature notes on Android", () => {
  let zotero: FakeZoteroServer;
  let api: FakeZoteroApi;
  let fileHost: Awaited<ReturnType<typeof startFakeFileHost>>;

  beforeAll(async () => {
    api = new FakeZoteroApi(ZOTERO);
    api.addKey(ZOTERO_KEY, READ_ALL_ACCESS);
    libraryOf(api);
    const stored = await readFile(PDF_PATH);
    api.user.updateItem(
      FIRST.pdf,
      { md5: createHash("md5").update(stored).digest("hex"), mtime: 1 },
      { file: { size: stored.byteLength, bytes: new Uint8Array(stored) } },
    );
    zotero = await startFakeZoteroServer(api);
    fileHost = await startFakeFileHost(api);
    await reverse(zotero.port);
    await reverse(new URL(fileHost.url).port);
  });

  afterAll(async () => {
    await fileHost?.close();
    await zotero?.close();
  });

  it("creates the literature note of a paper from the Reading Card with the built-in template, downloads and opens its PDF from the attachment link of the note, opens that note from the same button afterwards, and creates the notes of three papers that match two profiles under the profile tapped in the picker", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("failure");
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });

    await inObsidian(
      ({ app }, { path, marker, sourceKey }) => {
        app.saveLocalStorage(sourceKey, "zotero-storage");
        return app.vault.adapter.write(path, JSON.stringify(marker));
      },
      {
        path: SETUP_MARKER,
        sourceKey: FILE_SYNC_SOURCE_KEY,
        marker: { address: zotero.url, key: ZOTERO_KEY, reset: true },
      },
    );
    await restartZotLit();
    await pressNoteButton(FIRST);
    await opened(FIRST.title);
    await capture("created");
    const created = {
      path: noteOf(FIRST.title),
      title: FIRST.title,
      item: FIRST.item,
      profile: null,
    };
    expect(await noteFiles()).toEqual([created]);
    expect(await readNote(created.path)).toContain(
      `[${FIRST.name}](obsidian://zotlit/open-in-reader?attachment-key=${FIRST.pdf})`,
    );
    await replaceFileHost(fileHost.url);
    await closeNotices();
    await tap(".cm-link .cm-underline", FIRST.name);
    await pageShown(
      FIRST.name,
      "ZotLit Reader to show page 1 of the PDF that the link names",
    );
    await capture("link-opened");

    await pressNoteButton(FIRST);
    await opened(FIRST.title);
    expect(await noteFiles(), "the button made no second note").toEqual([
      created,
    ]);

    await inObsidian(
      async ({ app }, { profiles }) => {
        await app.vault.createFolder("templates");
        for (const [name, text] of Object.entries(profiles))
          await app.vault.create(`templates/zotlit-profile.${name}.md`, text);
      },
      {
        profiles: {
          reading: profileDocument(READING),
          seminar: profileDocument(SEMINAR),
        },
      },
    );
    await restartZotLit();
    for (const { profile, ...paper } of PICKS) {
      await pressNoteButton(paper);
      await tap(`[data-profile-selector="${profile.id}"]`, profile.name);
      await opened(paper.title);
    }
    await capture("picked");
    const notes = await noteFiles();
    expect(
      Object.fromEntries(notes.map(({ item, ...note }) => [item, note])),
    ).toEqual({
      [FIRST.item]: { path: created.path, title: created.title, profile: null },
      ...Object.fromEntries(
        PICKS.map(({ item, title, profile }) => [
          item,
          {
            path: noteOf(title),
            title,
            profile: `${profile.name} (${profile.id})`,
          },
        ]),
      ),
    });
  }, 600_000);

  it("updates a note that desktop wrote after its title changes in Zotero, and keeps the excerpt images of desktop, one without its file on the phone, and the words of the user", async ({
    onTestFailed,
  }) => {
    onTestFailed(() => capture("update-failure"));
    const path = noteOf(FIGURE.title);
    await inObsidian(
      async ({ app }, { path, note, profile, image }) => {
        await app.vault.create("templates/zotlit-profile.figures.md", profile);
        await app.vault.createFolder("assets");
        await app.vault.createBinary(
          image.path,
          Uint8Array.from(atob(image.base64), (byte) => byte.charCodeAt(0))
            .buffer,
        );
        await app.vault.create(path, note);
      },
      {
        path,
        note: desktopNote,
        profile: figuresDocument,
        image: DESKTOP_IMAGE,
      },
    );
    await restartZotLit();
    await syncTitle(api, FIGURE.newTitle);

    await inObsidian(
      ({ app }, { path }) => app.workspace.openLinkText(path, ""),
      { path },
    );
    await opened(FIGURE.title);
    await closeNotices();
    await runCommand("zotlit:update-note");

    const { text: updated } = await waitForDevice(noteWithNotices(path), {
      ready: ({ text }) => text.includes(`Figures of ${FIGURE.newTitle}`),
      what: "the update to write the new title in the managed block",
    });
    await capture("updated");
    expect(updated).toContain(`title: ${FIGURE.newTitle}\n`);
    expect(updated).toContain(
      `![[${DESKTOP_IMAGE_NAME}]]\n![[${IMAGE_NOT_SYNCED}]]\n`,
    );
    expect(updated).toContain("# My heading\n");
    expect(updated).toContain(OWN_WORDS);
    expect(
      await inObsidian(({ app }, { path }) => app.vault.adapter.exists(path), {
        path: DESKTOP_IMAGE.path,
      }),
    ).toBe(true);

    putFigure(api, FIGURE.annotationNew, 2);
    await syncTitle(api, FIGURE.titleWithNewFigure);
    await closeNotices();
    await runCommand("zotlit:update-note");

    await waitForDevice(noteWithNotices(path), {
      ready: ({ notices }) =>
        notices.some((notice) =>
          notice.includes(m.zotero_file_refused_no_local_files()),
        ),
      what: "the notice that the note needs the computer",
    });
    await capture("refused");
    expect(await readNote(path)).toBe(updated);
  }, 300_000);

  it("imports a profile from a file, switches a note to it, moves the note to its folder, and keeps the words of the user", async ({
    onTestFailed,
  }) => {
    onTestFailed(() => capture("switch-failure"));
    const path = noteOf(FIGURE.title);
    await putInDownloads(ARCHIVE.file, archiveDocument);
    await closeNotices();
    await runCommand("zotlit:import-profile");
    await tap(".prompt .suggestion-item", m.profile_import_file());
    await tapElement(
      await waitForDevice(() => nativeElement(ARCHIVE.file), {
        ready: (file) => file !== undefined,
        what: `the file picker of Android to list ${ARCHIVE.file}`,
      }).then((file) => file!),
    );
    await tap(".modal .mod-cta", m.profile_import_confirm());
    await capture("imported");
    await waitForDevice(
      () =>
        inObsidian(
          ({ all }) => all(".notice").map(({ textContent }) => textContent),
          undefined,
        ),
      {
        ready: (notices) =>
          notices.some((notice) =>
            notice.includes(m.notice_profile_imported({ label: ARCHIVE.name })),
          ),
        what: "the notice of the imported profile",
      },
    );
    expect(
      await inObsidian(({ app }, { path }) => app.vault.adapter.exists(path), {
        path: "templates/zotlit-profile.archive.md",
      }),
    ).toBe(true);

    await inObsidian(
      ({ app }, { path }) => app.workspace.openLinkText(path, ""),
      { path },
    );
    await opened(FIGURE.title);
    await closeNotices();
    await runCommand("zotlit:switch-literature-note-profile");
    await waitForDevice(
      () =>
        inObsidian(
          () => activeDocument.activeElement?.matches(".prompt-input") ?? false,
          undefined,
        ),
      { ready: (focused) => focused, what: "the profile picker" },
    );
    await adb(["shell", "input", "text", ARCHIVE.name]);
    await tap(`[data-profile-selector="${ARCHIVE.id}"]`, ARCHIVE.name);
    await tap(".mod-confirmation .mod-checkbox", `${ARCHIVE.folder}/`);
    await tap(".mod-confirmation .mod-cta", ARCHIVE.name);

    const moved = `${ARCHIVE.folder}/${FIGURE.title}.md`;
    const switched = await waitForDevice(() => readNote(moved), {
      ready: (text) => text.includes(ARCHIVE.id),
      what: `the note to move to ${moved} with the new profile`,
    });
    await capture("switched");
    expect(switched).toContain(
      `zotlit-profile: ${ARCHIVE.name} (${ARCHIVE.id})\n`,
    );
    expect(switched).toContain("# My heading\n");
    expect(switched).toContain(OWN_WORDS);
    expect(
      await inObsidian(({ app }, { path }) => app.vault.adapter.exists(path), {
        path,
      }),
      "the note left its old folder",
    ).toBe(false);
  }, 120_000);
});
