import { Context, Effect, Layer, Schema, Semaphore } from "effect";

import type {
  CompletePaperDetailsRequest,
  CompletePaperDetailsResponse,
  PaperDetailsSource,
  UndoPaperDetailsRequest,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";
import { failureFacts } from "@zotlit/shared/log-text";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { findItem } from "./library.ts";
import { getLogger } from "./log.ts";

const logger = getLogger(["zotlit", "zotero", "paper-details"]);

type Failure = Extract<
  CompletePaperDetailsResponse,
  { status: "failed" }
>["reason"];

export class PaperDetailsFailed extends Schema.TaggedError<
  PaperDetailsFailed,
  { readonly brand: unique symbol }
>()("PaperDetailsFailed", { cause: Schema.Defect() }) {}

export class PaperDetails extends Context.Service<
  PaperDetails,
  {
    readonly complete: (
      request: CompletePaperDetailsRequest,
    ) => Effect.Effect<CompletePaperDetailsResponse, PaperDetailsFailed>;
    readonly undo: (
      request: UndoPaperDetailsRequest,
    ) => Effect.Effect<UndoPaperDetailsResponse, PaperDetailsFailed>;
  }
>()("zotlit/zotero/PaperDetails") {}

const FAILURE_OF_MESSAGE = {
  "recognizePDF.noMatches": "no-match",
  "recognizePDF.noOCR": "no-text",
  "recognizePDF.couldNotRead": "unreadable",
  "recognizePDF.fileNotFound": "file-missing",
} as const satisfies Record<string, Failure>;

const failureOf = (message: string): Failure =>
  Object.entries(FAILURE_OF_MESSAGE).find(
    ([name]) => Zotero.getString(name) === message,
  )?.[1] ?? "error";

async function retrieve(file: Zotero.Item): Promise<Failure | undefined> {
  if (Services.io.offline) return "offline";
  const queue = Zotero.ProgressQueues.get("recognize");
  const { ROW_FAILED, ROW_SUCCEEDED } = Zotero.ProgressQueue;
  const ended = Promise.withResolvers<Failure | undefined>();
  const onRow = ({ id, status, message }: _ZoteroTypes.ProgressRow) => {
    if (id !== file.id) return;
    if (status === ROW_SUCCEEDED) ended.resolve(undefined);
    if (status === ROW_FAILED) ended.resolve(failureOf(message));
  };
  queue.addListener("rowupdated", onRow);
  try {
    return await Promise.race([
      ended.promise,
      // Zotero gives no row for a file whose queue the user cancelled.
      Zotero.RecognizeDocument.recognizeItems([file]).then(
        (): Failure => "error",
      ),
    ]);
  } finally {
    queue.removeListener("rowupdated", onRow);
    // A row that stays makes Zotero open its window for the next file that it
    // recognizes itself.
    queue.deleteRow(file.id);
    if (queue.getTotal() === 0) queue.cancel();
  }
}

async function paperOfIdentifier(
  file: Zotero.Item,
  text: string,
): Promise<Zotero.Item | Failure> {
  const [identifier] = Zotero.Utilities.extractIdentifiers(text);
  if (!identifier) return "no-identifier";
  if (Services.io.offline) return "offline";
  const search = new Zotero.Translate.Search();
  search.setIdentifier(identifier);
  search.setTranslator(await search.getTranslators());
  search.setHandler("select", (_search, found, choose) => {
    choose(Object.fromEntries(Object.entries(found).slice(0, 1)));
  });
  try {
    const [paper] = await search.translate({
      libraryID: file.libraryID,
      collections: file.getCollections(),
      saveAttachments: false,
    });
    return paper ?? "no-match";
  } catch (error) {
    logger.info("Zotero found no paper for an identifier", {
      ...failureFacts(error),
    });
    return "no-match";
  }
}

async function paperOfTitle(
  file: Zotero.Item,
  title: string,
): Promise<Zotero.Item> {
  const paper = new Zotero.Item("document");
  paper.libraryID = file.libraryID;
  paper.setField(
    "title",
    title === file.attachmentFilename ? title.replace(/\.[^.]+$/, "") : title,
  );
  paper.setCollections(file.getCollections());
  await paper.saveTx();
  return paper;
}

interface UndoRecord {
  readonly title: string;
  readonly filename: string;
  readonly dateModified: string;
  readonly completedAt: string;
}

async function putFileUnder(
  paper: Zotero.Item,
  file: Zotero.Item,
): Promise<UndoRecord> {
  const title = file.getField("title");
  const filename = file.attachmentFilename;
  await Zotero.DB.executeTransaction(async () => {
    file.parentItemID = paper.id;
    await file.save();
  });
  if (Zotero.Attachments.shouldAutoRenameAttachment(file)) {
    const name = Zotero.Attachments.getFileBaseNameFromItem(paper, {
      attachmentTitle: title,
    });
    const extension = Zotero.Attachments.getCorrectFileExtension(file);
    const renamed = await file.renameAttachmentFile(
      extension ? `${name}.${extension}` : name,
      { overwrite: false, unique: true },
    );
    if (renamed === true) {
      file.setAutoAttachmentTitle();
      await file.saveTx();
    } else {
      logger.warn("Zotero did not rename a file after its paper", { renamed });
    }
  }
  return {
    title,
    filename,
    dateModified: paper.dateModified,
    completedAt: file.dateModified,
  };
}

const unchangedSince = (
  paper: Zotero.Item,
  { dateModified, completedAt }: UndoRecord,
): boolean =>
  paper.dateModified === dateModified &&
  paper.numAttachments(true) === 1 &&
  Zotero.Items.get(paper.getNotes()).every(
    (note) => note.dateModified <= completedAt,
  );

async function takeBack(
  paper: Zotero.Item,
  file: Zotero.Item,
  { title, filename }: UndoRecord,
): Promise<void> {
  if (file.attachmentFilename !== filename) {
    const renamed = await file.renameAttachmentFile(filename, {
      overwrite: false,
      unique: false,
    });
    if (renamed !== true)
      logger.warn("Zotero did not give a file its old name", { renamed });
  }
  file.setField("title", title);
  await Zotero.DB.executeTransaction(async () => {
    file.parentItemID = false;
    file.setCollections(paper.getCollections());
    await file.save();
    await paper.erase();
  });
}

function parentOf(attachmentKey: string, paper: Zotero.Item) {
  const field = (name: string) => paper.getField(name, false, true);
  return {
    key: formatIndexedKey(paper.key, parseIndexedKey(attachmentKey)?.groupID),
    itemType: paper.itemType,
    title: field("title"),
    creators: paper.getCreatorsJSON().map((creator) => ({
      creatorType: creator.creatorType,
      firstName: "name" in creator ? "" : creator.firstName,
      lastName: "name" in creator ? creator.name : creator.lastName,
    })),
    date: field("date"),
    publicationTitle: field("publicationTitle"),
  };
}

function refusalOf(file: Zotero.Item): Failure | undefined {
  if (!file.isPDFAttachment() && !file.isEPUBAttachment())
    return "not-pdf-or-epub";
  if (!file.isTopLevelItem()) return "has-parent";
  return file.isEditable() ? undefined : "read-only";
}

const failed = (reason: Failure) => ({ status: "failed", reason }) as const;

const fromZotero = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => PaperDetailsFailed.make({ cause }),
  });

