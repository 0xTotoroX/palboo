/* [INPUT]: Settings page in the feature fixture, origin and browser selection.
 * [OUTPUT]: Clipboard used by the normal copy button and the subsequent API read.
 * [POS]: Test-only clipboard isolation. [PROTOCOL]: See tests/AGENTS.md. */
export async function prepareFixtureClipboard(page, origin, { executablePath, browserClipboard }) {
  // The pinned Headless Shell installs Chromium's process-local ClipboardNonBacked.
  if (!executablePath || browserClipboard) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    return 'browser';
  }
  // A caller-supplied browser can implement the system pasteboard. Shadow only this
  // settings page, including document reloads, before any product script runs.
  await page.addInitScript(() => {
    let text = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          text = String(value);
        },
        readText: async () => text,
      },
    });
  });
  return 'fixture-memory';
}
