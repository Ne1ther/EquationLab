import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMainModule, PPT_REGISTRY_PATH, treeInventory } from './installer.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const minimumMacOS = '14.0';
const xml = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const run = (binary, args) => execFileSync(binary, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4_000_000 });
const exists = (file) => fs.lstat(file).then(() => true, (error) => (error.code === 'ENOENT' ? false : Promise.reject(error)));

export async function validatePowerPointArtifactsDirectory(artifactsDirectory) {
  const root = await fs.realpath(artifactsDirectory);
  const bundle = path.join(root, 'EquationLabPptBridge.bundle');
  const addIn = path.join(root, 'EquationLabPowerPoint.ppam');
  const registry = path.join(bundle, 'Contents/Resources/EquationLab.reg');
  if (!await exists(bundle)) throw Error('缺少 EquationLabPptBridge.bundle 原生组件。');
  if (!await exists(addIn)) throw Error('缺少已编译的 EquationLabPowerPoint.ppam 加载项。');
  if (!await exists(registry)) throw Error('EquationLabPptBridge.bundle 缺少系统注册表文件 EquationLab.reg。');
  if ((await fs.lstat(addIn)).isSymbolicLink()) throw Error('EquationLabPowerPoint.ppam 不能是符号链接。');
  const bundleInventory = await treeInventory(bundle);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  return {
    root,
    bundle,
    addIn,
    registry,
    bundleSha256: bundleInventory.sha256,
    binarySha256: bundleInventory.files.find((f) => f.path === 'Contents/MacOS/EquationLabPptBridge')?.sha256 ?? null,
    registrySha256: bundleInventory.files.find((f) => f.path === 'Contents/Resources/EquationLab.reg')?.sha256 ?? null,
  };
}

