/** True when `value` holds a C0 control character (U+0000–U+001F) or DEL.
 *  A leaf module, so every untrusted-string gate (config validation,
 *  peer-shared enrichment, a typed folder path) reuses this one loop instead
 *  of growing its own control-char regex. */
export function hasControlChar(value: string): boolean {
  // Control chars are single BMP units, so comparing each code point's string
  // form directly is exact — and avoids the `| undefined` arm codePointAt(i)
  // would force for an index the loop already guarantees is in range.
  for (const ch of value) {
    if (ch < '\u0020' || ch === '\u007f') return true;
  }
  return false;
}
