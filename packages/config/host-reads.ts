import type {
  HostRead,
  InertService,
  PlainDate,
} from "./oxlint-plugin-runtime.ts";

const LAYOUT = "phone layout";
const TOUCH = "layout and gestures for touch";
const until: PlainDate = "2027-01-31";

export const HOST_READS: readonly HostRead[] = [
  {
    file: "packages/annotations/src/obsidian/pdf-annotation-editor/creation.ts",
    reads: { isMobile: 1 },
    why: LAYOUT,
  },
  {
    file: "packages/citations/src/obsidian/citation-index/settings-page.ts",
    reads: { isPhone: 1 },
    why: LAYOUT,
  },
  {
    file: "packages/library-view/src/obsidian/library/reading-card.tsx",
    reads: { isMobile: 1 },
    why: LAYOUT,
  },
  {
    file: "packages/library-view/src/obsidian/library/view.ts",
    reads: { isMobile: 4, isPhone: 4 },
    why: LAYOUT,
  },
  {
    file: "packages/obsidian-kit/src/components/chooser.tsx",
    reads: { isMobile: 1, isPhone: 1 },
    why: TOUCH,
  },
  {
    file: "packages/obsidian-kit/src/menu.ts",
    reads: { isIosApp: 1 },
    why: "the menus of iOS",
  },
  {
    file: "packages/obsidian-kit/src/phone-store.ts",
    reads: { isMobile: 1, isPhone: 2 },
    why: "the owner of useIsPhone",
  },
  {
    file: "packages/obsidian-kit/src/pinned-hover-popover.ts",
    reads: { isMobile: 2 },
    why: TOUCH,
  },
  {
    file: "packages/obsidian-kit/src/platform.ts",
    reads: { isIosApp: 1, isAndroidApp: 1 },
    why: "the owner of Platform.os",
  },
  {
    file: "packages/obsidian-kit/src/tap-tooltip.ts",
    reads: { isMobile: 1 },
    why: TOUCH,
  },
  {
    file: "packages/pdf-reader/src/core/engine/engine.ts",
    reads: { isIosApp: 1, isAndroidApp: 1 },
    why: "facts of the host that PDF.js takes",
  },
  {
    file: "packages/pdf-reader/src/obsidian/host.ts",
    reads: { isMobile: 4, isPhone: 1, isAndroidApp: 1 },
    why: LAYOUT,
  },
  {
    file: "packages/query-views/src/obsidian/query-view/configure-view.tsx",
    reads: { isMobile: 1 },
    why: TOUCH,
  },
  {
    file: "packages/query-views/src/obsidian/query-view/reorder.tsx",
    reads: { isMobile: 2 },
    why: TOUCH,
  },
  {
    file: "packages/query-views/src/obsidian/query-view/results-menu.tsx",
    reads: { isMobile: 1 },
    why: TOUCH,
  },
  {
    file: "packages/query-views/src/obsidian/query-view/table-header.tsx",
    reads: { isMobile: 2, isAndroidApp: 1 },
    why: TOUCH,
  },
  {
    file: "packages/query-views/src/obsidian/query-view/view.tsx",
    reads: { isMobile: 1 },
    why: LAYOUT,
  },
  {
    file: "packages/query-views/src/obsidian/search-input/completion-popup.tsx",
    reads: { isMobile: 1 },
    why: LAYOUT,
  },
  {
    file: "packages/query-views/src/obsidian/search-input/search-input.tsx",
    reads: { isMobile: 1 },
    why: LAYOUT,
  },
  {
    file: "packages/account/src/obsidian/browser.ts",
    reads: { isAndroidApp: 1 },
    why: "each host supplies the Browser of account",
    until,
  },
  {
    file: "packages/account/src/obsidian/callback-link.ts",
    reads: { isDesktopApp: 2 },
    why: "SettingsWindow of the desktop host replaces it",
    until,
  },
  {
    file: "packages/account/src/obsidian/sign-in-surface.ts",
    reads: { isDesktopApp: 1 },
    why: "SettingsWindow of the desktop host replaces it",
    until,
  },
  {
    file: "packages/citations/src/obsidian/citation-index/settings-page.ts",
    reads: { isMobile: 1 },
    why: "the desktop host fills the export group of the settings",
    until,
  },
  {
    file: "packages/citations/src/obsidian/references/References.tsx",
    reads: { isMobile: 1 },
    why: "CitationStyles.choose replaces it",
    until,
  },
  {
    file: "apps/obsidian/src/zt-main.ts",
    reads: { isDesktopApp: 1 },
    why: "shellEntry picks the host",
    until,
  },
  {
    file: "apps/reader/src/main.ts",
    reads: { isDesktopApp: 1 },
    why: "shellEntry picks the host",
    until,
  },
  {
    file: "packages/plugin-shell/src/obsidian/host-version.ts",
    reads: { isIosApp: 1, isAndroidApp: 1 },
    why: "each host reads its own version",
    until,
  },
  {
    file: "packages/pdf-reader/src/obsidian/host.ts",
    reads: { isDesktopApp: 1 },
    why: "the desktop host supplies Look Up",
    until,
  },
  {
    file: "packages/reader-feature/src/obsidian/feature.ts",
    reads: { isIosApp: 1, isAndroidApp: 1, isMobile: 1 },
    why: "Platform.os replaces it",
    until,
  },
  {
    file: "packages/plugin-services/src/obsidian/attachment-file/settings-rows.ts",
    reads: { isAndroidApp: 1 },
    why: "the mobile host explains a refused store",
    until,
  },
];

const standIns = { file: "apps/obsidian/src/mobile/stand-ins.ts", until };

export const INERT_SERVICES: readonly InertService[] = [
  {
    ...standIns,
    service: "ZoteroPref",
    members: 8,
    why: "LibrarySource tells where its files are, and the tag moves to desktop",
  },
  {
    ...standIns,
    service: "LocalServer",
    members: 10,
    why: "the tag moves to desktop",
  },
  {
    ...standIns,
    service: "ExcerptImageService",
    members: 7,
    why: "ExcerptRenderer replaces it as an Option",
  },
  {
    ...standIns,
    service: "AnnotationViewReveal",
    members: 2,
    why: "AnnotationView replaces it as an Option",
  },
  {
    ...standIns,
    service: "AttachmentImport",
    members: 7,
    why: "NoteAttachments replaces it as an Option",
  },
  {
    ...standIns,
    service: "CitationPopover",
    members: 3,
    why: "the tag becomes an Option",
  },
  {
    ...standIns,
    service: "AnnotationPopover",
    members: 1,
    why: "the tag becomes an Option",
  },
  {
    file: "packages/annotations/src/desktop/pdf-text/cloud-sync.ts",
    service: "PdfTextSync",
    members: 5,
    why: "the tag becomes an Option, None with no CloudPdfTexts",
    until,
  },
  {
    file: "packages/annotations/src/desktop/attachment-open/open-target.ts",
    service: "TargetOpener",
    members: 1,
    why: "withoutFile becomes an Option",
    until,
  },
];
