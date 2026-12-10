const granted = Symbol("JavaScript Templates granted");

/**
 * Proof that JavaScript Templates are on for this device. Compiling or running
 * the code that a researcher's Eta template or JavaScript frontmatter field
 * holds takes one, so code without it cannot compile that code.
 */
export interface JavaScriptConsent {
  readonly [granted]: true;
}

/**
 * Grants JavaScript to the Template service while its JavaScript Templates
 * gate is on. The import rules let that gate module alone import this file.
 */
export function grantJavaScriptTemplates(): JavaScriptConsent {
  return { [granted]: true };
}
