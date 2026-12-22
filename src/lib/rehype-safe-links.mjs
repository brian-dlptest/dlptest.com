// @ts-check
// Drops link and image URLs that aren't http(s), mailto, tel or relative.
//
// News posts are drafted by a model from web pages, and Markdown happily turns
// [text](javascript:...) into a link that runs script when clicked. HTML tags
// are already stripped before publishing (sanitizeBody in news-content.ts), but
// Markdown links aren't tags. This runs on the parsed tree at build time, after
// Markdown has decoded entities and escapes, so an obfuscated URL can't slip by.

const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/** @param {unknown} url */
export function isSafeUrl(url) {
  // Browsers ignore control characters and whitespace when reading the scheme
  // ("java\nscript:"), so remove them before looking.
  const cleaned = String(url).replace(/[\u0000-\u0020\u007f-\u009f]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned);
  return !scheme || SAFE_SCHEMES.has(scheme[1].toLowerCase());
}

/** @param {any} node */
function visit(node) {
  const props = node.type === "element" ? node.properties : undefined;
  for (const key of props ? ["href", "src"] : []) {
    if (props[key] != null && !isSafeUrl(props[key])) delete props[key];
  }
  for (const child of node.children ?? []) visit(child);
}

export function rehypeSafeLinks() {
  return visit;
}
