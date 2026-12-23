/* [INPUT]: Authenticated native page, font source and lease. [OUTPUT]: One feature window after native standby approval, with authenticated delegation setup.
 * [POS]: Native entry, no business runtime. [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import { request as http, hostFontSource, consumeEntryToken } from '../settings/api';
import { startEdge } from './edge/main';
import { startDesktop } from './desktop/main.js';
import type { Request } from '../shared/features';
// api.ts consumes the token fragment but preserves feature/lease query parameters here.
const params = new URLSearchParams(location.hash.slice(1));
const id = params.get('feature') || new URLSearchParams(location.search).get('feature');
const owner = params.get('lease') || new URLSearchParams(location.search).get('lease') || '';
// Only this same-origin page can turn an explicit panel click into an authenticated install.
const request: Request = (input, signal) =>
  input.id === 'bots' && input.op === 'setup-plugin'
    ? http('agent-delegation/plugin', { panel: { owner: input.owner, setup: input.setup } }, signal)
    : http('features', input, signal);
if (
  params.get('surface') === 'edge' ||
  new URLSearchParams(location.search).get('surface') === 'edge'
)
  startEdge(request, hostFontSource);
else if (id === 'main') {
  const mount = () => startDesktop(request, owner, hostFontSource);
  if (!owner.startsWith('warm-')) mount();
  else if ('__palbooNativeStandby' in window && window.ipc) {
    // 隐藏的 WebKit 可能收到了 HTTP 响应却不执行后续回调。原生核准后直接唤醒此文档。
    consumeEntryToken();
    const page = crypto.getRandomValues(new Uint32Array(1))[0] + 1;
    window.addEventListener(`palboo-standby-approved-${page}`, mount, { once: true });
    window.ipc.postMessage(JSON.stringify({ kind: 'standby-loaded', page }));
  } else {
    // 旧窗口热更页面时仍用原来的接管协议。
    void request({ op: 'main-await', lease: owner }).then(mount, () =>
      window.ipc?.postMessage(JSON.stringify({ kind: 'close' })),
    );
  }
}
