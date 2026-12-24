/* [INPUT]: Isolated directory, verified binary and the production Swift launcher/icon builder.
 * [OUTPUT]: A self-contained synthetic App and a worktree-local geometry probe keyed by source, compiler and SDK.
 * [POS]: Test-only bundle; never installs or changes the user's Dock preferences.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { installIcon } from '../scripts/launcher.mjs';

// Only the probe executable is shared. Every process, PID filter, fixture and report is per run.
export function nativeGeometryProbe() {
  const source = resolve(import.meta.dirname, 'native-probe.swift');
  const compiler = execFileSync('swiftc', ['-print-target-info']);
  const sdk = execFileSync('xcrun', ['--show-sdk-build-version']);
  const key = createHash('sha256')
    .update(readFileSync(source))
    .update(compiler)
    .update(sdk)
    .update(
      JSON.stringify([
        process.env.SDKROOT,
        process.env.DEVELOPER_DIR,
        process.env.MACOSX_DEPLOYMENT_TARGET,
      ]),
    )
    .digest('hex');
  const cache = resolve(import.meta.dirname, '../target/native-probes');
  const binary = join(cache, key);
  if (!existsSync(binary)) {
    mkdirSync(cache, { recursive: true });
    const stage = mkdtempSync(join(cache, 'compile-'));
    try {
      const built = join(stage, 'probe');
      execFileSync('swiftc', [source, '-o', built]);
      renameSync(built, binary);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  return binary;
}

export function nativeApp(directory, binary) {
  const app = join(directory, 'Palboo.app');
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  mkdirSync(join(app, 'Contents/Resources'));
  execFileSync('xcrun', [
    'swiftc',
    resolve(import.meta.dirname, '../scripts/lifecycle-notice.swift'),
    resolve(import.meta.dirname, '../scripts/workbench-menu.swift'),
    resolve(import.meta.dirname, '../scripts/app-launcher.swift'),
    '-o',
    join(app, 'Contents/MacOS/PalbooLauncher'),
  ]);
  writeFileSync(
    join(app, 'Contents/Info.plist'),
    `<?xml version="1.0"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.palboo.launcher</string>
<key>CFBundleName</key><string>Palboo</string>
<key>CFBundleExecutable</key><string>PalbooLauncher</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>palboo.icns</string>
<key>PalbooWindowHostVersion</key><integer>1</integer>
<key>PalbooWorkbenchMenuVersion</key><integer>1</integer>
<key>PalbooRestartPromptVersion</key><integer>1</integer>
<key>LSUIElement</key><true/></dict></plist>`,
  );
  installIcon(app, directory);
  // 合成 App 自带已核验的程序，不跨入真实源码目录读取可执行文件。
  copyFileSync(binary, join(app, 'Contents/MacOS/palboo'));
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'pipe' });
  return app;
}