export const layerPaperDetails = Layer.effect(
  PaperDetails,
  Effect.gen(function* () {
    const undoRecords = new WeakMap<Zotero.Item, UndoRecord>();
    const oneNewPaperAtATime = yield* Semaphore.make(1);

    const undoRecordOf = (paper: Zotero.Item): UndoRecord | undefined => {
      const undoRecord = undoRecords.get(paper);
      return undoRecord && unchangedSince(paper, undoRecord)
        ? undoRecord
        : undefined;
    };

    const completeFrom = async (
      file: Zotero.Item,
      from: PaperDetailsSource,
    ): Promise<Failure | undefined> => {
      if (from.source === "file") return retrieve(file);
      const paper =
        from.source === "title"
          ? await paperOfTitle(file, from.title)
          : await paperOfIdentifier(file, from.text);
      if (typeof paper === "string") return paper;
      undoRecords.set(paper, await putFileUnder(paper, file));
      return undefined;
    };

    const complete = async ({
      attachmentKey,
      from,
    }: CompletePaperDetailsRequest): Promise<CompletePaperDetailsResponse> => {
      const file = await findItem(attachmentKey);
      if (!file) return failed("not-in-library");
      const refusal = refusalOf(file);
      if (refusal) return failed(refusal);
      const filename = file.attachmentFilename;
      const failure = await completeFrom(file, from);
      const { parentItem } = file;
      // Zotero also fails a file that has its paper but not its new name.
      if (!parentItem) return failed(failure ?? "error");
      return {
        status: "done",
        attachmentKey,
        filename: file.attachmentFilename,
        renamed: file.attachmentFilename !== filename,
        canUndo:
          Zotero.RecognizeDocument.canUnrecognize(parentItem) ||
          undoRecordOf(parentItem) !== undefined,
        parent: parentOf(attachmentKey, parentItem),
      };
    };

    const undo = async ({
      attachmentKey,
    }: UndoPaperDetailsRequest): Promise<UndoPaperDetailsResponse> => {
      const file = await findItem(attachmentKey);
      const paper = file?.parentItem;
      const undoRecord = paper && undoRecordOf(paper);
      if (paper && Zotero.RecognizeDocument.canUnrecognize(paper))
        await Zotero.RecognizeDocument.unrecognize(paper);
      else if (undoRecord) await takeBack(paper, file, undoRecord);
      else return { status: "refused", reason: "changed-or-expired" };
      return {
        status: "undone",
        attachmentKey,
        filename: file.attachmentFilename,
      };
    };

    return PaperDetails.of({
      complete: Effect.fn("PaperDetails.complete")((request) => {
        const answer = fromZotero(() => complete(request));
        // The queue of Zotero takes a file once, and can wait for a network.
        return request.from.source === "file"
          ? answer
          : Semaphore.withPermits(oneNewPaperAtATime, 1)(answer);
      }),
      undo: Effect.fn("PaperDetails.undo")((request) =>
        fromZotero(() => undo(request)),
      ),
    });
  }),
);
