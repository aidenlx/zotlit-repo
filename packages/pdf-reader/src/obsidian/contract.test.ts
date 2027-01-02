import type {
  DocumentSource,
  ExtensionContext,
  HeadlessDocument,
  NavigationTarget,
  OfferedOutlineItem,
  PdfEngine,
  PdfReader,
  RangedDocumentSource,
  ReaderContributions,
  ReaderDocument,
  ReaderPage,
  WholeDocumentSource,
} from "#/core/index.ts";
import type {
  ObsidianExtension,
  ObsidianHostContext,
  OpenOptions,
  PdfReaderRegistration,
} from "#/obsidian/index.ts";
import { expectTypeOf, it } from "vitest";

import type * as Contract from "@zotlit/reader-api";

it("conforms to @zotlit/reader-api v1 in the direction each value crosses", () => {
  expectTypeOf<PdfReader>().toExtend<Contract.PdfReader>();
  expectTypeOf<Contract.NavigationTarget>().toExtend<NavigationTarget>();
  expectTypeOf<ReaderContributions>().toEqualTypeOf<Contract.ReaderContributions>();
  expectTypeOf<Contract.OfferedOutlineItem>().toExtend<OfferedOutlineItem>();
  expectTypeOf<ReaderPage>().toExtend<Contract.ReaderPage>();
  expectTypeOf<ReaderDocument>().toExtend<Contract.ReaderDocument>();
  expectTypeOf<HeadlessDocument>().toExtend<Contract.HeadlessDocument>();
  expectTypeOf<ObsidianHostContext>().toExtend<Contract.ReaderHostContext>();
  expectTypeOf<ExtensionContext<ObsidianHostContext>>().toExtend<
    Contract.ExtensionContext<Contract.ReaderHostContext>
  >();
  expectTypeOf<Contract.ReaderExtension>().toExtend<ObsidianExtension>();
  expectTypeOf<DocumentSource>().toEqualTypeOf<Contract.DocumentSource>();
  expectTypeOf<WholeDocumentSource>().toEqualTypeOf<Contract.WholeDocumentSource>();
  expectTypeOf<RangedDocumentSource>().toEqualTypeOf<Contract.RangedDocumentSource>();
  expectTypeOf<
    Parameters<PdfEngine["load"]>[0]
  >().toEqualTypeOf<DocumentSource>();
  expectTypeOf<Omit<Contract.LoadOptions, "password">>().toExtend<
    NonNullable<Parameters<PdfEngine["load"]>[1]>
  >();
  expectTypeOf<Contract.OpenOptions>().toExtend<OpenOptions>();
  expectTypeOf<
    PdfReaderRegistration["api"]
  >().toEqualTypeOf<Contract.ReaderApi>();
});
