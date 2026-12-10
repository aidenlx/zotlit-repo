# Editing requires a Remembered Authorization; Zotero's Allow leaves ZotLit read-only

Zotero's write dialog offers Allow, Always Allow, and Deny. Allow issues a key that Zotero spends on the first authenticated write, whether or not that write succeeds. ZotLit edits only after the researcher confirms a remembered grant in Obsidian. When Zotero answers `remember: false`, ZotLit discards the key, the Editing Capability stays at authorization required, and a notice says **To edit annotations, choose Always Allow in Zotero.** with an **Allow editing** button that asks again. The waiting state says **In Zotero, choose Always Allow, then confirm in Obsidian. ZotLit cannot edit with Allow. To decline, choose Deny.**

A single-use key pays for one write request. Supporting it took its own capability state, a manual-save rule for comment drafts, and special cases in the card controls and the creation toolbar. It cannot serve a group action, which sends one request per Annotation and fails from the second. Zotero always shows Allow and gives the client no way to hide it, so ZotLit cannot prevent the choice; it refuses the key and says what to choose instead ([#1243](https://github.com/aidenlx/zotlit/issues/1243)). The change shipped before release, so no stored state needed migration. This pairs with [ADR 0038](0038-write-authorization-starts-only-from-a-user-gesture.md), [ADR 0087](0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md), and [ADR 0059](0059-annotation-history-is-per-attachment-checked-by-field-value-and-restores-under-a-new-key.md).

## Considered Options

- **Hold Allow's key and spend it on the next write** (previous choice): one change without a lasting grant, at the cost of the separate state and save rules above, and no group actions.
- **Ask Zotero again at once after Allow** (rejected): opens Zotero's dialog with no action in Obsidian, against ADR 0038, and Zotero allows five prompts a minute.
- **Spend the refused key with a write built to fail** (rejected): removes the key from Zotero's store, but depends on the order of Zotero's internal checks.
- **Refuse Allow's key and say to choose Always Allow** (chosen).
- **Trust `remember: true`** (previous): enables editing for any remembered grant, including the grant Zotero issues on dismissal.
- **Ask Zotero to move Always Allow off the cancel slot** (upstream): Zotero controls button placement and dismissal behavior.
- **Ask in Obsidian after a remembered grant** (chosen): save the grant only after the researcher confirms it.

## Consequences

- Allow's key stays in Zotero's key store. An unused single-use key has no expiry, and the Local API has no revoke; Zotero's **Clear** removes it. The key permits only writes to a database every local process can already read, the reasoning of [ADR 0037](0037-a-remembered-authorization-is-a-per-device-secret-bound-to-the-zotero-server-id.md).
- When the key from Always Allow cannot be saved to SecretStorage, ZotLit discards it too and says **ZotLit could not save the permission on this device.** Zotero keeps that remembered key until it is cleared.
- Every **Allow editing** entry reports the answer the same way: a saved grant, an Allow, or a failed save each show their notice. When the researcher denies or declines a grant, the capability returns to **Allow editing** without a notice.
- Comment drafts always save automatically. A held draft still waits for an explicit **Save comment** ([ADR 0087](0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md)).
- Closing ZotLit's confirmation keeps ZotLit read-only and leaves Zotero's remembered key unused. The Local API has no revoke route. Zotero's **Clear** removes this key as it does an unused Allow key.

A grant requires confirmation and a successful save. A grant discarded at either step leaves the capability at authorization required, as a denial or an Allow does. [Capability mapping](../../../../packages/annotations/src/obsidian/annotation-repository/capability.ts)

An already armed tool must recheck capability when the pointer releases, since editing can become unavailable after the press.

If editing already works, let the gesture act without a blocked notice. Otherwise probe and send a report for the Attachment. A report never invokes authorization. Allow editing remains an explicit action in settings.

When the researcher closes Zotero's dialog, Gecko returns button index 1.
Zotero records that answer as Always Allow and sends a remembered grant.
ZotLit asks for confirmation in Obsidian and saves the grant after the
researcher selects **Turn on editing**.

A saved grant records that confirmation. A grant saved before the
confirmation existed has no record of it and can come from a dismissed
dialog. ZotLit keeps its key and reports authorization required. The
next **Allow editing** asks the same confirmation without Zotero's
dialog. **Turn on editing** records the confirmation; **Keep read-only**
leaves the key stored and unused.
[Authorization store](../../../../packages/plugin-services/src/obsidian/zotero-local-api/write-authorization.ts)
