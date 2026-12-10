# Docs chrome adapts owned Fumadocs slots

## Context

The site shares Fumadocs navigation behavior but uses the Journal typography and layout. The stock slots expose only some of the points that need styling.

## Decision

Own just the home header, docs sidebar, and docs page footer slot files under `apps/docs/src/layouts/`. Keep their other dependencies on package entry points and compare those slots on a Fumadocs upgrade. Use the same header on the not-found page because it renders outside the home shell.

The header's navigation list places its descendants in Base UI's Composite focus scope. Registration updates trigger attributes after mount, so apply the hydration warning suppression only on the affected search and drawer buttons. The packaged icon search trigger forwards the class name but does not spread the hydration prop onto its button. The local mobile trigger uses the same dialog handle and button structure, with the site's label and classes, and applies the prop to the actual control.

Key the sidebar folder on active state because the base component opens a newly active folder but keeps a previously opened folder open. Reset the previous folder to its default on an active-section change.

Use the narrow Learn shell for the course and lessons so they fit beside Obsidian. Carry the redirect notice because old permalinks can land there. The course prerenders without progress because the saved checklist lives in the browser.

Use giscus' base themes for syntax highlighting and loader assets. Override their surface and button colors with matching Journal tones. Emit a static CORS header on `/giscus/*` from `apps/docs/src/lib/headers.ts` because the discussion iframe loads those styles cross-origin.

The [site design](../../DESIGN.md) records the current type roles and layout styles.

## Other shared chrome

The banner adapts `@fumadocs/base-ui`'s `components/banner` at 16.14.0, including its base32 id encoding and rainbow branch. Compare it on dependency upgrades. The configured height is a minimum so it can wrap instead of overflowing.

Use the page path without its leading slash as the stable discussion term. Leave the count heading to giscus. Its iframe needs an absolute theme URL, so derive that URL from the current host in the browser after mount.

The owned layouts also copy the small ref-merging helper because Fumadocs does not export it on a package entry point. Compare that copy when updating the owned slots.
