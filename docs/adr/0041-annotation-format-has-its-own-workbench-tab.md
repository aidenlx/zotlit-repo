# Annotation format has its own Workbench tab

The Template Workbench separates annotation placement from annotation
formatting. The Note tab controls where annotations appear; an always-available
Annotation tab edits the Profile's Annotation Section with the existing
template editor and Annotation Root fields. The format also supplies direct
insertion and Imported Notes, so access to it is independent of calls in the
note. This gives formatting one stable home, at the cost of a tab change from
its use in the note.

The Note tab presents an annotation render call as a compact inline Annotation
placeholder, collapsed by default. Its arrow opens one read-only example in a
full-width block below the line containing the call. The preview includes the
annotation chooser; Edit format opens the Annotation tab. Every placeholder
uses the same actions and opens the same format editor.

The Annotation tab's result pane shows one example annotation. The
Note tab keeps the whole-note result and its Managed Region view. The
renderer also renders the Annotation Section on its own so format errors report
against the format part and appear beside the Annotation editor. The example
is identified as such: the selected annotation can differ from the annotation
a particular call receives. The active tab determines the field
context and result, so the reader can edit one task with its relevant data
and output together.

The literature Item Snapshot and annotation example are independent selections.
Choosing a built-in annotation changes the annotation preview and field values
while the note result continues to use its selected Item Snapshot. Each example
retains its own parent Item and attachment data, so fields and citations describe
that example consistently. A selected example is preview data; annotation calls
in the note continue to render with the data their source supplies.

Both the note and annotation reading previews
display image output with bundled placeholder images. This applies to built-in
examples and annotations from the selected Item Snapshot. Image targets identify
where a placeholder belongs; device image contents remain unread. The rendered
Markdown retains its image references.

The Annotation tab shows format errors beside its editor. A document
missing the Annotation Section offers the existing repair action there, which
adds the section header and opens the empty format for editing. Inserting annotations into a note stays with the Annotation Card menu action Insert into
note.

Both tabs edit the same Profile document through targeted source edits and
share its undo history and invalid-draft rules from
[ADR 0032](0032-the-template-workbench-edits-one-source-document.md). The Annotation
Section and its rendering scope remain as defined in
[ADR 0035](0035-profile-annotation-section.md).

In Advanced, use the parser
finding to choose the section or missing-section action because a
broken draft can retain old section ranges.

## Considered options

- **Inline two-face annotation box in the Note tab**: previously built (the
  first annotation render call opened on a rendered example and flipped between
  preview and source via Edit/Done at a fixed height, later calls appeared as
  chips, and a note without calls offered "Insert annotations here"). Dropped
  because the annotation format also serves direct insertion and Imported Notes
  independent of Note calls; giving formatting its own tab pairs the editor
  with a single-annotation result while Note keeps collapsed expandable
  placeholders and the whole-note result.
- **A chip editor over the format's tags** (deferred).
