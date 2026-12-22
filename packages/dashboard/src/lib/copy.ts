// Copies `text`, which `shown` displays and nothing else, and answers whether
// it did. A page on plain HTTP has no clipboard to write to, so it copies the
// selection instead, and leaves the text selected when even that is refused.
export const copyShown = async (text: string, shown: HTMLElement | null): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard here, or it refused.
  }
  const selection = getSelection();
  if (shown === null || selection === null) {
    return false;
  }
  selection.selectAllChildren(shown);
  let copied = false;
  try {
    // oxlint-disable-next-line typescript/no-deprecated -- the only way to copy without a secure context.
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  if (copied) {
    selection.removeAllRanges();
  }
  return copied;
};
