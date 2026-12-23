import type { Events } from "obsidian";

import type { ConnectRequest, ReaderApi, RefuseReason } from "./index.ts";

export const READER_API = { major: 1, minor: 13 } as const;

export const CONNECT_EVENT = "zotlit-reader:connect";
export const READY_EVENT = "zotlit-reader:ready";

export interface ConnectHandlers {
  onAccept(api: ReaderApi): void;
  onRefuse(reason: RefuseReason): void;
  onAbsent(): void;
}

export function connectReader(
  workspace: Events,
  client: string,
  handlers: ConnectHandlers,
): () => void {
  const connect = () => {
    let answered = false;
    const request: ConnectRequest = {
      client,
      ...READER_API,
      accept: (api) => {
        answered = true;
        handlers.onAccept(api);
      },
      refuse: (reason) => {
        answered = true;
        handlers.onRefuse(reason);
      },
    };
    workspace.trigger(CONNECT_EVENT, request);
    if (!answered) handlers.onAbsent();
  };
  const ready = workspace.on(READY_EVENT, connect);
  connect();
  return () => workspace.offref(ready);
}

interface AnswerOptions {
  onRefuse?(request: ConnectRequest): void;
}

export function answerConnect(
  workspace: Events,
  api: ReaderApi,
  options: AnswerOptions = {},
): () => void {
  const answer = (...data: unknown[]) => {
    const request = data[0] as ConnectRequest;
    const majorsAhead = request.major - READER_API.major;
    const ahead =
      majorsAhead === 0 ? request.minor - READER_API.minor : majorsAhead;
    if (ahead === 0) request.accept(api);
    else {
      options.onRefuse?.(request);
      request.refuse({ outdated: ahead > 0 ? "reader" : "client" });
    }
  };
  const connect = workspace.on(CONNECT_EVENT, answer);
  workspace.trigger(READY_EVENT);
  return () => workspace.offref(connect);
}
