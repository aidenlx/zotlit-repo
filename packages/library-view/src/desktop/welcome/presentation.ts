import { join } from "node:path/posix";

import {
  readerStatusCopy,
  readerStatusDetail,
} from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import type { ReaderStatus } from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import type { LiteratureNoteTemplateMigrationResult } from "@zotlit/notes/desktop/template/migration.ts";
import { companionDocsUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { CONVERTED_DEFAULT_PROFILE_DOCUMENT } from "@zotlit/templates/facade";

import type { ConnectionReadout } from "./connection.ts";
import { templateMigrationNotice } from "./migration-notice.ts";

export interface WelcomeState {
  source: LibrarySourceKind;
  migrationPending: boolean;
  dismissed: boolean;
  requested: boolean;
  stepsShown: boolean;
  requests: number;
  converted: boolean;
  connection: ConnectionReadout;
  companionInstalled: boolean;
  readerStatus: ReaderStatus;
  literatureFolder: string;
  literatureFolderExists: boolean;
  templateConversionPending: boolean;
  templateFolder: string;
  templateConversionResult: Settings["note.template-conversion-result"];
  v1TemplatesPresent: boolean;
  notFound: boolean;
  version: string;
  updatePending: boolean;
  noticesEnabled: boolean;
}

export interface BannerSections {
  readonly steps: "open" | "folded" | false;
  readonly connect: boolean;
  readonly conversion: "offer" | "result" | null;
  readonly migration: boolean;
  readonly companion: boolean;
  readonly update: boolean;
}

export type WelcomeStepState = "done" | "checking" | "warn" | "todo";

export type WelcomeStepAction =
  | { readonly kind: "open-settings"; readonly label: string }
  | { readonly kind: "locate-zotero"; readonly label: string }
  | { readonly kind: "pick-folder"; readonly label: string }
  | { readonly kind: "search-library"; readonly label: string }
  | {
      readonly kind: "open-external";
      readonly label: string;
      readonly url: string;
    };

export interface WelcomeStep {
  readonly id: "connect" | "folder" | "library" | "companion" | "reader";
  readonly state: WelcomeStepState;
  readonly title: string;
  readonly summary?: string;
  readonly path?: string;
  readonly body: string;
  readonly action?: WelcomeStepAction;
  readonly open: boolean;
}

export interface ConversionOfferPresentation {
  readonly title: string;
  readonly lead: string;
  readonly detail: string;
  readonly action: string;
  readonly refusal: string | null;
}

export function conversionOfferPresentation(
  templateFolder: string,
  last: LiteratureNoteTemplateMigrationResult | null,
): ConversionOfferPresentation {
  return {
    title: m.welcome_template_conversion_title(),
    lead: m.welcome_template_conversion_lead(),
    detail: m.welcome_template_conversion_body({
      path: join(templateFolder, CONVERTED_DEFAULT_PROFILE_DOCUMENT),
    }),
    action: m.welcome_template_conversion_action(),
    refusal: last?.outcome === "refused" ? templateMigrationNotice(last) : null,
  };
}

export interface ConversionResultPresentation {
  readonly title: string;
  readonly body: string;
  readonly retained: readonly string[];
  readonly retry: string | null;
}

export function conversionResultPresentation(
  result: NonNullable<WelcomeState["templateConversionResult"]>,
): ConversionResultPresentation {
  return {
    title: m.welcome_template_conversion_completed_title(),
    body: result.document
      ? m.welcome_template_conversion_completed_body({
          path: result.document,
          count: result.trashed,
        })
      : m.welcome_template_conversion_completed_files({
          count: result.trashed,
        }),
    retained: result.pendingCleanup,
    retry:
      result.pendingCleanup.length > 0
        ? m.welcome_template_cleanup_retry()
        : null,
  };
}

export function welcomeSteps(
  state: WelcomeState,
  connect: boolean,
): readonly WelcomeStep[] {
  const { connection } = state;
  const connected = connection.status === "connected";
  const readerConnected = state.readerStatus === "connected";
  const readerCopy = readerStatusCopy(state.readerStatus);
  const steps: Omit<WelcomeStep, "open">[] = [];
  if (connect) {
    steps.push({
      id: "connect",
      state:
        connection.status === "connected"
          ? "done"
          : connection.status === "missing"
            ? "warn"
            : "checking",
      title: m.welcome_step_connect_title(),
      summary: connected
        ? m.welcome_step_connect_connected({
            count: connection.itemCount,
          })
        : undefined,
      path: connected ? connection.path : undefined,
      body:
        connection.status === "checking"
          ? m.welcome_step_connect_checking()
          : m.welcome_step_connect_missing(),
      action: connected
        ? {
            kind: "open-settings",
            label: m.welcome_action_open_settings(),
          }
        : connection.status === "missing"
          ? { kind: "locate-zotero", label: m.welcome_action_locate() }
          : undefined,
    });
  }
  steps.push({
    id: "folder",
    state: state.literatureFolderExists ? "done" : "todo",
    title: m.welcome_step_folder_title(),
    summary: state.literatureFolder,
    body: m.welcome_step_folder_body({ folder: state.literatureFolder }),
    action: { kind: "pick-folder", label: m.welcome_action_pick_folder() },
  });
  steps.push({
    id: "library",
    state: connected ? "done" : "todo",
    title: m.welcome_step_library_title(),
    summary: connected ? m.welcome_step_library_done() : undefined,
    body: m.welcome_step_library_body(),
    action: state.notFound
      ? undefined
      : { kind: "search-library", label: m.welcome_action_search() },
  });
  steps.push({
    id: "companion",
    state: state.companionInstalled ? "done" : "todo",
    title: m.welcome_step_companion_title(),
    summary: state.companionInstalled
      ? m.welcome_step_companion_installed()
      : m.welcome_step_companion_recommended(),
    body: m.welcome_step_companion_body(),
    action: state.companionInstalled
      ? undefined
      : {
          kind: "open-external",
          label: m.welcome_action_install_companion(),
          url: companionDocsUrl(),
        },
  });
  steps.push({
    id: "reader",
    state: readerConnected ? "done" : "todo",
    title: m.welcome_step_reader_title(),
    summary: readerConnected
      ? m.welcome_step_reader_connected()
      : m.welcome_step_reader_recommended(),
    body: readerStatusDetail(state.readerStatus),
    action: readerCopy.action
      ? {
          kind: "open-external",
          label: readerCopy.action.label,
          url: readerCopy.action.url,
        }
      : undefined,
  });
  const next = steps.findIndex((step) => step.state !== "done");
  return steps.map((step, index) => ({ ...step, open: index === next }));
}

export function bannerSections(state: WelcomeState): BannerSections | null {
  const update = state.updatePending && state.noticesEnabled;
  if (state.dismissed && !state.migrationPending) {
    return update
      ? {
          steps: false,
          connect: false,
          conversion: null,
          migration: false,
          companion: false,
          update,
        }
      : null;
  }
  const known = state.connection.status !== "checking";
  const done =
    state.connection.status === "connected" && state.literatureFolderExists;
  const open = state.requested || (known && !done);
  const underway = open || state.migrationPending;
  const result = state.templateConversionResult;
  const conversion = state.templateConversionPending
    ? "offer"
    : result != null &&
        (underway || state.converted || result.pendingCleanup.length > 0)
      ? "result"
      : null;
  const migration = underway && conversion === null && state.v1TemplatesPresent;
  const companion = state.migrationPending;
  const notice = conversion !== null || migration || companion;
  const steps = open ? "open" : notice && done ? "folded" : false;
  const sections: BannerSections = {
    steps,
    connect: steps !== false && !state.notFound && state.source === "file",
    conversion,
    migration,
    companion,
    update,
  };
  return steps !== false || notice || update ? sections : null;
}

export function bannerBadge(
  state: WelcomeState,
): "upgraded" | "updated" | "get-started" {
  if (state.migrationPending) return "upgraded";
  if (bannerSections(state)?.update) return "updated";
  return "get-started";
}
