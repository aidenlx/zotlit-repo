# A text Annotation is composed locally and created once with its text

The text tool in Obsidian's PDF reader opens a Text Draft at a click: a textarea over the page, held in the Reader Surface State and in no store of Zotero's. Its box is refitted in Obsidian on each input by a port of Zotero's own box fit. When the draft is finished (Escape, a press elsewhere, blur, a tool change, or the view's disposal), text beyond whitespace is created through the Zotero Local API as one text Annotation, with the typed text as its comment, its fitted box, and the Page Label and Sort Index computed from that box. A draft with no text creates nothing. The draft stays drawn while the create is in flight, and the read that holds the record removes it in the same update.

Zotero's reader works the other way: it creates an empty text Annotation at the press, saves each keystroke as an update, and deletes the Annotation if it is still empty at the next deselect. Over the Local API that would be one create and a stream of patches per text box, a visible empty Annotation in Zotero while the user types, and a cleanup delete that ZotLit would have to own through every failure, including a view that closes before the delete runs.

## Considered Options

- **Create empty at the press and patch each keystroke, as Zotero does** (rejected): many writes per box, each through the capability gate and the version check, and an empty Annotation that exists in Zotero until ZotLit deletes it.
- **Create empty at the press, patch once at the finish** (rejected): still two writes and a delete path for an empty box, and Zotero shows an empty Annotation while the user types.
- **Compose locally, create once at the finish** (chosen): one write per text Annotation, through the one create path every tool uses; ZotLit never writes an empty text Annotation that it must delete.
- **One wrap budget of the box width plus one point for the textarea, the fit, and the saved mark** (rejected): saved text can then pass the stored box by one point, which breaks the paired run's check that each saved line fits in the box.
- **No change** (rejected): a line that measures within one point above the box width wraps at save, which a long word broken into characters makes common.
- **Render the draft's text with the saved-mark renderer while the textarea only takes input** (rejected): one wrap decision, but the caret and selection can sit on another line than the drawn text near the box edge.

## Consequences

- A text Annotation appears in Zotero only when the user finishes typing, not at the click. This is the one visible difference from Zotero.
- The Text Draft, the saved mark, and the box fit use one font and a common fitting measure to keep lines stable. The fitted box is widened to Zotero's stored thousandths of a point, so rounding cannot wrap a line that fitted. Zotero refits the box in its own font at its own next edit.
- The Sort Index comes from the fitted box, as a Geometry Edit's does; Zotero's comes from the square at the press. The two can differ by the characters between them.
- A create that fails, or a capability that lapsed before the finish, takes the draft off the page and reports through the create failure notice; the typed text is lost.

## Textarea behavior

`text-draft.ts` uses a plain textarea at one CSS pixel per PDF point and
scales the whole box to the page. This avoids per-glyph rounding at small
zoom. The same box, font, rotation, and darkened color guide the saved
mark. The textarea uses the exact width of the fitted box, with no minimum
width so a narrow fitted box shows at its own width, and the saved mark
wraps at that same width so saved lines stay inside the stored box. When
the fit sizes a multiline box to its widest line, it adds one point to
absorb small differences between DOM and canvas measurement; when a page
edge, a kept user width, or the 300-point cap sets the width, it adds no
point ([#58](https://github.com/aidenlx/zotlit-repo/issues/58), [PR 241](https://github.com/aidenlx/zotlit-repo/pull/241)).

Accepted limits:

- A box that the fit sizes to its widest line is one point wider than Zotero's fit of the same text.
- The DOM measures the textarea and the canvas measures the saved mark. A line whose two measures fall on different sides of the box width can wrap differently after save. The difference is below one pixel.

While focused, the textarea holds its own Scope above the PDF view. During IME composition the key stays with the input method. A page re-render can detach it briefly, so blur finishes only if it is still on the page when the microtask runs. Removal releases the Scope even if no blur fires.

## Geometry and fitting

The normal single-line width caps at 300 points.

## Host font and text draft styles

`render.ts` measures the Obsidian document's interface font for the saved mark, the Text Draft, and the fit calculation, so all three wrap the text using the same widths. Zotero's reader uses its interface font the same way. The draft textarea uses its fitted box and font through CSS properties. Its selectors cover the interactive states where Obsidian applies unlayered textarea styles, so the draft looks like page text throughout editing.

Retain the Text Draft's document structure and start its page and Page Label reads when the draft opens, since the Reader can release the document before disposing its surfaces. Run placement and submission to completion during disposal because the typed text has no other copy.

Keep the Text Draft textarea through page repaints and reattach it with focus when its page rebuilds. Skip the binding's focus-triggered refresh for this textarea, since opening the draft would race its eventual create.
