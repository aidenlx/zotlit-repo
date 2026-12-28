import type { RepositoryClient } from "#__fixtures__/annotation-repository.ts";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  annotationPage,
  rootOk,
  ROUGIER_ANNOTATIONS,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";

import {
  DESKTOPS,
  afterWrite,
  colorOf,
  DRAFT,
  nextChange,
  REMEMBERED_KEY,
  switchToLocalApi,
  batchReads,
  clearReads,
  useFakeTimers,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";

describe.each(DESKTOPS)("on the %s", (_name, { shared, setup }) => {
  it("reads the Annotations of several Attachments in one batch read", async () => {
    await using stack = new AsyncDisposableStack();
    const reads = await setup(stack);
    const { repository } = reads;
    clearReads(reads);

    const [pdf, epub] = await Promise.all([
      repository.read("RGRPDF24"),
      repository.read("EPUBBKS2"),
    ]);

    expect(batchReads(reads)).toBe(1);
    expect(pdf?.annotations).toHaveLength(7);
    expect(epub?.annotations.map(({ key }) => key)).toEqual(["EPUBMRK2"]);
  });

  it("drops a list no surface holds, and reads it fresh for the next surface that holds it", async () => {
    await using stack = new AsyncDisposableStack();
    const reads = await setup(stack);
    const { repository } = reads;

    const view = repository.hold(["RGRPDF24"]);
    await repository.read("RGRPDF24");
    view[Symbol.dispose]();
    expect(repository.peek("RGRPDF24")).toBeNull();

    clearReads(reads);
    using _again = repository.hold(["RGRPDF24"]);
    const list = await repository.read("RGRPDF24");
    expect(batchReads(reads)).toBe(1);
    expect(list?.annotations).toHaveLength(7);
  });

  it("tells a reader with no hold that the list it showed was let go, so it reads it again", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository } = await setup(stack);
    const reader = repository.hold(["RGRPDF24"]);
    await repository.read("RGRPDF24");

    const announced = nextChange(repository);
    reader[Symbol.dispose]();
    expect(await announced).toEqual(["RGRPDF24"]);
    const again = await repository.read("RGRPDF24");
    expect(again?.annotations).toHaveLength(7);
    expect(repository.peek("RGRPDF24")).toBeNull();
  });

  it("tells the readers of a first read still running when its last hold ends", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository } = await setup(stack);
    const reader = repository.hold(["RGRPDF24"]);
    const first = repository.read("RGRPDF24");

    const announced = nextChange(repository);
    reader[Symbol.dispose]();
    expect(await announced).toEqual(["RGRPDF24"]);
    await first;
    const again = await repository.read("RGRPDF24");
    expect(again?.annotations).toHaveLength(7);
  });

  const ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

  function seedAttachments(
    client: Awaited<ReturnType<typeof setup>>["client"],
    count: number,
  ): string[] {
    const keys: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const suffix = `${ALPHABET[Math.floor(i / ALPHABET.length)]}${ALPHABET[i % ALPHABET.length]}`;
      const attachment = { itemID: 1000 + i, key: `MANYAT${suffix}` };
      const annotation = { itemID: 2000 + i, key: `MANYAN${suffix}` };
      client.sqlite.exec(
        `insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
         values
           (${attachment.itemID}, 2, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 1, '${attachment.key}'),
           (${annotation.itemID}, 4, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 1, '${annotation.key}');
       insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
         values (${attachment.itemID}, 46, 2, 'application/pdf', 'attachments/many-${i}.pdf');
       insert into itemAnnotations
         (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
         values (${annotation.itemID}, ${attachment.itemID}, 1, 'Highlight ${i}', null, '#ffd400', '1',
           '00000|000001|00001', '{"pageIndex":0,"rects":[[1,1,2,2]]}', 0);`,
      );
      keys.push(attachment.key);
    }
    return keys;
  }

  function published(repository: RepositoryClient, keys: readonly string[]) {
    return keys.filter((key) => repository.peek(key) !== null);
  }

  it.skipIf(shared)(
    "reports a database change as handled after it announced the lists it dropped",
    async () => {
      await using stack = new AsyncDisposableStack();
      const { repository, dbEvents, databaseChangesHandled } =
        await setup(stack);
      using _view = repository.hold(["RGRPDF24"]);
      await repository.read("RGRPDF24");
      const announced: string[] = [];
      using _listening = {
        [Symbol.dispose]: repository.listen("annotations-changed", (key) =>
          announced.push(key),
        ),
      };

      dbEvents.emit("changed");
      await databaseChangesHandled(1);
      expect(announced).toEqual(["RGRPDF24"]);
    },
  );

  const PAST_CACHE_LIFE_MILLIS = 6 * 60 * 1_000;

  function fakeTimers(): void {
    useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
  }

  it("announces a database change for a list that a surface shows for a long time", async () => {
    fakeTimers();
    await using stack = new AsyncDisposableStack();
    const { repository, client, dbEvents } = await setup(stack);
    using _view = repository.hold(["RGRPDF24"]);
    await repository.read("RGRPDF24");
    const announced: string[] = [];
    using _listening = {
      [Symbol.dispose]: repository.listen("annotations-changed", (key) =>
        announced.push(key),
      ),
    };

    await vi.advanceTimersByTimeAsync(PAST_CACHE_LIFE_MILLIS);
    client.sqlite.exec(
      "update itemAnnotations set color = '#5fb236' where itemID = 48;",
    );
    const handled = nextChange(repository);
    dbEvents.emit("changed");
    await handled;

    expect(announced).toEqual(["RGRPDF24"]);
    await repository.read("RGRPDF24");
    const shown = repository.peek("RGRPDF24")?.value ?? null;
    expect(colorOf(shown, "PUPR5FG5")).toBe("#5fb236");
  });

  it("announces a moved Local API source for a list that a surface shows for a long time", async () => {
    fakeTimers();
    await using stack = new AsyncDisposableStack();
    let records = ROUGIER_ANNOTATIONS;
    const { repository, prefEvents } = await setup(stack, {
      children: () => annotationPage(records),
    });
    using _view = repository.hold(["RGRPDF24"]);
    await switchToLocalApi(repository);
    await repository.read("RGRPDF24");

    await vi.advanceTimersByTimeAsync(PAST_CACHE_LIFE_MILLIS);
    records = records.map((record) =>
      record.key === "PUPR5FG5"
        ? afterWrite("PUPR5FG5", { color: "#5fb236" })
        : record,
    );
    const announced = nextChange(repository);
    prefEvents.emit("resolved-changed");

    expect(await announced).toEqual(["RGRPDF24"]);
    await repository.read("RGRPDF24");
    const shown = repository.peek("RGRPDF24")?.value ?? null;
    expect(colorOf(shown, "PUPR5FG5")).toBe("#5fb236");
  });

  it("reads again on a database change only the lists that surfaces hold", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository, client, acquireRead, dbEvents } = await setup(stack);
    const [shown, closed] = seedAttachments(client, 2) as [string, string];
    using _view = repository.hold([shown]);
    const closing = repository.hold([closed]);
    await Promise.all([shown, closed].map((key) => repository.read(key)));
    closing[Symbol.dispose]();

    acquireRead.mockClear();
    const announced: string[] = [];
    using _listening = {
      [Symbol.dispose]: repository.listen("annotations-changed", (key) =>
        announced.push(key),
      ),
    };
    const first = nextChange(repository);
    dbEvents.emit("changed");
    await first;
    await repository.read(shown);
    expect(acquireRead).toHaveBeenCalledTimes(1);
    expect(announced).toEqual([shown]);
    expect(published(repository, [shown, closed])).toEqual([shown]);
  });

  it("keeps nothing of a list read with no hold once the read answers", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository, acquireRead, dbEvents } = await setup(stack);
    using _view = repository.hold(["EPUBBKS2"]);
    await repository.read("EPUBBKS2");

    const list = await repository.read("RGRPDF24");
    expect(list?.annotations).toHaveLength(7);
    expect(repository.peek("RGRPDF24")).toBeNull();

    acquireRead.mockClear();
    const announced = nextChange(repository);
    dbEvents.emit("changed");
    expect(await announced).toEqual(["EPUBBKS2"]);
    await repository.read("EPUBBKS2");
    expect(acquireRead).toHaveBeenCalledTimes(1);
  });

  it("answers each of two reads with no hold that run together", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository } = await setup(stack);

    const [first, second] = await Promise.all([
      repository.read("RGRPDF24"),
      repository.read("RGRPDF24"),
    ]);
    expect(first?.annotations).toHaveLength(7);
    expect(second?.annotations).toHaveLength(7);
    expect(repository.peek("RGRPDF24")).toBeNull();
  });

  describe.skipIf(shared)("while a write runs", () => {
    it.each([
      {
        write: "create",
        run: (repository: RepositoryClient) =>
          repository.createAnnotation("RGRPDF24", DRAFT),
        outcome: { kind: "created", annotationKey: "MADE2345" },
      },
      {
        write: "color",
        run: (repository: RepositoryClient) =>
          repository.patchColor("PUPR5FG5", "#5fb236"),
        outcome: { kind: "idle" },
      },
    ])(
      "keeps nothing of a list whose surface let it go while a $write write ran, once the write settles",
      async ({ run, outcome }) => {
        await using stack = new AsyncDisposableStack();
        const library = zoteroLibrary();
        const { repository } = await setup(stack, library.answers, {
          key: REMEMBERED_KEY,
        });
        const view = repository.hold(["RGRPDF24"]);
        await switchToLocalApi(repository);
        await repository.read("RGRPDF24");
        const sent = Promise.withResolvers<void>();
        const answered = Promise.withResolvers<void>();
        library.answerNextWrite(async (request) => {
          sent.resolve();
          await answered.promise;
          return await library.answers.write(request);
        });

        const writing = run(repository);
        await sent.promise;
        view[Symbol.dispose]();
        expect(repository.peek("RGRPDF24")).not.toBeNull();
        answered.resolve();

        expect(await writing).toEqual(outcome);
        expect(repository.peek("RGRPDF24")).toBeNull();
      },
    );
  });

  it.runIf(shared)(
    "keeps nothing of a list for its unsent Annotation, and shows it on the next read",
    async () => {
      await using stack = new AsyncDisposableStack();
      const { repository } = await setup(stack);
      const view = repository.hold(["RGRPDF24"]);
      await repository.read("RGRPDF24");
      const made = await repository.createAnnotation("RGRPDF24", DRAFT);
      assert(made.kind === "created", "No annotation was made");

      view[Symbol.dispose]();
      expect(repository.peek("RGRPDF24")).toBeNull();
      const again = await repository.read("RGRPDF24");
      expect(colorOf(again, made.annotationKey)).toBe("#ffd400");
    },
  );

  it("keeps the list an Annotation Draft stands on after its surface lets it go", async () => {
    await using stack = new AsyncDisposableStack();
    const { repository } = await setup(
      stack,
      {
        root: rootOk,
        children: () => annotationPage(ROUGIER_ANNOTATIONS),
      },
      { key: REMEMBERED_KEY },
    );
    await switchToLocalApi(repository);
    const view = repository.hold(["RGRPDF24"]);
    await repository.read("RGRPDF24");
    repository.editTextField("comment", "PUPR5FG5", "Typed before closing");
    view[Symbol.dispose]();

    expect(repository.peek("RGRPDF24")).not.toBeNull();
    expect(repository.textDraftFor("comment", "PUPR5FG5")?.text).toBe(
      "Typed before closing",
    );
  });
});
