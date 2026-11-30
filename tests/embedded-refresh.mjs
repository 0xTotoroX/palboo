/* [INPUT]: Workbench Chromium fixture with the production runtime, mounts and owner-checked test transport.
 * [OUTPUT]: Idle bridge/export counts, prepared-return timing, host zoom, split-pane visibility, change delivery, external owners, close and disconnect recovery.
 * [POS]: Embedded feature refresh browser cases. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { pausePageClock } from './browser-motion.mjs';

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
        if (f.emptyOutline) Object.assign(snap, { outlineItems: [], outlineStatus: 'ok' });
        if (f.foreign) snap.instanceId = 'external-host';
        if (f.label)
          snap.settings = { ...snap.settings, quickPrompts: [{ label: f.label, prompt: f.label }] };
        return snap;
      };
      window.__companionHostRequest = (raw) => {
        const { id, path, payload: p } = JSON.parse(raw);
        if (path !== '/features') return original(raw);
        const finish = (value) =>
          queueMicrotask(() => window.__companionDesktop.complete(id, value));
        if (p.op === 'state') {
          f.states++;
          f.checkedRevision = f.revision;
          if (f.bridgeDown) return finish({ error: '测试断线' });
          const reply = {
            features: structuredClone(entries),
            mainPlacement: 'sidebar',
            ...(f.appearance && { appearance: f.appearance }),
            layouts: {
              sidebar: {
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
          return finish({ snapshot: snapshot() });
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

export function embeddedRefreshCases({ mode, syncSettings }) {
  return [
    [
      'host zoom keeps the empty outline centered and adjacent sidebar content reachable',
      async (page) => {
        await setup(page, mode);
        const outline = page.locator('[data-feature="outline"]');
        const empty = outline.getByText('暂无可导航章节', { exact: true });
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
    ],
    [
      'embedded refresh rechecks foreign and legacy sources, closing owners and reconnection',
      async (page) => {
        await setup(page, mode);
        const label = (text) =>
          page.getByText(text, { exact: true }).first().waitFor({ timeout: 3000 });
        await page.evaluate(() => {
          refreshFixture.foreign = true;
          refreshFixture.label = '异宿主一';
        });
        await syncSettings(page, { quickPromptLabelOnly: true });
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
        });
        const offline = page.getByText('连接已断开，保留上次内容。', { exact: true });
        await offline.first().waitFor({ timeout: 4000 });
        await page.evaluate(() => {
          refreshFixture.offline = true;
          refreshFixture.bridgeDown = false;
        });
        await page.waitForFunction(() => refreshFixture.nullReads >= 2);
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
        await page.waitForFunction(
          () => refreshFixture.closedBy === 'prompts-fixture',
          {},
          { timeout: 2800 },
        );
        await page
          .locator('[data-feature="prompts"]')
          .waitFor({ state: 'detached', timeout: 2500 });
        await page.evaluate(() => {
          const e = refreshFixture.entries.find((e) => e.id === 'prompts');
          Object.assign(e, { open: true, owner: 'new-owner', reveal: 2 });
          refreshFixture.label = '新归属内容';
          refreshFixture.revision++;
        });
        await label('新归属内容');
        await page.waitForFunction(() =>
          refreshFixture.batches.at(-1).some((r) => r.owner === 'new-owner'),
        );
        await page.evaluate(() => {
          refreshFixture.entries.length = 0;
          clearInterval(refreshFixture.heartbeatTimer);
        });
        await page
          .locator('[data-palboo-features-root]')
          .first()
          .waitFor({ state: 'detached', timeout: 4500 });
      },
    ],
  ];
}
