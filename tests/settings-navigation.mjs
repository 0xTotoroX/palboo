/* [INPUT]: A Playwright settings page and a stable destination ID.
 * [OUTPUT]: Opens the real sidebar or compact folder entry, including during its inert exit.
 * Preview-only feature pages open from Feature switches when they are not sidebar residents.
 * [POS]: Browser test helper; never writes a hash or bypasses the UI.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
export async function openSettingsPage(page, id) {
  if (id === 'bots') {
    await openSettingsPage(page, 'agent-delegation');
    await page.locator('.settings-content a[href="#settings-bots"]:visible').click();
    return;
  }
  const link = page.locator('.settings-nav a[href="#settings-' + id + '"]');
  if (await link.count()) {
    await link.waitFor({ state: 'attached' });
    const trigger = page.locator('.settings-nav-trigger');
    if ((await trigger.isVisible()) && (await trigger.getAttribute('aria-expanded')) === 'false')
      await trigger.click();
    const branch = page
      .locator('.settings-nav-feature-group')
      .filter({ has: page.locator('a[href="#settings-' + id + '"]') })
      .getByRole('button', { expanded: false });
    if (await branch.count()) await branch.click();
    await link.click();
    return;
  }
  if (id === 'features') throw new Error('settings navigation missing Feature switches');
  await openSettingsPage(page, 'features');
  await page
    .locator('.settings-feature-list .settings-feature-link[href="#settings-' + id + '"]')
    .click();
}
