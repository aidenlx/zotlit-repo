---
id: FixtureImgP1
name: Zotero image property
version: 1.0.0
author: ZotLit Fixture
description: Prints the image of the first annotation in a property, and no image in the text.
contract: 3
filename: '{{ zt.citationKey | default: zt.key }}{% suffix %}'
frontmatter:
  - key: cover
    merge: replace
    expr: zt.annotations[0].imgLink | embed
---
# {{ zt.title }}

{% managed %}
No image in the text of {{ zt.title }}
{% endmanaged %}

--- zotlit:annotation ---
{{ zt.text }}
