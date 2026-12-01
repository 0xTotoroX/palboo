/* [INPUT]: 临时 Dev 子进程的 --cdp 地址与 Node 内置 HTTP/WebSocket 诊断事件。
 * [OUTPUT]: 启动失败时的握手阶段、HTTP 状态及错误类型，不读取消息正文、请求头或令牌。
 * [POS]: 仅由首次 Dev 启动夹具预加载，不改变请求、超时或错误处理。
 * [PROTOCOL]: 变更时检查 tests/AGENTS.md。 */
import { channel } from 'node:diagnostics_channel';
import { writeSync } from 'node:fs';

const endpoint = process.argv[process.argv.indexOf('--cdp') + 1];
const directorySockets = new WeakSet();
const events = [];
function note(stage) {
  if (events.length === 16) events.shift();
  events.push(stage);
}
function kind(request) {
  if (String(request.origin) !== endpoint) return;
  if (request.path === '/json/list') return 'list';
  if (request.upgrade === 'websocket') return 'upgrade';
}
channel('undici:client:sendHeaders').subscribe(({ request, socket }) => {
  const stage = kind(request);
  if (stage === 'list') directorySockets.add(socket);
  if (stage)
    note(
      stage === 'upgrade' && directorySockets.has(socket)
        ? 'send upgrade on list socket'
        : 'send ' + stage,
    );
});
channel('undici:request:headers').subscribe(({ request, response }) => {
  const stage = kind(request);
  if (stage) note(stage + ' HTTP ' + response.statusCode);
});
channel('undici:request:error').subscribe(({ request, error }) => {
  const stage = kind(request);
  if (stage) note(stage + ' ' + error.name + (error.code ? ' ' + error.code : ''));
});
channel('undici:websocket:close').subscribe(({ websocket, code }) => {
  if (websocket?.url?.startsWith(endpoint.replace('http:', 'ws:') + '/')) note('close ' + code);
});
process.on('exit', (code) => {
  if (code) writeSync(2, 'Fixture CDP client: ' + JSON.stringify(events) + '\n');
});
