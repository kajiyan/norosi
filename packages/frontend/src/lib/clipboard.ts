/**
 * Writes `value` to the clipboard. Call it straight from a click handler — the API
 * needs user activation (and a secure context, which we always serve). False when
 * the API is missing or the write is refused; callers decide what to show.
 */
export async function copyText(value: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
