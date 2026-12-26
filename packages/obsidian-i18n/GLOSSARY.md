# Obsidian i18n

The reusable, eval-free Message compiler, the JSON Language Pack runtime and
locale resolution, consumed by ZotLit and other Obsidian plugins. Each host
reads the Language Packs from its own store: ZotLit and ZotLit Reader read
them as Pack Entries of the Resource Pack.

## Language

**Message**:
A keyed, translatable user-facing string in an Inlang source catalog,
optionally taking named inputs. A consumer may include or exclude key prefixes
from its generated artifacts.
_Avoid_: token, translation string

**Included Message**:
A Message a consumer names by bundle ID so it enters the facade and every Language Pack although a key-prefix exclusion would drop it. The facade exports it under its literal ID.
_Avoid_: opt-in key, allowlisted message

**Message Input**:
A named value a Message takes from its call site. The base locale alone
determines which inputs a Message has and what each one accepts; another locale
may use fewer. A locale Message that needs an input absent from the base locale
falls back until the base declares it.
_Avoid_: parameter, variable, placeholder

**Language Pack**:
A JSON artifact carrying one locale's Messages for an Obsidian plugin, from
the same build as the plugin. The base pack initializes an isolated generated
runtime; the pack of another locale enters that runtime at the start of the
plugin.
_Avoid_: language (reserved for authoring or template languages), locale module

**Locale Catalog**:
The compiler-emitted artifact declaring a project's base locale and its
translated locales, each with a Language Pack. A consumer never restates its
locale set by hand.
_Avoid_: manifest, locale list

**Locale Alias**:
A consumer-supplied mapping from an Obsidian language code to a locale in that
consumer's catalog. An unmatched code resolves to the catalog's base locale.

**Target-Locale Messages**:
Messages that the consumer selects by key prefix or by base-locale text, and
that always render in the resolved target locale from strings shipped with the
plugin, also without its Language Pack. They exist so copy about installing the
pack that brings a language is readable in that language.
_Avoid_: hint text, pinned messages, bundled messages (the base pack is also
bundled)
