import { rehypeCodeDefaultOptions } from "fumadocs-core/mdx-plugins";
import { defineConfig } from "fumadocs-mdx/config";

import { etaGrammar } from "./src/lib/eta-grammar.ts";
import { remarkMediaImages } from "./src/lib/remark-media-images.ts";

export default defineConfig({
  mdxOptions: {
    remarkImageOptions: false,
    remarkPlugins: [remarkMediaImages({ packageRoot: import.meta.dirname })],
    rehypeCodeOptions: {
      ...rehypeCodeDefaultOptions,
      langs: ["javascript", etaGrammar],
    },
  },
});
