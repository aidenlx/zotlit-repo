import type { Events } from "obsidian";

import { connectReader, READER_API } from "@zotlit/reader-api";

import type { ReaderSource } from "./service.ts";

export const READER_API_NEEDED = { major: READER_API.major, minor: 8 } as const;

export const readerHandshake =
  (app: { readonly workspace: Events }, client: string): ReaderSource =>
  (handlers) =>
    connectReader(app.workspace, { client, ...READER_API_NEEDED }, handlers);
