/* [INPUT]: Driver-side fixture events, diagnostics and cleanup handles.
 * [OUTPUT]: Print the original failure first; compare independent settings probes within one deadline.
 * [POS]: Failure path shared by the host and simulated popout checks. */
import { fixtureDebugEndpoint } from './fixture-debug-port.mjs';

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

// One command per fixture-owned socket. Discard all events and protocol error payloads.
async function cdpReply(endpoint, method, params, signal) {
  signal.throwIfAborted();
  const socket = new WebSocket(endpoint);
  const stop = () => socket.close();
  try {
    return await new Promise((resolve, reject) => {
      const unavailable = () => reject(new Error('CDP unavailable'));
      socket.onclose = socket.onerror = unavailable;
      signal.addEventListener('abort', stop, { once: true });
      socket.onopen = () => {
        if (!signal.aborted) socket.send(JSON.stringify({ id: 1, method, params }));
      };
      socket.onmessage = ({ data }) => {
        try {
          const reply = JSON.parse(data);
          if (reply.id === 1) {
            if (reply.error) unavailable();
            else resolve(reply.result);
          }
        } catch {
          unavailable();
        }
      };
    });
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export function settingsReloadProbes(page, server, origin) {
  const hasNav = (expectedOrigin) =>
    location.origin === expectedOrigin && location.pathname === '/'
      ? !!document.querySelector('nav[aria-label="设置分类"]')
      : null;
  const domReply = (nav) => (typeof nav === 'boolean' ? { nav } : 'settings document unavailable');
  let discovery;
  const settingsUrl = (url) => url === origin + '/' || url.startsWith(origin + '/#');
  async function findSettingsTarget(signal) {
    const { port, browserSocket } = fixtureDebugEndpoint(server);
    // Getting targets is itself the browser-process CDP ping. Ignore titles and fragments.
    const { targetInfos } = await cdpReply(
      browserSocket,
      'Target.getTargets',
      { filter: [{ type: 'page' }] },
      signal,
    );
    const matches = targetInfos.filter(({ type, url }) => type === 'page' && settingsUrl(url));
    if (page.isClosed() || !settingsUrl(page.url()) || matches.length !== 1) return null;
    const [{ targetId }] = matches;
    if (!/^[a-f\d]+$/i.test(targetId)) return null;
    return `ws://127.0.0.1:${port}/devtools/page/${targetId}`;
  }
  const discover = (signal) => (discovery ??= findSettingsTarget(signal));
  return {
    SETTINGS_DRIVER_DOM: async () => {
      try {
        return domReply(await page.evaluate(hasNav, origin));
      } catch {
        throw new Error('driver unavailable');
      }
    },
    SETTINGS_BROWSER_CDP: async (signal) => {
      await discover(signal);
      return 'answered';
    },
    SETTINGS_TARGET_CDP: async (signal) => {
      const endpoint = await discover(signal);
      if (!endpoint) return 'no unique settings target';
      const { result } = await cdpReply(
        endpoint,
        'Runtime.evaluate',
        {
          expression: `(${hasNav})(${JSON.stringify(origin)})`,
          returnByValue: true,
        },
        signal,
      );
      return domReply(result?.value);
    },
  };
}

async function withinDeadline(timeout, run) {
  const controller = new AbortController();
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), timeout);
    });
    return await run(deadline, controller.signal);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function recordStep(label, run, deadline, signal) {
  try {
    const result = await Promise.race([Promise.resolve().then(() => run(signal)), deadline]);
    if (result !== undefined) console.error(label, result);
    return true;
  } catch (error) {
    console.error(label, 'unavailable:', error?.message ?? String(error));
    return false;
  }
}

export function failureStep(label, run, timeout = diagnosticTimeout) {
  return withinDeadline(timeout, (deadline, signal) => recordStep(label, run, deadline, signal));
}

export async function reportFixtureFailure(error, probes, timeout = diagnosticTimeout) {
  console.error(error);
  await withinDeadline(timeout, (deadline, signal) =>
    Promise.all(
      Object.entries(probes)
        .filter(([, run]) => run)
        .map(([label, run]) => recordStep(label, run, deadline, signal)),
    ),
  );
}

export async function closeFailedBrowser(server, timeout = diagnosticTimeout) {
  if (!server || (await failureStep('CHROMIUM_CLOSE', () => server.close(), timeout))) return;
  const child = server.process();
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
}
