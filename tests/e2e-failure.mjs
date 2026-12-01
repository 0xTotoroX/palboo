/* [INPUT]: Driver-side fixture events, diagnostics and cleanup handles.
 * [OUTPUT]: Print the original failure first and bound optional reads from an unresponsive browser.
 * [POS]: Failure path shared by the host and simulated popout checks. */
export const diagnosticTimeout = 2000;

// Keep only the last observation per kind; a stalled renderer cannot block these reads.
export function observeSettingsReload(page, origin, entryPath) {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const latest = {};
  const requests = new WeakMap();
  const listeners = {
    request(request) {
      const url = new URL(request.url());
      if (url.origin !== origin) return;
      let kind;
      if (url.pathname === '/' && request.isNavigationRequest()) kind = 'document';
      else if (url.pathname === entryPath) kind = 'entryScript';
      else if (url.pathname === '/api/events') kind = 'authStream';
      // Other same-origin requests only contribute their type if they fail.
      const observation = kind ? { requestedMs: elapsed() } : undefined;
      if (kind) latest[kind] = observation;
      requests.set(request, { kind: kind ?? request.resourceType(), observation });
    },
    response(response) {
      const tracked = requests.get(response.request());
      if (tracked?.observation)
        Object.assign(tracked.observation, { status: response.status(), responseMs: elapsed() });
    },
    requestfailed(request) {
      // Reload can also abort the previous document's event stream.
      const tracked = requests.get(request);
      if (tracked) latest.requestFailed = { resource: tracked.kind, ms: elapsed() };
    },
    domcontentloaded: () => {
      latest.domContentLoadedMs = elapsed();
    },
    load: () => {
      latest.loadMs = elapsed();
    },
    crash: () => {
      latest.crashMs = elapsed();
    },
  };
  for (const [event, listener] of Object.entries(listeners)) page.on(event, listener);
  return () => {
    for (const [event, listener] of Object.entries(listeners)) page.off(event, listener);
    return latest;
  };
}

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