export async function buildPowerPointPackage({
  app,
  artifacts,
  output,
  version,
  kind = 'install',
  signIdentity = process.env.EQUATIONLAB_INSTALLER_SIGN_IDENTITY,
} = {}) {
  if (!['install', 'remove'].includes(kind)) throw Error('Unknown PowerPoint package type.');
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw Error('Package version required.');
  const removing = kind === 'remove';
  const verifiedArtifacts = removing ? null : await validatePowerPointArtifactsDirectory(artifacts);
  const temporary = await fs.mkdtemp(path.join(tmpdir(), 'equationlab-ppt-pkg-'));
  try {
    const scripts = path.join(temporary, 'scripts');
    const resources = path.join(temporary, 'resources');
    await fs.mkdir(path.join(scripts, 'ppt-native-installer'), { recursive: true });
    await fs.mkdir(resources, { recursive: true });
    await fs.copyFile(path.join(source, 'ppt-native-installer', 'installer.mjs'), path.join(scripts, 'ppt-native-installer', 'installer.mjs'));
    await fs.copyFile(path.join(app, 'Contents/Resources/runtime/bin/node'), path.join(scripts, 'node'));
    await fs.chmod(path.join(scripts, 'node'), 0o755);
    run('/usr/bin/codesign', ['--verify', '--strict', path.join(scripts, 'node')]);
    if (verifiedArtifacts) {
      await fs.cp(verifiedArtifacts.root, path.join(scripts, 'artifacts'), {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
      });
    }

    const runner = `import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createPowerPointInstaller } from './ppt-native-installer/installer.mjs';

const run = (file, args, options = {}) => execFileSync(file, args, { encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'], ...options }).trim();
function consoleUser() {
  const username = run('/usr/bin/stat', ['-f', '%Su', '/dev/console']);
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(username) || ['root', 'loginwindow', '_mbsetupuser'].includes(username)) {
    throw Error('请登录 macOS 用户账户后重试。');
  }
  const plist = execFileSync('/usr/bin/dscl', ['-plist', '.', '-read', '/Users/' + username, 'NFSHomeDirectory']);
  const values = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], { input: plist, encoding: 'utf8' }));
  const home = values['dsAttrTypeStandard:NFSHomeDirectory']?.[0];
  if (!path.isAbsolute(home ?? '') || home === '/') throw Error('无法确认当前用户目录。');
  return { username, home };
}

const scriptDir = import.meta.dirname;
const nodeBin = path.join(scriptDir, 'node');
const installerScript = path.join(scriptDir, 'ppt-native-installer', 'installer.mjs');
const artifactDirectory = path.join(scriptDir, 'artifacts');
const removing = process.argv.includes('--remove');
const user = consoleUser();

const runAsUser = (payload) => {
  const out = run('/usr/bin/sudo', ['-u', user.username, '--', nodeBin, installerScript], {
    input: JSON.stringify(payload),
  });
  return JSON.parse(out);
};

const rootInstaller = createPowerPointInstaller({ homeDirectory: user.home });
if (removing) {
  const userRemoved = runAsUser({
    schema: 'equationlab.ppt-plugin-request.v1',
    action: 'uninstall',
    allowMissingUserComponents: true,
  });
  if (!userRemoved.ok) throw Error(userRemoved.error?.message || '未能移除 PowerPoint 用户插件组件。');
  await rootInstaller.removeRegistry({ schema: 'equationlab.ppt-plugin-request.v1' });
} else {
  const planned = runAsUser({
    schema: 'equationlab.ppt-plugin-request.v1',
    action: 'plan',
    artifactDirectory,
  });
  if (!planned.ok) throw Error(planned.error?.message || '无法生成 PowerPoint 插件安装计划。');
  if (planned.conflicts?.length) throw Error('PowerPoint Startup 目录存在同名冲突，未覆盖。');
  const installed = runAsUser({
    schema: 'equationlab.ppt-plugin-request.v1',
    action: 'install',
    artifactDirectory,
    approvedPlanDigest: planned.planDigest,
  });
  if (!installed.ok) throw Error(installed.error?.message || 'PowerPoint 用户插件组件安装失败。');
  await rootInstaller.installRegistry({
    schema: 'equationlab.ppt-plugin-request.v1',
    artifactDirectory,
  });
}
`;
    await fs.writeFile(path.join(scripts, 'ppt-pkg-commit.mjs'), runner, { mode: 0o644 });

    const preinstall = `#!/bin/sh
set -eu
if [ "$(/usr/bin/uname -m)" != arm64 ]; then echo 'Equation Lab 需要 Apple Silicon Mac。' >&2; exit 1; fi
if /usr/bin/pgrep -x 'Microsoft PowerPoint' >/dev/null; then echo '请先保存演示文稿并退出 Microsoft PowerPoint，然后重试。' >&2; exit 1; fi
`;
    const postinstall = `#!/bin/sh
set -eu
script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
"$script_directory/node" "$script_directory/ppt-pkg-commit.mjs"${removing ? ' --remove' : ''}
`;
    for (const [name, text] of [['preinstall', preinstall], ['postinstall', postinstall]]) {
      await fs.writeFile(path.join(scripts, name), text, { mode: 0o755 });
      run('/bin/sh', ['-n', path.join(scripts, name)]);
    }

    const component = path.join(temporary, 'component.pkg');
    const identifier = removing ? 'app.equationlab.ppt-plugin.remove' : 'app.equationlab.ppt-plugin';
    run('/usr/bin/pkgbuild', ['--nopayload', '--identifier', identifier, '--version', version, '--scripts', scripts, component]);

    const title = removing ? 'Equation Lab PowerPoint 插件卸载' : 'Equation Lab PowerPoint 插件（可选）';
    const welcome = removing
      ? `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>body{font:14px -apple-system;padding:16px;color:#252525;line-height:1.7}h1{font-size:22px}li{margin:8px 0}</style><h1>${title}</h1><p>将移除当前用户的 PowerPoint 启动加载项与桥接组件，并清理系统注册表文件：</p><ul><li><code>${xml(PPT_REGISTRY_PATH)}</code></li><li>保留 Equation Lab App、Word 插件和个人演示文稿。</li><li>请先保存演示文稿并完全退出 Microsoft PowerPoint。</li></ul></html>`
      : `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>body{font:14px -apple-system;padding:16px;color:#252525;line-height:1.7}h1{font-size:22px}li{margin:8px 0}</style><h1>${title}</h1><p><strong>此组件为可选扩展，默认不建议非必要用户安装。</strong>请确认以下权限与风险后再继续：</p><ul><li>将在当前用户 PowerPoint 启动目录放置加载项与桥接组件（EquationLabPowerPoint.ppam、EquationLabPptBridge.bundle）。</li><li>需要管理员权限向系统目录写入 <code>${xml(PPT_REGISTRY_PATH)}</code>，以支持在 PowerPoint 顶栏新建原生 MathType 公式。</li><li>会为 PowerPoint 注册 Equation.DSMT4 处理器，可能与本机已安装的 MathType / MathCapture 插件存在冲突。</li><li>请先保存演示文稿并完全退出 Microsoft PowerPoint。后续可随时通过 Equation Lab“Office 插件”中的“移除…”一并清理。</li></ul></html>`;
    const conclusion = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>body{font:15px -apple-system;padding:20px;line-height:1.7}</style><p>${removing ? 'PowerPoint 插件及系统注册表文件已移除。' : 'PowerPoint 插件及系统注册表 EquationLab.reg 已安装。重新打开 Microsoft PowerPoint 即可使用 Equation Lab 顶栏。'}</p></html>`;
    await fs.writeFile(path.join(resources, 'welcome.html'), welcome);
    await fs.writeFile(path.join(resources, 'conclusion.html'), conclusion);

    const distribution = path.join(temporary, 'Distribution.xml');
    const mustClose = `<pkg-ref id="${identifier}"><must-close><app id="com.microsoft.PowerPoint"/></must-close></pkg-ref>`;
    await fs.writeFile(distribution, `<?xml version="1.0" encoding="utf-8"?><installer-gui-script minSpecVersion="2"><title>${xml(title)}</title><welcome file="welcome.html" mime-type="text/html"/><conclusion file="conclusion.html" mime-type="text/html"/><options customize="never" require-scripts="true" hostArchitectures="arm64"/><domains enable_localSystem="true" enable_currentUserHome="false" enable_anywhere="false"/><allowed-os-versions><os-version min="${minimumMacOS}"/></allowed-os-versions><choices-outline><line choice="default"/></choices-outline><choice id="default" visible="false" title="${xml(title)}"><pkg-ref id="${identifier}"/></choice><pkg-ref id="${identifier}" version="${version}" onConclusion="none">component.pkg</pkg-ref>${mustClose}</installer-gui-script>`);

    const filename = removing ? 'EquationLab-PowerPoint-Uninstall.pkg' : 'EquationLab-PowerPoint-Plugin.pkg';
    const target = path.join(output, filename);
    await fs.mkdir(output, { recursive: true });
    try {
      await fs.lstat(target);
      throw Error('Refusing to overwrite frozen package: ' + target);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    run('/usr/bin/productbuild', ['--distribution', distribution, '--package-path', temporary, '--resources', resources, ...(signIdentity ? ['--sign', signIdentity] : []), target]);
    return {
      file: filename,
      kind,
      defaultInstall: false,
      optInOnly: true,
      registryPath: PPT_REGISTRY_PATH,
      signed: !!signIdentity,
    };
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url)) {
  try {
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 20_000) throw Error('Package request too large.');
    }
    const request = JSON.parse(input);
    const result = await buildPowerPointPackage({ ...request, signIdentity: undefined });
    process.stdout.write(JSON.stringify({ ok: true, ...result }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: error.message }));
    process.exitCode = 1;
  }
}
