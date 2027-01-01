---
id: FixtureImgs1
name: Zotero images
version: 1.0.0
author: ZotLit Fixture
description: Prints the image of each image and ink annotation, and nothing else from Zotero's files.
contract: 3
filename: '{{ zt.citationKey | default: zt.key }}{% suffix %}'
---
# {{ zt.title }}

{% managed %}
Images of {{ zt.title }}

{% for annotation in zt.annotations -%}
{% if annotation.type == "image" or annotation.type == "ink" -%}
- Page {{ annotation.pageLabel }}, {{ annotation.type }}: {{ annotation.imgLink | embed }}
{% endif -%}
{% endfor %}
{% endmanaged %}

--- zotlit:annotation ---
{% bq %}
[!note] Page {{ zt.pageLabel }}

{{ zt.imgLink | embed }}{{ zt.text }}
{% endbq %}
