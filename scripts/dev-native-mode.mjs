// [INPUT]: 统一 App 的私有运行模式请求，已登记的本地开发来源。
// [OUTPUT]: 通过原生桌面开发入口执行模式交接，写回原约定的结果文件。
// [POS]: 新版 App 选择的开发适配入口，旧源码缺少此入口时无法触发启动。
// [PROTOCOL]: 变更时同步后端模式交接与隔离测试。
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { developmentSettingsUrl } from './dev-launcher.mjs';
import { developmentAction } from './app-mode.mjs';

const file = process.argv[2];
try {
  const { action, connection } = JSON.parse(readFileSync(file, 'utf8'));
  const source = resolve(import.meta.dirname, '..');
  if (action === 'status') developmentSettingsUrl(source);
  const result = await developmentAction(source, action, connection);
  writeFileSync(file + '.result', JSON.stringify(result), { mode: 0o600 });
} catch (error) {
  writeFileSync(file + '.result', JSON.stringify({ error: error.message }), { mode: 0o600 });
  process.exitCode = 1;
}
