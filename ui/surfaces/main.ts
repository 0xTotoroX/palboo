/* [INPUT]: Authenticated native page, font source and lease. [OUTPUT]: One feature window after standby promotion, with authenticated delegation setup.
 * [POS]: Native entry, no business runtime. [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import { request as http, hostFontSource } from '../settings/api';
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
  // 预加载只到静态资源。后台接管这个进程并收到草稿后才允许挂载工作台。
  if (owner.startsWith('warm-'))
    void request({ op: 'main-await', lease: owner }).then(
      () => startDesktop(request, owner, hostFontSource),
      () => window.ipc?.postMessage(JSON.stringify({ kind: 'close' })),
    );
  else startDesktop(request, owner, hostFontSource);
}
