/**
 * Serialize structured data for a <script type="application/ld+json"> tag.
 * JSON.stringify leaves `<` alone, so a title containing `</script>` would end
 * the tag early and the rest would run as page HTML. `\u003c` is the same
 * character to a JSON parser and inert to an HTML one.
 */
export function toJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
