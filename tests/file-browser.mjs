/* [INPUT]: One Node test file's Playwright launch options.
 * [OUTPUT]: Lazily started Chromium owned by that file; each case owns a fresh context.
 * [POS]: Synthetic browser test support. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { after } from 'node:test';
import { chromium } from 'playwright';

export function useFileBrowser(options = { headless: true }) {
  let pending;
  after(async () => (await pending)?.close());
  return () => (pending ??= chromium.launch(options));
}
