import { citationsPageSlots } from "@zotlit/citations/obsidian/citation-index/settings-page.ts";
import { ItemMatchQuery } from "@zotlit/notes/core/profile-selection/item-matches.ts";
import {
  defineFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";

import { annotationTriggerItems } from "./annotation-suggest/settings-row.ts";
import { layerItemMatchQuery } from "./item-query/item-matches.ts";
import { QueryService } from "./item-query/service.ts";

export const queryViews = defineFeature({
  name: "query views",
  services: [
    serviceGroup(
      "ItemMatchQuery",
      { provides: [ItemMatchQuery], requires: [QueryService] },
      layerItemMatchQuery,
    ),
  ],
  settingTab: {
    slots: {
      [citationsPageSlots.suggestions]: () => annotationTriggerItems(),
    },
  },
});
