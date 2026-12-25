/** @jsxImportSource preact */
import type { FailureReason } from "#/core/types.ts";
import type { ReaderStringKey } from "#/generated/strings.ts";
import { useAtomValue } from "@effect/atom-react";
import * as Redacted from "effect/Redacted";
import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { Icon } from "./controls.tsx";

import { useChrome } from "#/core/chrome/model.ts";

const FAILURES: Readonly<Record<FailureReason, ReaderStringKey>> = {
  unreadable: "pdf_reader_error_unreadable",
  changed: "pdf_reader_error_changed",
  invalid: "pdf_reader_error_invalid",
  "too-large": "pdf_reader_error_too_large",
  "password-cancelled": "pdf_reader_error_password_cancelled",
  "engine-disposed": "pdf_reader_error_engine_disposed",
  "pack-absent": "pdf_reader_error_pack_absent",
  "pack-outdated": "pdf_reader_error_pack_outdated",
  "reader-outdated": "pdf_reader_error_reader_outdated",
  "pack-damaged": "pdf_reader_error_pack_damaged",
};

const OVERLAY =
  "zpr:absolute zpr:inset-0 zpr:z-20 zpr:flex zpr:flex-col zpr:items-center zpr:justify-center zpr:gap-2 zpr:bg-background zpr:p-4 zpr:text-center zpr:text-foreground";

function PasswordPrompt(props: { readonly retry: boolean }): JSX.Element {
  const { host, actions } = useChrome();
  const inputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.value = "";
    element.focus();
  }, [props.retry]);
  return (
    <form
      data-zpr-part="password"
      data-retry={props.retry ? "" : undefined}
      className={OVERLAY}
      onSubmit={(event) => {
        event.preventDefault();
        actions.submitPassword(Redacted.make(inputRef.current?.value ?? ""));
      }}
    >
      <span className="zpr:text-muted">
        <Icon name="lucide-lock" />
      </span>
      <p className="zpr:text-base zpr:font-semibold">
        {host.t("pdf_reader_password_title")}
      </p>
      <p
        data-zpr-part="password-message"
        className="zpr:text-sm zpr:text-muted zpr:data-retry:text-error"
        data-retry={props.retry ? "" : undefined}
      >
        {host.t(
          props.retry
            ? "pdf_reader_password_invalid"
            : "pdf_reader_password_prompt",
        )}
      </p>
      <input
        ref={inputRef}
        type="password"
        data-zpr-part="password-input"
        aria-label={host.t("pdf_reader_password_label")}
        autocomplete="off"
      />
      <span className="zpr:flex zpr:gap-2">
        <button type="submit" data-zpr-part="password-open">
          {host.t("pdf_reader_password_open")}
        </button>
        <button
          type="button"
          data-zpr-part="password-cancel"
          onClick={() => actions.cancelPassword()}
        >
          {host.t("pdf_reader_password_cancel")}
        </button>
      </span>
    </form>
  );
}

export function Overlays(): JSX.Element | null {
  const { host, state, actions } = useChrome();
  const { status, failure, passwordRetry } = useAtomValue(state);
  if (status === "password") return <PasswordPrompt retry={passwordRetry} />;
  if (status === "failed" && failure) {
    return (
      <div
        role="alert"
        data-zpr-part="error"
        data-reason={failure.reason}
        className={OVERLAY}
      >
        <span className="zpr:text-muted">
          <Icon name="lucide-file-x" />
        </span>
        <p className="zpr:text-sm zpr:text-muted">
          {host.t(FAILURES[failure.reason])}
        </p>
        {failure.reason === "changed" && (
          <button
            type="button"
            data-zpr-part="open-again"
            onClick={() => actions.openAgain()}
          >
            {host.t("pdf_reader_open_again")}
          </button>
        )}
        {failure.page && (
          <button
            type="button"
            data-zpr-part="open-page"
            onClick={() => actions.openUrl(failure.page!)}
          >
            {host.t("pdf_reader_open_community_plugins")}
          </button>
        )}
        {failure.reason === "too-large" && (
          <button
            type="button"
            data-zpr-part="load-anyway"
            onClick={() => actions.loadAnyway()}
          >
            {host.t("pdf_reader_load_anyway")}
          </button>
        )}
      </div>
    );
  }
  return null;
}
