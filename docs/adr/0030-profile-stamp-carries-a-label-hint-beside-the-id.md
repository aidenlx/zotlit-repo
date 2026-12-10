# The Profile stamp carries a label hint beside the ID

The `zotlit-profile` frontmatter stamp held only the Profile ID, an opaque 12-character Nano ID, so a person who reads the note cannot tell which Literature Note Profile it names. The stamp is now `<label> (<id>)`: the label is a hint for people, and ZotLit finds the Profile by the ID alone, so a renamed Profile or an edited label changes nothing.

## Considered Options

- **`slug--id`**: needs slug rules for every script that researchers write in, and the label no longer reads back as written.
- **`id label`**: puts the opaque part first, which is the problem again.
- **A YAML mapping `{ id, label }`**: Obsidian's Properties pane does not edit nested objects.

`label (id)` keeps the label as written and parses from the end, so a label that ends in `)` is safe.

## Consequences

- ZotLit never matches a Profile by the label or uses the default Profile for an unknown ID: an unknown ID stays the `unknown-literature-note-profile` diagnostic.
