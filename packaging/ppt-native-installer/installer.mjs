import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PPT_REGISTRY_PATH = '/Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/EquationLab.reg';
const CLSID = '0002CE03-0000-0000-C000-000000000046';

const digest = (b) => createHash('sha256').update(b).digest('hex');
const exists = (p) => fs.lstat(p).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });

function fail(code, message, details) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  throw error;
}

export function isMainModule(metaUrl, script = process.argv[1]) {
  try { return !!script && realpathSync(script) === fileURLToPath(metaUrl); }
  catch { return false; }
}

async function noSymlinkAncestors(file) {
  let current = path.resolve(file);
  while (current !== path.dirname(current)) {
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) {
        fail('SYMLINK_TARGET', '安装路径包含符号链接，请选择真实的 PowerPoint Startup 文件夹。', { path: current });
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    current = path.dirname(current);
  }
}

export async function treeInventory(directory) {
  const files = [];
  async function walk(current) {
    for (const entry of (await fs.readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      const stat = await fs.lstat(full);
      if (entry.isSymbolicLink()) fail('ARTIFACT_SYMLINK', '原生组件中不允许符号链接。', { path: full });
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push({ path: path.relative(directory, full), mode: stat.mode & 0o777, sha256: digest(await fs.readFile(full)) });
      else fail('ARTIFACT_SPECIAL_FILE', '原生组件包含不支持的文件类型。');
    }
  }
  await walk(directory);
  return { sha256: digest(JSON.stringify(files)), files };
}

async function objectHash(file) {
  if (!await exists(file)) return null;
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink()) fail('SYMLINK_TARGET', '同名安装目标是符号链接，未覆盖。', { path: file });
  return stat.isDirectory() ? (await treeInventory(file)).sha256 : digest(await fs.readFile(file));
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function atomicBytes(file, bytes) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const stage = `${file}.${randomUUID()}.new`;
  await fs.writeFile(stage, bytes, { mode: 0o600, flag: 'wx' });
  await fs.rename(stage, file);
}

async function atomicJson(file, value) {
  return atomicBytes(file, Buffer.from(JSON.stringify(value, null, 2) + '\n'));
}

export async function detectPowerPointStartup(home, mapped = (p) => p) {
  const base = path.join(home, 'Library/Group Containers/UBF8T346G9.Office');
  const layouts = [
    'User Content.localized/Startup.localized/PowerPoint',
    'User Content.localized/Startup/PowerPoint',
    'User Content/Startup.localized/PowerPoint',
    'User Content/Startup/PowerPoint',
  ];
  let chosen = path.join(base, layouts[0]);
  let found = false;
  for (const suffix of layouts) {
    const candidate = path.join(base, suffix);
    if (await exists(candidate)) {
      chosen = candidate;
      found = true;
      break;
    }
  }
  const registryPath = mapped(PPT_REGISTRY_PATH);
  let registryInstalled = false;
  let registrySha256 = null;
  if (await exists(registryPath)) {
    const stat = await fs.lstat(registryPath);
    if (stat.isFile() && !stat.isSymbolicLink()) {
      registryInstalled = true;
      registrySha256 = digest(await fs.readFile(registryPath));
    }
  }
  return {
    directory: chosen,
    exists: found,
    registryPath: PPT_REGISTRY_PATH,
    registryInstalled,
    registrySha256,
  };
}

function productionPptProcesses() {
  const result = execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' });
  return result.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line);
    return m && path.basename(m[2]) === 'Microsoft PowerPoint' ? [{ pid: Number(m[1]) }] : [];
  });
}

async function readPptArtifacts(directory, verifySignature = (bundle) => execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' })) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
    fail('UNRELEASED_ARTIFACTS', '缺少 PowerPoint 原生插件组件目录。');
  }
  const root = await fs.realpath(directory);
  const bundle = path.join(root, 'EquationLabPptBridge.bundle');
  const addIn = path.join(root, 'EquationLabPowerPoint.ppam');
  const registry = path.join(bundle, 'Contents/Resources/EquationLab.reg');
  if (!await exists(bundle)) fail('UNRELEASED_ARTIFACTS', '缺少 EquationLabPptBridge.bundle 原生组件。');
  if (!await exists(addIn)) fail('ADDIN_NOT_COMPILED', '尚未找到已编译的 EquationLabPowerPoint.ppam 加载项。请先在 PowerPoint 中完成一次性 VBA 打包。');
  await noSymlinkAncestors(bundle);
  await noSymlinkAncestors(addIn);
  const bundleInventory = await treeInventory(bundle);
  const binarySha256 = bundleInventory.files.find((f) => f.path === 'Contents/MacOS/EquationLabPptBridge')?.sha256;
  if (!binarySha256) fail('ARTIFACT_CHANGED', 'PowerPoint 原生组件主程序缺失。');
  const addInSha256 = digest(await fs.readFile(addIn));
  const registrySha256 = (await exists(registry)) ? digest(await fs.readFile(registry)) : null;
  await verifySignature(bundle);
  return {
    root,
    bundle,
    addIn,
    registry: registrySha256 ? registry : null,
    bundleSha256: bundleInventory.sha256,
    binarySha256,
    addInSha256,
    registrySha256,
    version: '0.1.0',
  };
}

