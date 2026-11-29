import type { RepositoryClient } from "#__fixtures__/annotation-repository.ts";
import { Duration } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";

import {
  annotationPage,
  rootOk,
  ROUGIER_ANNOTATIONS,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";

import { UNHELD_RETENTION } from "./service.ts";

import {
  nextChange,
  REMEMBERED_KEY,
  setup,
  switchToLocalApi,
  batchReads,
  clearReads,
} from "#__fixtures__/annotation-repository.ts";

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
  await repository.read("RGRPDF24");
  expect(repository.peek("RGRPDF24")?.value.annotations).toHaveLength(7);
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
    client.$client.exec(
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

it("lets the lists go as views over many Attachments close", async () => {
  await using stack = new AsyncDisposableStack();
  const reads = await setup(stack);
  const { repository, client, acquireRead, dbEvents } = reads;
  const keys = seedAttachments(client, 40);

  const first = repository.hold(keys.slice(0, 25));
  const second = repository.hold(keys.slice(15));
  clearReads(reads);
  const lists = await Promise.all(keys.map((key) => repository.read(key)));
  expect(batchReads(reads)).toBe(1);
  expect(lists[39]?.annotations).toHaveLength(1);
  expect(published(repository, keys)).toHaveLength(40);

  first[Symbol.dispose]();
  expect(published(repository, keys)).toEqual(keys.slice(15));
  second[Symbol.dispose]();
  expect(published(repository, keys)).toEqual([]);

  acquireRead.mockClear();
  dbEvents.emit("changed");
  await reads.databaseChangesHandled(1);
  expect(acquireRead).not.toHaveBeenCalled();
});

it("reports a database change as handled after it announced the lists it dropped", async () => {
  await using stack = new AsyncDisposableStack();
  const { repository, dbEvents, databaseChangesHandled } = await setup(stack);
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

it("lets go at a database change a list read with no hold and not asked for a while", async () => {
  await using stack = new AsyncDisposableStack();
  const { repository, acquireRead, dbEvents, runtime, databaseChangesHandled } =
    await setup(stack);
  const tick = Duration.millis(1);

  await repository.read("RGRPDF24");
  await runtime.runPromise(
    TestClock.adjust(Duration.sum(UNHELD_RETENTION, UNHELD_RETENTION)),
  );
  expect(repository.peek("RGRPDF24")).not.toBeNull();

  await repository.read("RGRPDF24");
  await runtime.runPromise(
    TestClock.adjust(Duration.subtract(UNHELD_RETENTION, tick)),
  );
  acquireRead.mockClear();
  const reread = Promise.withResolvers<void>();
  const acquire = acquireRead.getMockImplementation()!;
  acquireRead.mockImplementationOnce(() => {
    reread.resolve();
    return acquire();
  });
  dbEvents.emit("changed");
  await databaseChangesHandled(1);
  await reread.promise;
  expect(acquireRead).toHaveBeenCalledTimes(1);
  expect(repository.peek("RGRPDF24")).not.toBeNull();

  await runtime.runPromise(TestClock.adjust(tick));
  acquireRead.mockClear();
  dbEvents.emit("changed");
  await databaseChangesHandled(2);
  expect(acquireRead).not.toHaveBeenCalled();
  expect(repository.peek("RGRPDF24")).toBeNull();
});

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
