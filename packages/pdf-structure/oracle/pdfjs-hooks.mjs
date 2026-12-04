import { pathToFileURL } from "node:url";

const src = `${process.env.ZOTLIT_ZOTERO_CHECKOUT}/reader/pdfjs/pdf.js/src/`;

/** @type {Partial<Record<string, string>>} */
const aliases = {
  "display-binary_data_factory": `${src}display/binary_data_factory.js`,
  "display-network_stream": `${src}display/stubs.js`,
  "display-node_utils": `${src}display/node_utils.js`,
};

/**
 * @param {string} specifier
 * @param {import("node:module").ResolveHookContext} context
 * @param {Parameters<import("node:module").ResolveHookSync>[2]} next
 * @returns {import("node:module").ResolveFnOutput}
 */
export function resolve(specifier, context, next) {
  const target =
    aliases[specifier] ??
    (specifier.startsWith("pdfjs/")
      ? src + specifier.slice("pdfjs/".length)
      : null);
  if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
  return next(specifier, context);
}