export function createPowerPointInstaller({
  sandboxRoot,
  homeDirectory = homedir(),
  pptProcesses = productionPptProcesses,
  verifySignature,
  fault = async () => {},
} = {}) {
  if (sandboxRoot && (!realpathSync(sandboxRoot).startsWith(realpathSync(tmpdir()) + path.sep) || !path.basename(sandboxRoot).startsWith('equationlab-ppt-installer-test-'))) {
    fail('INVALID_TEST_ROOT', '测试仅允许本任务专属临时目录。');
  }
  const mapped = (file) => (sandboxRoot ? path.join(sandboxRoot, file.replace(/^\//, '')) : file);
  const stateDirectory = path.join(homeDirectory, 'Library/Application Support/Equation Lab/ppt-native');
  const statePath = path.join(stateDirectory, 'current.json');

  async function resolveContext(request, needsArtifacts = true) {
    if (request?.schema !== 'equationlab.ppt-plugin-request.v1') {
      fail('INVALID_REQUEST', 'PowerPoint 插件请求无效。');
    }
    if (!sandboxRoot && process.platform !== 'darwin') {
      fail('UNSUPPORTED_PLATFORM', '原生 PowerPoint 插件仅适用于 macOS。');
    }
    const artifacts = needsArtifacts ? await readPptArtifacts(request.artifactDirectory, verifySignature) : null;
    await noSymlinkAncestors(stateDirectory);
    const state = (await exists(statePath)) ? await readJson(statePath) : null;
    if (state && state.schema !== 'equationlab.ppt-native-installation.v1') {
      fail('INVALID_INSTALLATION_STATE', '已有 PowerPoint 插件安装记录无效，未修改。');
    }
    const detected = await detectPowerPointStartup(homeDirectory, mapped);
    const startup = path.resolve(request.startupDirectory ?? state?.startupDirectory ?? detected.directory);
    await noSymlinkAncestors(startup);
    return { artifacts, state, startup, detected };
  }

  async function detect(request) {
    if (request?.schema !== 'equationlab.ppt-plugin-request.v1') fail('INVALID_REQUEST', 'PowerPoint 插件请求无效。');
    const detected = await detectPowerPointStartup(homeDirectory, mapped);
    return { ok: true, phase: 'detected', ...detected, pptProcesses: await pptProcesses() };
  }

  async function plan(request) {
    const c = await resolveContext(request, true);
    const targets = [
      { path: path.join(c.startup, 'EquationLabPptBridge.bundle'), source: c.artifacts.bundle, sha256: c.artifacts.bundleSha256, role: 'native-bundle' },
      { path: path.join(c.startup, 'EquationLabPowerPoint.ppam'), source: c.artifacts.addIn, sha256: c.artifacts.addInSha256, role: 'startup-addin' },
    ];
    const conflicts = [];
    const warnings = [];
    for (const target of targets) {
      const actual = await objectHash(target.path);
      const previous = c.state?.installedFiles?.find((f) => f.path === target.path);
      target.beforeSha256 = actual;
      if (actual && (!previous || previous.sha256 !== actual || !c.state?.installed)) {
        conflicts.push({ code: previous ? 'OWNED_FILE_CHANGED' : 'UNOWNED_CONFLICT', path: target.path });
      }
    }
    if (await exists(c.startup)) {
      for (const name of await fs.readdir(c.startup)) {
        if (/^(mathtype|mathcapture).*\.(ppam|bundle)$/i.test(name)) {
          warnings.push({ code: 'OTHER_EQUATION_ADDIN', path: path.join(c.startup, name), action: 'left-unchanged' });
        }
      }
    }
    const registryNeedsInstall = !!c.artifacts.registry && c.detected.registrySha256 !== c.artifacts.registrySha256;
    if (!c.detected.registryInstalled) {
      warnings.push({
        code: 'REGISTRY_FILE_MISSING',
        path: PPT_REGISTRY_PATH,
        action: 'required-for-new-insertions',
      });
    } else if (registryNeedsInstall) {
      warnings.push({
        code: 'REGISTRY_FILE_OUTDATED',
        path: PPT_REGISTRY_PATH,
        action: 'update-recommended-for-new-insertions',
      });
    }
    const stateSha256 = (await exists(statePath)) ? digest(await fs.readFile(statePath)) : null;
    const summary = {
      startupDirectory: c.startup,
      nativeVersion: c.artifacts.version,
      stateSha256,
      targets: targets.map(({ source, ...rest }) => rest),
    };
    return {
      ok: true,
      phase: 'planned',
      planDigest: digest(JSON.stringify(summary)),
      ...summary,
      registryInstalled: c.detected.registryInstalled,
      registrySha256: c.detected.registrySha256,
      expectedRegistrySha256: c.artifacts.registrySha256,
      registryNeedsInstall,
      registryPath: PPT_REGISTRY_PATH,
      pptProcesses: await pptProcesses(),
      conflicts,
      warnings,
      restartPowerPointRequired: true,
    };
  }

  async function transaction(request, operation) {
    const c = await resolveContext(request, operation === 'install');
    const fresh = operation === 'install' ? await plan(request) : null;
    if (fresh && request.approvedPlanDigest !== fresh.planDigest) {
      fail('PLAN_CHANGED', '组件或目标文件已变化，请刷新安装计划后重试。');
    }
    if (fresh?.conflicts.length) {
      fail(fresh.conflicts[0].code, 'PowerPoint Startup 文件夹存在同名冲突，现有文件未修改。', fresh.conflicts);
    }
    if (operation === 'uninstall' && !c.state?.installed && request.allowMissingUserComponents === true) {
      const runningNow = await pptProcesses();
      if (runningNow.length) {
        fail('PPT_RUNNING', '请先保存演示文稿并完全退出 Microsoft PowerPoint，再重试。安装器不会强制关闭 PowerPoint。', runningNow);
      }
      return {
        ok: true,
        phase: 'removed',
        userComponentsRemoved: false,
        installedFiles: [],
        registryInstalled: c.detected.registryInstalled,
        registrySha256: c.detected.registrySha256,
        registryPath: PPT_REGISTRY_PATH,
        restartPowerPointRequired: false,
      };
    }
    const running = await pptProcesses();
    if (running.length) {
      fail('PPT_RUNNING', '请先保存演示文稿并完全退出 Microsoft PowerPoint，再重试。安装器不会强制关闭 PowerPoint。', running);
    }
    await fs.mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    const lock = path.join(stateDirectory, 'lock');
    try { await fs.mkdir(lock, { mode: 0o700 }); }
    catch (e) { if (e.code === 'EEXIST') fail('INSTALLER_BUSY', '另一个 PowerPoint 插件安装操作正在进行。'); throw e; }

    const id = randomUUID();
    const installedAt = new Date().toISOString();
    const txDir = path.join(stateDirectory, 'transactions', id);
    let journal;
    let committed = false;
    let oldStateBytes = null;
    try {
      await fs.mkdir(txDir, { recursive: true, mode: 0o700 });
      oldStateBytes = (await exists(statePath)) ? await fs.readFile(statePath) : null;
      let targets;
      if (operation === 'install') {
        targets = [
          { path: path.join(c.startup, 'EquationLabPptBridge.bundle'), source: c.artifacts.bundle, sha256: c.artifacts.bundleSha256, role: 'native-bundle' },
          { path: path.join(c.startup, 'EquationLabPowerPoint.ppam'), source: c.artifacts.addIn, sha256: c.artifacts.addInSha256, role: 'startup-addin' },
        ];
      } else {
        if (!c.state?.installed) fail('NOT_INSTALLED', '尚未安装 Equation Lab 的 PowerPoint 插件。');
        targets = c.state.installedFiles.map((f) => ({ ...f, source: null, sha256: null }));
      }
      journal = { schema: 'equationlab.ppt-native-transaction.v1', id, operation, phase: 'preparing', startedAt: installedAt, startupDirectory: c.startup, targets: [] };
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        await noSymlinkAncestors(target.path);
        const actual = await objectHash(target.path);
        const owned = c.state?.installedFiles?.find((f) => f.path === target.path);
        if (actual && (!c.state?.installed || !owned || owned.sha256 !== actual)) {
          fail('OWNED_FILE_CHANGED', '目标文件已被外部修改，未覆盖或删除。', { path: target.path });
        }
        const backup = path.join(txDir, `backup-${i}`);
        const stage = `${target.path}.${id}.new`;
        const retained = `${target.path}.${id}.previous`;
        journal.targets.push({ ...target, beforeSha256: actual, backup, stage, retained, movedPrevious: false, placedNew: false });
        await atomicJson(path.join(txDir, 'journal.json'), journal);
        if (actual) {
          await fs.cp(target.path, backup, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
          if ((await objectHash(backup)) !== actual) fail('BACKUP_FAILED', '安装前备份校验失败。');
        }
        await fs.mkdir(path.dirname(target.path), { recursive: true });
        if (target.source) {
          await fs.cp(target.source, stage, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
          if ((await objectHash(stage)) !== target.sha256) fail('STAGE_FAILED', '暂存组件校验失败。');
        }
      }
      journal.phase = 'prepared';
      await atomicJson(path.join(txDir, 'journal.json'), journal);
      await fault('prepared', journal);
      if ((await pptProcesses()).length) fail('PPT_RUNNING', 'PowerPoint 已启动，安装未提交。请先退出 PowerPoint 后重试。');
      for (const target of journal.targets) {
        await noSymlinkAncestors(target.path);
        if ((await objectHash(target.path)) !== target.beforeSha256) fail('PLAN_CHANGED', '安装目标在提交前变化，未覆盖。');
        if (target.beforeSha256) {
          await fs.rename(target.path, target.retained);
          target.movedPrevious = true;
        }
        if (target.source) {
          await fs.rename(target.stage, target.path);
          target.placedNew = true;
        }
        journal.phase = 'committing';
        await atomicJson(path.join(txDir, 'journal.json'), journal);
        await fault('target-committed', journal);
      }
      const next = {
        schema: 'equationlab.ppt-native-installation.v1',
        installed: operation === 'install',
        installId: id,
        installedAt,
        nativeVersion: c.artifacts?.version ?? c.state.nativeVersion,
        nativeBinarySha256: c.artifacts?.binarySha256 ?? c.state.nativeBinarySha256,
        startupDirectory: c.startup,
        installedFiles: operation === 'install'
          ? targets.map(({ source, ...rest }) => ({ ...rest, owner: 'Equation Lab', version: c.artifacts.version }))
          : [],
        lastTransaction: id,
      };
      await atomicJson(statePath, next);
      journal.phase = 'committed';
      await atomicJson(path.join(txDir, 'journal.json'), journal);
      committed = true;
      for (const target of journal.targets) {
        if (target.movedPrevious) await fs.rm(target.retained, { recursive: true });
      }
      const registryNeedsInstall = operation === 'install'
        ? (!!c.artifacts?.registry && c.detected.registrySha256 !== c.artifacts.registrySha256)
        : false;
      return {
        ok: true,
        phase: operation === 'uninstall' ? 'removed' : 'awaiting-ppt-restart',
        installId: id,
        userComponentsRemoved: operation === 'uninstall',
        installedFiles: next.installedFiles,
        registryInstalled: c.detected.registryInstalled,
        registrySha256: c.detected.registrySha256,
        expectedRegistrySha256: c.artifacts?.registrySha256 ?? null,
        registryNeedsInstall,
        registryPath: PPT_REGISTRY_PATH,
        restartPowerPointRequired: true,
      };
    } catch (error) {
      if (journal && !committed) {
        for (const target of [...journal.targets].reverse()) {
          try {
            if (target.placedNew && (await objectHash(target.path)) === target.sha256) {
              await fs.rm(target.path, { recursive: true });
            }
            if (target.movedPrevious && (await exists(target.retained))) {
              await fs.rename(target.retained, target.path);
            }
            if (await exists(target.stage)) await fs.rm(target.stage, { recursive: true });
          } catch {}
        }
        if (oldStateBytes !== null) await atomicBytes(statePath, oldStateBytes);
        else if (await exists(statePath)) await fs.unlink(statePath);
        journal.phase = 'rolled-back';
        journal.error = { code: error.code ?? 'INSTALL_FAILED', message: error.message };
        await atomicJson(path.join(txDir, 'journal.json'), journal);
      }
      throw error;
    } finally {
      await fs.rm(lock, { recursive: true, force: true });
    }
  }

  async function verify(request) {
    const c = await resolveContext(request, false);
    if (!c.state?.installed) {
      return {
        ok: true,
        phase: 'not-installed',
        registryInstalled: c.detected.registryInstalled,
        registryPath: PPT_REGISTRY_PATH,
        restartPowerPointRequired: false,
        nativeRegistrationVerified: false,
      };
    }
    for (const file of c.state.installedFiles) {
      if ((await objectHash(file.path)) !== file.sha256) {
        fail('INSTALLED_FILE_CHANGED', '已安装的 PowerPoint 插件文件与记录不一致，请重新安装。', { path: file.path });
      }
    }
    const receiptPath = path.join(homeDirectory, 'Library/Group Containers/UBF8T346G9.Office/EquationLabPpt/startup-receipt.json');
    if (!await exists(receiptPath)) {
      return {
        ok: true,
        phase: 'awaiting-ppt-restart',
        installedFiles: c.state.installedFiles,
        registryInstalled: c.detected.registryInstalled,
        registryPath: PPT_REGISTRY_PATH,
        restartPowerPointRequired: true,
        nativeRegistrationVerified: false,
      };
    }
    const receipt = await readJson(receiptPath);
    const running = await pptProcesses();
    const baseValid = receipt.schema === 'equationlab.ppt-native-startup-receipt.v1' &&
      receipt.helperSha256 === c.state.nativeBinarySha256 &&
      receipt.registrationResult === 0 &&
      (receipt.registrationState === 1 || receipt.registrationState === 2) &&
      running.some((p) => p.pid === receipt.pptPID) &&
      Date.parse(receipt.timestamp) >= Date.parse(c.state.installedAt) &&
      receipt.registeredCLSIDs?.includes(CLSID);

    if (!baseValid) {
      return {
        ok: true,
        phase: 'awaiting-ppt-restart',
        installedFiles: c.state.installedFiles,
        registryInstalled: c.detected.registryInstalled,
        registryPath: PPT_REGISTRY_PATH,
        restartPowerPointRequired: true,
        nativeRegistrationVerified: false,
      };
    }
    const fullReady = receipt.registrationState === 1 && c.detected.registryInstalled;
    return {
      ok: true,
      phase: fullReady ? 'native-registered' : 'native-registered-edit-only',
      installedFiles: c.state.installedFiles,
      registryInstalled: c.detected.registryInstalled,
      registryPath: PPT_REGISTRY_PATH,
      restartPowerPointRequired: false,
      nativeRegistrationVerified: true,
      canInsertNewEquations: fullReady,
      receipt: {
        path: receiptPath,
        pptPID: receipt.pptPID,
        registrationState: receipt.registrationState,
        timestamp: receipt.timestamp,
      },
    };
  }

  async function installRegistry(request) {
    if (request?.schema !== 'equationlab.ppt-plugin-request.v1') {
      fail('INVALID_REQUEST', 'PowerPoint 插件请求无效。');
    }
    if (!sandboxRoot && process.platform !== 'darwin') {
      fail('UNSUPPORTED_PLATFORM', '原生 PowerPoint 插件仅适用于 macOS。');
    }
    const artifacts = await readPptArtifacts(request.artifactDirectory, verifySignature);
    if (!artifacts.registry || !artifacts.registrySha256) {
      fail('UNRELEASED_ARTIFACTS', '原生组件缺少系统注册表文件 EquationLab.reg。');
    }
    const running = await pptProcesses();
    if (running.length) {
      fail('PPT_RUNNING', '请先保存演示文稿并完全退出 Microsoft PowerPoint，再重试。安装器不会强制关闭 PowerPoint。', running);
    }
    const target = mapped(PPT_REGISTRY_PATH);
    await noSymlinkAncestors(target);
    if (await exists(target)) {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        fail('SYMLINK_TARGET', '系统注册表目标不是普通文件，未覆盖。', { path: target });
      }
      const existingSha = digest(await fs.readFile(target));
      if (existingSha === artifacts.registrySha256) {
        await fs.chmod(target, 0o644).catch(() => {});
        return {
          ok: true,
          phase: 'registry-installed',
          unchanged: true,
          registryInstalled: true,
          registrySha256: existingSha,
          registryPath: PPT_REGISTRY_PATH,
        };
      }
    }
    const parent = path.dirname(target);
    await fs.mkdir(parent, { recursive: true, mode: 0o755 });
    await noSymlinkAncestors(target);
    const bytes = await fs.readFile(artifacts.registry);
    if (digest(bytes) !== artifacts.registrySha256) {
      fail('ARTIFACT_CHANGED', 'EquationLab.reg 在安装期间发生变化，未写入。');
    }
    const stage = `${target}.${randomUUID()}.new`;
    try {
      await fs.writeFile(stage, bytes, { mode: 0o644, flag: 'wx' });
      if (digest(await fs.readFile(stage)) !== artifacts.registrySha256) {
        fail('STAGE_FAILED', 'EquationLab.reg 暂存校验失败。');
      }
      if (!sandboxRoot && process.geteuid() === 0) {
        await fs.chown(stage, 0, 0);
      }
      await fs.rename(stage, target);
      await fs.chmod(target, 0o644);
    } catch (error) {
      await fs.rm(stage, { force: true }).catch(() => {});
      throw error;
    }
    return {
      ok: true,
      phase: 'registry-installed',
      unchanged: false,
      registryInstalled: true,
      registrySha256: artifacts.registrySha256,
      registryPath: PPT_REGISTRY_PATH,
    };
  }

  async function removeRegistry(request) {
    if (request?.schema !== 'equationlab.ppt-plugin-request.v1') {
      fail('INVALID_REQUEST', 'PowerPoint 插件请求无效。');
    }
    if (!sandboxRoot && process.platform !== 'darwin') {
      fail('UNSUPPORTED_PLATFORM', '原生 PowerPoint 插件仅适用于 macOS。');
    }
    const running = await pptProcesses();
    if (running.length) {
      fail('PPT_RUNNING', '请先保存演示文稿并完全退出 Microsoft PowerPoint，再重试。安装器不会强制关闭 PowerPoint。', running);
    }
    const target = mapped(PPT_REGISTRY_PATH);
    await noSymlinkAncestors(path.dirname(target));
    if (!await exists(target)) {
      return {
        ok: true,
        phase: 'registry-removed',
        removed: false,
        registryInstalled: false,
        registryPath: PPT_REGISTRY_PATH,
      };
    }
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      fail('SYMLINK_TARGET', '系统注册表目标不是普通文件，未删除。', { path: target });
    }
    await fs.unlink(target);
    return {
      ok: true,
      phase: 'registry-removed',
      removed: true,
      registryInstalled: false,
      registryPath: PPT_REGISTRY_PATH,
    };
  }

  return {
    detect,
    plan,
    install: (req) => transaction(req, 'install'),
    uninstall: (req) => transaction(req, 'uninstall'),
    installRegistry,
    removeRegistry,
    verify,
  };
}

export function errorResponse(error) {
  const denied = ['EACCES', 'EPERM'].includes(error.code);
  return {
    ok: false,
    phase: 'failed',
    error: {
      code: denied ? 'PPT_STARTUP_ACCESS_DENIED' : (error.code ?? 'INSTALL_FAILED'),
      message: denied
        ? 'macOS 尚未允许访问目标文件夹，请授予权限后重试。'
        : error.message,
      ...(error.details ? { details: error.details } : {}),
    },
    restartPowerPointRequired: false,
  };
}

if (isMainModule(import.meta.url)) {
  try {
    const argv = process.argv.slice(2);
    const installer = createPowerPointInstaller();
    let request;
    if (argv.includes('--install-registry')) {
      const idx = argv.indexOf('--install-registry');
      const artifactDirectory = argv[idx + 1];
      request = {
        schema: 'equationlab.ppt-plugin-request.v1',
        action: 'install-registry',
        artifactDirectory,
      };
    } else if (argv.includes('--remove-registry')) {
      request = {
        schema: 'equationlab.ppt-plugin-request.v1',
        action: 'remove-registry',
      };
    } else {
      let text = '';
      for await (const chunk of process.stdin) {
        text += chunk;
        if (text.length > 1_048_576) fail('REQUEST_TOO_LARGE', '安装请求过大。');
      }
      request = JSON.parse(text);
    }
    const handlers = {
      detect: () => installer.detect(request),
      plan: () => installer.plan(request),
      install: () => installer.install(request),
      uninstall: () => installer.uninstall(request),
      'install-registry': () => installer.installRegistry(request),
      'remove-registry': () => installer.removeRegistry(request),
      verify: () => installer.verify(request),
    };
    const handler = handlers[request.action];
    if (!handler) {
      fail('INVALID_ACTION', '未知的 PowerPoint 插件操作。');
    }
    process.stdout.write(JSON.stringify(await handler()) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify(errorResponse(error)) + '\n');
    process.exitCode = 1;
  }
}
