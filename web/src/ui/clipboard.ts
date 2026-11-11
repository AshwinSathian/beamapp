// Copy text to the clipboard. Returns false when the API is missing or refuses (insecure context, permission);
// the caller then falls back to selecting the text. Never logs the value: it may be a link with its key.
export async function copyText(
  text: string,
  clip: Pick<Clipboard, 'writeText'> | undefined = (globalThis.navigator as { clipboard?: Clipboard })
    .clipboard,
): Promise<boolean> {
  if (!clip) return false;
  try {
    await clip.writeText(text);
    return true;
  } catch {
    return false;
  }
}
