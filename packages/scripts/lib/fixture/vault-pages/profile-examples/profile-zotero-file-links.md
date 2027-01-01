---
id: FixtureLnks1
name: Zotero file links
version: 1.0.0
author: ZotLit Fixture
description: Prints the link and the path of each attachment file, and no image.
contract: 3
filename: '{{ zt.citationKey | default: zt.key }}{% suffix %}'
---
# {{ zt.title }}

{% managed %}
Files of {{ zt.title }}

{% for attachment in zt.attachments -%}
- {{ attachment.fileLink }} at `{{ attachment.filePath }}`
{% endfor %}
{% endmanaged %}

--- zotlit:annotation ---
{{ zt.text }}
