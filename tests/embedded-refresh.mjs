/* [INPUT]: Workbench Chromium fixture with the production runtime, mounts and owner-checked test transport.
 * [OUTPUT]: Idle bridge/export counts, prepared-return timing, host zoom, split-pane visibility, change delivery, external owners, close and disconnect recovery.
 * [POS]: Embedded feature refresh browser cases. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { emulateMedia, pausePageClock } from './browser-motion.mjs';

async function setup(page, mode, { legacy = false, versioned = true } = {}) {
  await mode(page, true);
  await page.evaluate(
    ({ legacy, versioned }) => {
      const panel = window.__companionFloatingPanel;
      const entries = ['outline', 'prompts', 'sites'].map((id) => ({
        id,
        owner: id + '-fixture',
        placement: 'sidebar',
        open: true,
        view: {},
        reveal: 1,
      }));
      const f = (window.refreshFixture = {
        entries,
        legacy,
        probes: 0,
        states: 0,
        exports: 0,
        singles: 0,
        outlineSingles: 0,
        siteReads: 0,
        batches: [],
        site: '外部目录',
      });
      f.revision = 1;
      const ui = panel.panelPreferences();
      f.heartbeat = () =>
        panel.syncPanelPreferences(ui, 0, false, {
          action: 'inside',
          featureRevision: String(f.revision),
        });
      if (versioned) {
        f.heartbeatTimer = setInterval(() => {
          if (!f.bridgeDown) f.heartbeat();
        }, 750);
        f.heartbeat();
      }
      const original = window.__companionHostRequest;
      const exportState = panel.exportPanelState;
      panel.exportPanelState = () => {
        f.exports++;
        return exportState();
      };
      const snapshot = () => {
        if (f.offline) {
          f.nullReads = (f.nullReads || 0) + 1;
          return null;
        }
        const snap = panel.exportPanelState();
        if (f.legacy) delete snap.outlineSourceAvailable;
        if (f.emptyOutline) Object.assign(snap, { outlineItems: [], outlineStatus: 'ok' });
        if (f.foreign) snap.instanceId = 'external-host';
        if (f.label)
          snap.settings = { ...snap.settings, quickPrompts: [{ label: f.label, prompt: f.label }] };
        return snap;
      };
      window.__companionHostRequest = (raw) => {
        const { id, path, payload: p } = JSON.parse(raw);
        if (path !== '/features') return original(raw);
        const finish = (value) => {
          const deliver = () => queueMicrotask(() => window.__companionDesktop.complete(id, value));
          if (
            f.onOutlineRead &&
            ((p.op === 'read' && p.id === 'outline') ||
              p.projections?.some((r) => r.id === 'outline'))
          )
            return f.onOutlineRead(deliver);
          deliver();
        };
        if (p.op === 'state') {
          f.states++;
          f.checkedRevision = f.revision;
          if (f.bridgeDown) return finish({ error: '测试断线' });
          const reply = {
            features: structuredClone(entries),
            mainPlacement: 'sidebar',
            ...(f.appearance && { appearance: f.appearance }),
            layouts: {
              sidebar: f.layout || {
                axis: 'vertical',
                groups: entries.map((e) => ({ ids: [e.id], active: e.id, weight: 1 })),
              },
            },
          };
          if (p.projections) f.probes++;
          if (p.projections && !f.legacy) {
            f.batches.push(p.projections);
            reply.projection = {
              placements: p.projections.map((r) =>
                entries.some((e) => e.open && e.id === r.id && e.owner === r.owner)
                  ? 'sidebar'
                  : null,
              ),
              snapshot: snapshot(),
              appearances: { sidebar: {} },
            };
            if (f.hold) {
              f.hold = false;
              f.release = () => {
                f.release = null;
                finish(reply);
              };
              return;
            }
          }
          return finish(reply);
        }
        if (p.op === 'read') {
          if (!entries.some((e) => e.owner === p.owner && e.open))
            return finish({ error: '归属已变化' });
          if (p.id === 'sites') {
            f.siteReads++;
            return finish({
              enabled: true,
              configured: true,
              folders: [{ id: 'folder', name: f.site }],
              sites: [],
            });
          }
          f.singles++;
          if (p.id === 'outline') f.outlineSingles++;
          return finish({ snapshot: snapshot() });
        }
        if (p.op === 'action' && p.id === 'outline') {
          if (!entries.some((e) => e.open && e.id === p.id && e.owner === p.owner))
            return finish({ error: '归属已变化' });
          f.command = p;
          f.commandResult = panel.panelCommand(p.data);
          return finish(f.commandResult);
        }
        if (p.op === 'disable-ready') {
          f.closedBy = p.owner;
          const e = entries.find((e) => e.owner === p.owner);
          if (e?.closing) Object.assign(e, { closing: false, open: false });
        }
        return finish({});
      };
    },
    { legacy, versioned },
  );
  await page.getByText('外部目录', { exact: true }).waitFor();
  await page.waitForFunction(() =>
    refreshFixture.legacy
      ? refreshFixture.probes && refreshFixture.singles >= 4
      : refreshFixture.batches.some((b) => b.length === 2),
  );
}

const counts = (page) =>
  page.evaluate(() => {
    const { states, exports, singles, siteReads } = refreshFixture;
    return { states, exports, singles, siteReads };
  });

function compactLayout() {
  const f = refreshFixture;
  f.layout = {
    axis: 'vertical',
    groups: [
      { ids: ['outline', 'prompts'], active: 'outline', weight: 1, collapsed: true },
      { ids: ['sites'], active: 'sites', weight: 1 },
    ],
  };
  f.revision++;
  f.heartbeat();
}

function startAnswer() {
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.setAttribute('aria-label', 'Stop');
  document.querySelector('#composer-form').append(stop);
  window.__companionFloatingPanel.scan();
}

function openHome(home) {
  const api = window.__companionFloatingPanel;
  document.querySelector('#composer-form [aria-label="Stop"]')?.remove();
  document.querySelector('.thread-scroll-container').remove();
  const editor = document.querySelector('#composer-form .ProseMirror');
  if (home === 'Chat') {
    const form = editor.closest('form');
    form
      .closest('#fixture-host-content')
      .setAttribute('data-app-shell-main-content-layout', 'default');
    editor.removeAttribute('data-codex-composer');
    form.setAttribute('data-composer-placement', 'home');
    const homeFeed = document.createElement('div');
    homeFeed.setAttribute('data-home-feed-composer', '');
    homeFeed.style.display = 'contents';
    form.replaceWith(homeFeed);
    homeFeed.append(form);
  }
  editor.focus();
  api.scan();
}

export function embeddedRefreshCases({ mode, syncSettings }) {
  return [
    [
      'compact outline dock mutations do not force layout before the browser renders',
      async (page) => {
        await setup(page, mode);
        await page.evaluate(compactLayout);
        const header = page.locator(
          '[data-pane="outline"][data-compact="true"] [data-refresh="outline"]',
        );
        await header.waitFor();
        const trace = await page.context().newCDPSession(page);
        const events = [];
        trace.on('Tracing.dataCollected', ({ value }) => events.push(...value));
        await trace.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing' });
        await header.evaluate(async (button) => {
          const root = button.closest('[data-companion-stepwise-root]');
          const slot = root.parentElement;
          performance.mark('dock-locks-start');
          // Deliver the production mutation observer between writes, all before the next paint.
          for (let i = 0; i < 8; i++) {
            slot.dataset.dockMotion = 'opening';
            root.inert = true;
            await Promise.resolve();
            delete slot.dataset.dockMotion;
            root.inert = false;
            await Promise.resolve();
          }
          performance.mark('dock-locks-end');
        });
        const finished = new Promise((resolve) => trace.once('Tracing.tracingComplete', resolve));
        await trace.send('Tracing.end');
        await finished;
        await trace.detach();
        const start = events.find((e) => e.name === 'dock-locks-start');
        const end = events.find((e) => e.name === 'dock-locks-end');
        assert.ok(start && end && end.ts > start.ts);
        const forced = events.filter(
          (e) =>
            e.name === 'Layout' &&
            e.pid === start.pid &&
            e.tid === start.tid &&
            e.ts >= start.ts &&
            e.ts < end.ts,
        );
        assert.equal(forced.length, 0, 'synchronous layouts in the mutation microtasks');

        assert.equal(await header.isEnabled(), true);
        const hidden = await header.evaluate(async (button) => {
          let reads = 0;
          refreshFixture.onOutlineRead = (deliver) => {
            reads++;
            deliver();
          };
          const root = button.closest('[data-companion-stepwise-root]');
          root.inert = true;
          await Promise.resolve();
          root.inert = false;
          await Promise.resolve();
          // The dock can reveal while CSS still hides the actual control.
          button.style.visibility = 'hidden';
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          delete refreshFixture.onOutlineRead;
          return { reads, disabled: button.disabled };
        });
        assert.deepEqual(hidden, { reads: 0, disabled: true });
      },
    ],
    ...['Work', 'Chat'].map((home) => [
      `compact outline refresh follows the current chat only while its header is available (${home} home)`,
      async (page) => {
        await setup(page, mode);
        const refresh = page.locator('[data-refresh="outline"]');
        const outlineReads = () =>
          page.evaluate(
            () =>
              refreshFixture.outlineSingles +
              refreshFixture.batches.filter((batch) => batch.some((read) => read.id === 'outline'))
                .length,
          );
        await page.evaluate(() => {
          const api = window.__companionFloatingPanel;
          api.syncPanelPreferences({ ...api.panelPreferences(), sidebarNewChat: true }, 100, false);
        });
        await page.evaluate(startAnswer);
        await page.waitForFunction(() => {
          const snap = window.__companionFloatingPanel.exportPanelState();
          return (
            snap.context.sessionId === 'fixture-thread-a' &&
            snap.scanBusy &&
            document.querySelector('[data-refresh="outline"]:disabled')
          );
        });
        const previous = await page.evaluate(
          () => window.__companionFloatingPanel.exportPanelState().viewToken,
        );
        await pausePageClock(page);
        await page.evaluate(compactLayout);
        await page.clock.runFor(1600);
        const compact = page.locator('[data-pane="outline"][data-compact="true"]');
        const body = compact.locator('[data-feature="outline"] .feature-body');
        assert.deepEqual(
          await body.evaluate((n) => [n.getClientRects().length, getComputedStyle(n).visibility]),
          [1, 'hidden'],
        );
        assert.equal(await refresh.isVisible(), true);
        await page.evaluate(() => window.__companionFloatingPanel.setOpen(false));
        await page.clock.runFor(200);
        const closed = await outlineReads();
        await page.evaluate(openHome, home);
        await page.clock.runFor(4000);
        const current = await page.evaluate(() => {
          const api = window.__companionFloatingPanel;
          const snap = api.exportPanelState();
          return {
            available: snap.outlineSourceAvailable,
            items: snap.outlineItems.length,
            reading: snap.viewToken + ':' + snap.outlineToken,
            token: snap.viewToken,
            session: snap.context.sessionId,
            busy: snap.scanBusy,
            kind: api.desktopStatus().pageKind,
          };
        });
        assert.equal(current.kind, 'new-chat');
        assert.ok(
          !current.session && !current.busy && current.token !== previous,
          JSON.stringify(current),
        );
        assert.equal(
          await outlineReads(),
          closed,
          'closed sidebar stays idle during the route change',
        );
        await page.evaluate(() => window.__companionFloatingPanel.setOpen(true));
        await page.clock.runFor(4000);
        assert.equal(await refresh.isVisible(), true);
        assert.equal(current.available, false, 'home has no verifiable transcript');
        assert.equal(current.items, 0);
        assert.equal(await refresh.isDisabled(), true);
        assert.equal(
          await body.getAttribute('data-reading-key'),
          current.reading,
          'read the actual empty home even though both old and new buttons are disabled',
        );
        assert.equal(await body.locator('[data-outline-id]').count(), 0);
        assert.ok((await outlineReads()) > closed);

        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { value: true, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        const background = await outlineReads();
        await page.clock.runFor(15000);
        assert.equal(
          await outlineReads(),
          background,
          'background page stays idle through reconciliation',
        );
        await page.evaluate(() => {
          delete document.hidden;
          document.dispatchEvent(new Event('visibilitychange'));
          refreshFixture.layout.groups[0].active = 'prompts';
          refreshFixture.revision++;
          refreshFixture.heartbeat();
        });
        await page.clock.runFor(1600);
        assert.equal(await refresh.isVisible(), false);
        const inactive = await outlineReads();
        await page.clock.runFor(15000);
        assert.equal(
          await outlineReads(),
          inactive,
          'unselected tab stays idle through reconciliation',
        );
      },
      { virtualClock: true },
    ]),
    ...['immediate', 'held until unlock'].map((delivery) => [
      `compact outline first mouse click refreshes the newly revealed idle chat (${delivery})`,
      async (page) => {
        await setup(page, mode);
        await page.evaluate(compactLayout);
        const refresh = page.locator(
          '[data-pane="outline"][data-compact="true"] [data-refresh="outline"]',
        );
        await refresh.waitFor();
        assert.equal(await refresh.isEnabled(), true, 'old session has a clickable outline');
        if (delivery === 'immediate') {
          await page.evaluate(startAnswer);
          await page.waitForFunction(
            () =>
              document.querySelector('[data-refresh="outline"]').disabled &&
              window.__companionFloatingPanel.exportPanelState().scanBusy,
          );
        }
        await emulateMedia(page, { reducedMotion: 'no-preference' });
        const launcher = page.getByRole('button', { name: 'Palboo', exact: true });
        await page.evaluate(() => {
          const f = refreshFixture;
          const root = document.querySelector('[data-companion-stepwise-root]');
          const button = document.querySelector('[data-refresh="outline"]');
          const slot = root.parentElement;
          f.closingReads = 0;
          f.onOutlineRead = (deliver) => {
            if (root.inert || !root.hasAttribute('data-dock-mounted')) f.closingReads++;
            deliver();
          };
          const observer = new MutationObserver(() => {
            if (!root.inert) return;
            observer.disconnect();
            f.closingLocked = true;
            // Reconcile while the closing animation still presents the header.
            f.revision++;
            f.heartbeat();
          });
          observer.observe(root, { attributes: true, attributeFilter: ['inert'] });
          f.observeReveal = (held) => {
            f.readAt = null;
            const start = performance.now();
            f.onOutlineRead = (deliver) => {
              if (f.readAt == null) {
                f.readAt = performance.now() - start;
                f.readLocked = root.inert && slot.contains(root);
              }
              if (held) (f.heldReads ??= []).push(deliver);
              else deliver();
            };
            const changes = new MutationObserver(() => {
              if (root.inert && slot.contains(root)) f.lockAt ??= performance.now() - start;
              if (f.lockAt != null && !root.inert && slot.contains(root)) {
                f.unlockAt = performance.now() - start;
                f.disabledAtUnlock = button.disabled;
                changes.disconnect();
              }
            });
            changes.observe(root, { attributes: true, attributeFilter: ['inert'] });
            button.addEventListener('click', (e) => {
              if (e.isTrusted) f.hits = (f.hits ?? 0) + 1;
            });
          };
        });
        await launcher.click();
        await page.waitForFunction(
          () =>
            refreshFixture.closingLocked &&
            window.__companionFloatingPanel.state.dockStatus === 'closed',
        );
        await page.evaluate(() => {
          document.querySelector('#composer-form [aria-label="Stop"]')?.remove();
          const old = document.querySelector('.thread-scroll-container');
          const next = old.cloneNode(true);
          next.dataset.threadId = 'fixture-thread-b';
          document.body.dataset.companionThreadId = next.dataset.threadId;
          const answer = next.querySelector('[data-message-author-role="assistant"]');
          answer.setAttribute('data-response-annotation-conversation', next.dataset.threadId);
          answer.setAttribute('data-response-annotation-target', 'fixture-answer-b');
          next.querySelector('#answer h2').textContent = '合成新章节';
          old.replaceWith(next);
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(() => {
          const snap = window.__companionFloatingPanel.exportPanelState();
          return snap.context.sessionId === 'fixture-thread-b' && !snap.scanBusy;
        });
        assert.equal(await page.evaluate(() => refreshFixture.closingReads), 0);
        const held = delivery !== 'immediate';
        await page.evaluate((held) => refreshFixture.observeReveal(held), held);
        await launcher.click();
        await page.waitForFunction(() => refreshFixture.unlockAt != null);
        const times = await page.evaluate(() => {
          const { lockAt, readAt, readLocked, unlockAt, disabledAtUnlock } = refreshFixture;
          return { lockAt, readAt, readLocked, unlockAt, disabledAtUnlock };
        });
        console.log('compact outline reveal', delivery, times);
        assert.ok(
          times.readLocked && times.readAt <= times.unlockAt,
          'request the current projection during the real reveal',
        );
        assert.equal(times.disabledAtUnlock, held, 'first unlocked frame follows delivery');
        const r = await refresh.boundingBox();
        const point = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        await page.mouse.move(point.x, point.y);
        await page.waitForFunction(
          ({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-refresh="outline"]'),
          point,
        );
        if (held) {
          await page.mouse.click(point.x, point.y);
          assert.equal(
            await page.evaluate(() => refreshFixture.command),
            undefined,
            'the old clickable session cannot dispatch while the home reply is held',
          );
          await page.evaluate(() => {
            const f = refreshFixture;
            delete f.onOutlineRead;
            f.heldReads.splice(0).forEach((deliver) => deliver());
          });
          await page.waitForFunction(
            () => !document.querySelector('[data-refresh="outline"]').disabled,
          );
        }
        await page.mouse.click(point.x, point.y);
        await page.waitForFunction(() => refreshFixture.commandResult);
        const result = await page.evaluate(() => ({
          result: refreshFixture.commandResult,
          hits: refreshFixture.hits,
          current: window.__companionFloatingPanel.exportPanelState().viewToken,
          sent: refreshFixture.command.data.viewToken,
          session: refreshFixture.command.data.context.sessionId,
          generation: refreshFixture.command.data.context.generation,
          currentGeneration: window.__companionFloatingPanel.exportPanelState().context.generation,
          owner: refreshFixture.command.owner,
          kind: refreshFixture.command.data.kind,
          available: window.__companionFloatingPanel.exportPanelState().outlineSourceAvailable,
        }));
        assert.deepEqual(result.result, { ok: true });
        assert.equal(result.sent, result.current);
        assert.equal(result.hits, 1);
        assert.equal(result.generation, result.currentGeneration);
        assert.equal(result.session, 'fixture-thread-b');
        assert.equal(result.owner, 'outline-fixture');
        assert.equal(result.kind, 'outline-refresh');
        assert.equal(result.available, true);
        await page.waitForFunction(() =>
          window.__companionFloatingPanel
            .exportPanelState()
            .outlineItems.some((item) => item.text.includes('合成新章节')),
        );
      },
    ]),
    [
      'host zoom keeps the empty outline centered and adjacent sidebar content reachable',
      async (page) => {
        await setup(page, mode);
        const outline = page.locator('[data-feature="outline"]');
        const empty = outline.getByText('这条回答没有可导航的章节。', { exact: true });
        const folder = page.getByText('外部目录', { exact: true });
        await page.evaluate(() => {
          const f = refreshFixture;
          f.foreign = f.emptyOutline = true;
          f.entries.find((e) => e.id === 'outline').owner = 'empty-outline';
          f.entries.find((e) => e.id === 'prompts').open = false;
          f.revision++;
          f.heartbeat();
        });
        await empty.waitFor();
        await page.evaluate(() => {
          const f = refreshFixture;
          f.root = document.querySelector('[data-palboo-dock] [data-companion-stepwise-root]');
          f.removals = 0;
          f.observer = new MutationObserver((records) => {
            for (const record of records)
              for (const node of record.removedNodes) if (node.contains(f.root)) f.removals++;
          });
          f.observer.observe(document.body, { subtree: true, childList: true });
        });
        for (const split of [false, true]) {
          await page.evaluate((split) => {
            const f = refreshFixture;
            f.entries.find((e) => e.id === 'sites').open = split;
            f.revision++;
            f.heartbeat();
          }, split);
          await folder.waitFor({ state: split ? 'visible' : 'hidden' });
          await page.evaluate(async () => {
            for (let i = 0; i < 5; i++) {
              window.__companionFloatingPanel.renderFloat();
              await new Promise(requestAnimationFrame);
            }
          });
          for (const viewport of [
            { width: 1320, height: 850 },
            { width: 1440, height: 960 },
            { width: 1600, height: 900 },
            { width: 1800, height: 1100 },
          ]) {
            await page.setViewportSize(viewport);
            for (const zoom of [1, 0.8, 1.2, 1.5]) {
              await page.evaluate((zoom) => {
                document.querySelector('.workspace').style.zoom = zoom;
              }, zoom);
              const slot = page.locator('[data-palboo-dock]');
              await page.waitForFunction(() => {
                const slot = document.querySelector('[data-palboo-dock]');
                const available = slot.getBoundingClientRect();
                const panel = slot.querySelector('.csw-panel').getBoundingClientRect();
                return (
                  Math.abs(panel.width - available.width) < 2 &&
                  Math.abs(panel.top - Math.max(available.top, 48)) < 2 &&
                  Math.abs(panel.bottom - available.bottom) < 2
                );
              });
              const label = JSON.stringify({ split, viewport, zoom });
              const area = await outline.locator('.feature-projection').boundingBox();
              const title = await empty.boundingBox();
              const body = await outline.locator('.feature-body').boundingBox();
              const pane = await slot.locator('section[data-pane="outline"]').boundingBox();
              assert.ok(area.height > body.height - 65 * zoom, label);
              for (const [key, size] of [
                ['x', 'width'],
                ['y', 'height'],
              ]) {
                const center = title[key] + title[size] / 2;
                assert.ok(Math.abs(center - area[key] - area[size] / 2) < 2 * zoom, label);
                assert.ok(center > pane[key] && center < pane[key] + pane[size], label);
              }
              if (split) {
                const adjacent = await slot.locator('section[data-pane="sites"]').boundingBox();
                assert.ok(pane.y + pane.height <= adjacent.y + 1, label);
              }
              for (const locator of split ? [empty, folder] : [empty]) {
                assert.ok(
                  await locator.evaluate((node) => {
                    const r = node.getBoundingClientRect();
                    const x = r.left + r.width / 2,
                      y = r.top + r.height / 2;
                    const root = node.getRootNode();
                    return (
                      document.elementFromPoint(x, y) === root.host &&
                      node.contains(root.elementFromPoint(x, y))
                    );
                  }),
                  label,
                );
              }
            }
          }
          const refresh = page.getByRole('button', { name: '刷新大纲', exact: true });
          for (const region of split ? [empty, folder] : [empty]) {
            await page.mouse.move(10, 10);
            await page.waitForFunction(
              (n) => Number(getComputedStyle(n).opacity) === 0,
              await refresh.elementHandle(),
            );
            await region.hover();
            await page.waitForFunction(
              (n) => Number(getComputedStyle(n).opacity) > 0,
              await refresh.elementHandle(),
            );
          }
        }
        assert.equal(
          await page.evaluate(() => {
            const f = refreshFixture;
            f.observer.disconnect();
            return (
              f.removals === 0 &&
              document.querySelector('[data-palboo-dock] [data-companion-stepwise-root]') === f.root
            );
          }),
          true,
          'refresh and resizing retain the active sidebar root',
        );
      },
    ],
    [
      'prepared desktop return reads the current owners without an idle debounce',
      async (page) => {
        await mode(page, true);
        await pausePageClock(page);
        await page.clock.fastForward(100);
        await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          const original = window.__companionHostRequest;
          const f = (window.returnFixture = {
            prepared: false,
            committed: false,
            hold: false,
            events: [],
            ready: Promise.withResolvers(),
            heartbeat: (revision) =>
              panel.syncPanelPreferences(panel.panelPreferences(), 0, false, {
                action: 'inside',
                featureRevision: revision,
              }),
            notice: (revision) => panel.panelCommand({ kind: 'main-return-prepared', revision }),
          });
          window.__companionHostRequest = (raw) => {
            const { id, path, payload } = JSON.parse(raw);
            if (path !== '/features') return original(raw);
            const reply = (value) =>
              queueMicrotask(() => window.__companionDesktop.complete(id, value));
            const target = 'return-owner';
            const placement = f.committed ? 'sidebar' : 'desktop';
            f.events.push({ op: payload.op, at: performance.now(), owner: payload.owner });
            if (payload.op === 'state') {
              const value = {
                mainManaged: true,
                mainPlacement: placement,
                pendingPlacement: f.prepared && !f.committed ? 'sidebar' : null,
                features: [
                  {
                    id: 'sites',
                    open: true,
                    view: {},
                    reveal: 1,
                    placement,
                    owner: f.committed ? target : 'desktop-owner',
                    pending:
                      f.prepared && !f.committed
                        ? { placement: 'sidebar', owner: target, ready: true }
                        : null,
                  },
                ],
              };
              if (f.hold) {
                f.hold = false;
                f.release = () => reply(value);
              } else reply(value);
            } else if (payload.op === 'read' && payload.owner === target) {
              reply({
                enabled: true,
                configured: true,
                folders: [{ id: 'restored', name: '收回后的隔离目录' }],
                sites: [],
              });
            } else if (payload.op === 'ready' && payload.owner === target && f.prepared) {
              f.commit = () => {
                f.committed = true;
                reply({});
              };
              f.ready.resolve();
            } else reply({});
          };
          f.heartbeat('ordinary-initial');
        });
        await page.clock.runFor(60);
        const notify = () =>
          page.evaluate(() => {
            const f = returnFixture,
              revision = 'return-' + performance.now();
            const start = performance.now(),
              offset = f.events.length;
            f.notice(revision);
            f.notice(revision);
            return { start, offset };
          });
        const delays = (mark) =>
          page.evaluate(
            ({ start, offset }) =>
              returnFixture.events
                .slice(offset)
                .filter((e) => e.op === 'state')
                .map((e) => e.at - start),
            mark,
          );
        const idle = await notify();
        await page.clock.runFor(60);
        const idleReads = await delays(idle);
        await page.evaluate(() => returnFixture.heartbeat('ordinary-queued'));
        await page.clock.runFor(15);
        const queued = await notify();
        await page.clock.runFor(60);
        const queuedReads = await delays(queued);

        const ordinaryDelays = [];
        for (const hold of [false, true]) {
          const mark = await page.evaluate((hold) => {
            const f = returnFixture;
            const mark = { start: performance.now(), offset: f.events.length };
            f.hold = hold;
            f.heartbeat(hold ? 'ordinary-held' : 'ordinary-control');
            return mark;
          }, hold);
          assert.deepEqual(await delays(mark), [], 'ordinary hints do not read synchronously');
          await page.clock.runFor(60);
          const [first] = await delays(mark);
          assert.ok(first >= 0 && first <= 60, 'each ordinary hint is covered by its deadline');
          ordinaryDelays.push(first);
        }
        // One independent 750 ms poll can cover at most one of the adjacent 60 ms windows.
        assert.ok(ordinaryDelays.includes(60), 'an uninterrupted hint keeps its debounce');
        assert.equal(await page.evaluate(() => typeof returnFixture.release), 'function');
        await page.evaluate(() => {
          returnFixture.prepared = true;
        });
        const busy = await notify();
        await page.clock.runFor(25);
        assert.deepEqual(await delays(busy), [], 'one owner read at a time');
        await page.evaluate(() => returnFixture.release());
        const busyReads = await delays(busy);
        assert.deepEqual(busyReads, [25], 'read immediately after the in-flight response');
        // While the target waits to commit, its independent transition poll remains active.
        await page.clock.runFor(1500);
        await page.evaluate(() => returnFixture.ready.promise);
        assert.ok(
          (await delays(busy)).some((delay) => delay > 25),
          'pending return is rechecked',
        );
        assert.deepEqual(
          await page.evaluate(() =>
            returnFixture.events.filter((e) => e.op === 'ready').map((e) => e.owner),
          ),
          ['return-owner'],
        );
        const restored = page.getByText('收回后的隔离目录', { exact: true });
        const interactive = () =>
          restored.evaluateAll((nodes) =>
            nodes.some(
              (node) =>
                node.checkVisibility() &&
                !node.closest('[inert]') &&
                !node.getRootNode().host?.closest('[inert]'),
            ),
          );
        assert.equal(await interactive(), false, 'target stays unavailable until ready commits');
        await page.evaluate(() => returnFixture.commit());
        await page.clock.runFor(32);
        await restored.waitFor();
        assert.equal(await interactive(), true);
        console.log(
          'Prepared return read delays (logical ms)',
          JSON.stringify({ idleReads, queuedReads, busyReads }),
        );
        assert.deepEqual(idleReads, [0]);
        assert.deepEqual(queuedReads, [0]);
      },
      { virtualClock: true },
    ],
    ...[
      { legacy: false, versioned: true },
      { legacy: false, versioned: false },
      { legacy: true, versioned: false },
    ].map(({ legacy, versioned }) => [
      `embedded idle refresh counts and external updates (${versioned ? 'versioned heartbeat' : legacy ? 'legacy single reads' : 'unversioned batches'})`,
      async (page) => {
        await setup(page, mode, { legacy, versioned });
        if (legacy)
          assert.equal(
            await page.locator('[data-refresh="outline"]').isEnabled(),
            true,
            'older projections omit source availability',
          );
        const before = await counts(page);
        await page.clock.runFor(7000);
        const after = await counts(page);
        const delta = Object.fromEntries(Object.keys(before).map((k) => [k, after[k] - before[k]]));
        console.log(
          'Embedded idle',
          JSON.stringify({ legacy, versioned, logicalMs: 7000, ...delta }),
        );
        assert.ok(delta.siteReads >= 4, 'external sources keep refreshing');
        if (!versioned) {
          assert.ok(delta.states >= 1 && delta.states <= 2, 'bounded fallback without a heartbeat');
          assert.ok(delta.exports >= 1 && delta.exports <= (legacy ? 4 : 2));
          assert.equal(delta.singles, legacy ? delta.exports : 0);
        } else {
          assert.ok(delta.states <= 1 && delta.exports <= 1 && delta.singles === 0);
          // Another settings page changes layout metadata while the same owners stay visible.
          await page.evaluate(() => {
            refreshFixture.entries[0].size = [640, 480];
            refreshFixture.revision++;
            refreshFixture.heartbeat();
          });
          await page.waitForFunction(
            () => refreshFixture.checkedRevision === refreshFixture.revision,
            null,
            { timeout: 1000 },
          );
          const { siteReads } = await counts(page);
          await page.clock.runFor(1500);
          assert.ok((await counts(page)).siteReads > siteReads);
          assert.equal(
            (await counts(page)).exports,
            after.exports,
            'layout check does not reread chat',
          );
          await page.evaluate(() => {
            refreshFixture.appearance = { themes: {}, fontSize: 16 };
            refreshFixture.label = '外观变更后的常用语';
            refreshFixture.revision++;
            refreshFixture.heartbeat();
          });
          await page
            .getByText('外观变更后的常用语', { exact: true })
            .first()
            .waitFor({ timeout: 1000 });
        }
        await page.evaluate(() => {
          refreshFixture.site = '外部目录更新';
          refreshFixture.label = '无通知更新';
        });
        await page.clock.runFor(2800);
        assert.equal(await page.getByText('外部目录更新', { exact: true }).isVisible(), true);
        await page.clock.runFor(versioned ? 14000 : 4500);
        assert.equal(await page.getByText('无通知更新', { exact: true }).first().isVisible(), true);
        if (!versioned) {
          // A silent external close still has five seconds to collect the draft.
          await page.evaluate(() => {
            refreshFixture.entries[0].closing = true;
          });
          await page.clock.runFor(4200);
          assert.equal(await page.evaluate(() => refreshFixture.closedBy), 'outline-fixture');
          await page.locator('[data-feature="outline"]').waitFor({ state: 'detached' });
          await page.evaluate(() => {
            refreshFixture.label = '重新显现';
            document.dispatchEvent(new Event('visibilitychange'));
          });
          await page.getByText('重新显现', { exact: true }).first().waitFor({ timeout: 1000 });
        }
      },
      { virtualClock: true },
    ]),
    [
      'embedded refresh follows changes during a pending projection and discards stopped work',
      async (page) => {
        await setup(page, mode);
        const change = (label) =>
          syncSettings(page, {
            quickPromptsEnabled: true,
            quickPrompts: [{ label, prompt: label }],
          });
        await page.evaluate(() => {
          refreshFixture.hold = true;
        });
        await change('第一版');
        await page.waitForFunction(() => !!refreshFixture.release, null, { timeout: 1000 });
        const captured = await counts(page);
        await change('第二版');
        await change('最终版');
        assert.equal((await counts(page)).exports, captured.exports, 'in-flight updates coalesce');
        await page.evaluate(() => refreshFixture.release());
        await page.getByText('最终版', { exact: true }).first().waitFor({ timeout: 1000 });
        assert.equal((await counts(page)).exports, captured.exports + 1, 'one trailing export');
        await page.evaluate(() => {
          for (let i = 0; i < 10; i++) window.__companionFloatingPanel.renderFloat();
        });
        await page.waitForTimeout(200);
        assert.equal(
          (await counts(page)).exports,
          captured.exports + 1,
          'unchanged shell renders do not export',
        );
        await page.evaluate(() => {
          refreshFixture.hold = true;
        });
        await change('销毁时在途');
        await page.waitForFunction(() => !!refreshFixture.release, null, { timeout: 1000 });
        await page.evaluate(() => {
          window.__companionFloatingPanel.destroy();
          refreshFixture.release();
        });
        const atStop = await counts(page);
        await page.waitForTimeout(1700);
        assert.equal(await page.locator('[data-palboo-features-root]').count(), 0);
        assert.deepEqual(await counts(page), atStop, 'stopped scheduler stays silent');
      },
      { advanceInitialOutline: true },
    ],
    [
      'embedded refresh rechecks foreign and legacy sources, closing owners and reconnection',
      async (page) => {
        await setup(page, mode);
        // Keep each observation live while the page delivers the real heartbeat and fallback polls.
        const during = (ms, observation) => Promise.all([observation, page.clock.runFor(ms)]);
        const label = (text) =>
          during(3000, page.getByText(text, { exact: true }).first().waitFor({ timeout: 3000 }));
        await page.evaluate(() => {
          refreshFixture.foreign = true;
          refreshFixture.label = '异宿主一';
        });
        await syncSettings(page, { quickPromptLabelOnly: true });
        await pausePageClock(page);
        await label('异宿主一');
        await page.evaluate(() => {
          refreshFixture.label = '异宿主二';
        });
        await label('异宿主二');
        const { singles } = await counts(page);
        await page.evaluate(() => {
          refreshFixture.legacy = true;
          refreshFixture.label = '兼容读取';
        });
        await label('兼容读取');
        assert.ok((await counts(page)).singles >= singles + 2, 'old backend read uses each owner');
        await page.evaluate(() => {
          refreshFixture.legacy = false;
          refreshFixture.foreign = false;
          refreshFixture.label = '本机恢复';
        });
        await label('本机恢复');
        await page.evaluate(() => {
          refreshFixture.bridgeDown = true;
          refreshFixture.label = '断线期间未确认';
        });
        const offline = page.getByText('连接已断开，保留上次内容。', { exact: true });
        await during(4000, offline.first().waitFor({ timeout: 4000 }));
        const lastConfirmed = page.getByText('本机恢复', { exact: true }).first();
        const unconfirmed = page.getByText('断线期间未确认', { exact: true });
        assert.equal(await lastConfirmed.isVisible(), true);
        assert.equal(await unconfirmed.count(), 0);
        await page.evaluate(() => {
          refreshFixture.offline = true;
          refreshFixture.bridgeDown = false;
        });
        await during(
          6000,
          page.waitForFunction(() => refreshFixture.nullReads >= 2),
        );
        assert.equal(await lastConfirmed.isVisible(), true);
        assert.equal(await unconfirmed.count(), 0);
        assert.equal(await offline.count(), 2);
        await page.evaluate(() => {
          refreshFixture.offline = false;
          refreshFixture.label = '断线后更新';
        });
        await label('断线后更新');
        assert.equal(await offline.count(), 0);
        await page.evaluate(() => {
          refreshFixture.entries.find((e) => e.id === 'prompts').closing = true;
          refreshFixture.revision++;
        });
        await during(
          2800,
          page.waitForFunction(() => refreshFixture.closedBy === 'prompts-fixture', null, {
            timeout: 2800,
          }),
        );
        await during(
          2500,
          page.locator('[data-feature="prompts"]').waitFor({ state: 'detached', timeout: 2500 }),
        );
        await page.evaluate(() => {
          const e = refreshFixture.entries.find((e) => e.id === 'prompts');
          Object.assign(e, { open: true, owner: 'new-owner', reveal: 2 });
          refreshFixture.label = '新归属内容';
          refreshFixture.revision++;
        });
        await label('新归属内容');
        await page.waitForFunction(() =>
          refreshFixture.batches.at(-1).some((r) => r.id === 'prompts' && r.owner === 'new-owner'),
        );
        await page.evaluate(() => {
          refreshFixture.entries.length = 0;
          clearInterval(refreshFixture.heartbeatTimer);
        });
        await during(
          4500,
          page
            .locator('[data-palboo-features-root]')
            .first()
            .waitFor({ state: 'detached', timeout: 4500 }),
        );
      },
      { virtualClock: true },
    ],
  ];
}
