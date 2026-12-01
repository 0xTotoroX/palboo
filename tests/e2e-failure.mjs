/* [INPUT]: Diagnostics and cleanup handles owned by a failed E2E fixture.
 * [OUTPUT]: Print the original failure first and bound optional reads from an unresponsive browser.
 * [POS]: Failure path shared by the host and simulated popout checks. */
export const diagnosticTimeout = 2000;

export async function failureStep(label, run, timeout = diagnosticTimeout) {
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), timeout);
    });
    const result = await Promise.race([Promise.resolve().then(run), deadline]);
    if (result !== undefined) console.error(label, result);
    return true;
  } catch (error) {
    console.error(label, 'unavailable:', error?.message ?? String(error));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function reportFixtureFailure(error, probes, timeout = diagnosticTimeout) {
  console.error(error);
  await Promise.all(
    Object.entries(probes)
      .filter(([, run]) => run)
      .map(([label, run]) => failureStep(label, run, timeout)),
  );
}

export async function closeFailedBrowser(server, timeout = diagnosticTimeout) {
  if (!server || (await failureStep('CHROMIUM_CLOSE', () => server.close(), timeout))) return;
  const child = server.process();
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
}
