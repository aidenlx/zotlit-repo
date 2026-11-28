export {
  applyComposedFrontmatter,
  composeLiteratureNote,
  prepareLiteratureNote,
} from "#obsidian/note-feature/compose.ts";
export { openCompanionNote, companionNoteNotice } from "./companion-view.ts";
export {
  awaitProfileSwitchConsent,
  switchNoteProfileInteractively,
} from "./switch-view.ts";
export { type InteractiveCreationPorts } from "./creation-view.ts";
export {
  type CompanionNoteTarget,
  type CreationProfileSelection,
  type CreationProfileSource,
  type ProfileNotePreview,
  type ProfilePreview,
} from "./operations.ts";
