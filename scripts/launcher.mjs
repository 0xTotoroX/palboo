/*
 * [INPUT]: 目标 App、暂存目录、ui/icon.png 和 macOS 的 sips/iconutil。
 * [OUTPUT]: installIcon 为 App 生成多尺寸 ICNS 图标，每个像素尺寸只缩放一次。
 * [POS]: 完整 App 构建器与独立原生验收共用的图标生成步骤。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

function run(program, args) {
  const result = spawnSync(program, args, { encoding: 'utf8' });
  if (result.error || result.status !== 0)
    throw new Error(result.error?.message || result.stderr || `${program} 执行失败`);
}

export function installIcon(app, staging) {
  const source = join(import.meta.dirname, '../ui/icon.png');
  const iconset = join(staging, 'Palboo.iconset');
  mkdirSync(iconset);
  const rendered = new Map();
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      const file = join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`);
      const previous = rendered.get(pixels);
      if (previous) {
        copyFileSync(previous, file);
      } else {
        run('/usr/bin/sips', ['-z', pixels, pixels, source, '--out', file]);
        rendered.set(pixels, file);
      }
    }
  }
  run('/usr/bin/iconutil', [
    '-c',
    'icns',
    iconset,
    '-o',
    join(app, 'Contents/Resources/palboo.icns'),
  ]);
  rmSync(join(app, 'Contents/Resources/applet.icns'), { force: true });
}
