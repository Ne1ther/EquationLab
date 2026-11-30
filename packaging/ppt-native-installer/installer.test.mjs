import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createPowerPointInstaller, PPT_REGISTRY_PATH } from './installer.mjs';
import { validatePowerPointArtifactsDirectory } from './build-ppt-pkg.mjs';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function makeFixture() {
  const sandboxRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'equationlab-ppt-installer-test-')));
  const homeDirectory = path.join(sandboxRoot, 'home');
  const artifactDirectory = path.join(sandboxRoot, 'artifacts');
  const bundleDir = path.join(artifactDirectory, 'EquationLabPptBridge.bundle');
  await fs.mkdir(path.join(bundleDir, 'Contents/MacOS'), { recursive: true });
  await fs.mkdir(path.join(bundleDir, 'Contents/Resources'), { recursive: true });
  const binaryBytes = Buffer.from('fake-arm64-macho-binary');
  await fs.writeFile(path.join(bundleDir, 'Contents/MacOS/EquationLabPptBridge'), binaryBytes);
  await fs.writeFile(path.join(bundleDir, 'Contents/Info.plist'), '<plist/>');
  await fs.writeFile(path.join(bundleDir, 'Contents/Resources/EquationLab.reg'), 'fake-reg');
  await fs.writeFile(path.join(artifactDirectory, 'EquationLabPowerPoint.ppam'), 'fake-ppam-zip');
  const startupDir = path.join(homeDirectory, 'Library/Group Containers/UBF8T346G9.Office/User Content.localized/Startup.localized/PowerPoint');
  await fs.mkdir(startupDir, { recursive: true });
  return { sandboxRoot, homeDirectory, artifactDirectory, startupDir, binarySha256: sha(binaryBytes) };
}

test('PowerPoint installer plans, installs, verifies (edit-only & full with .reg), and uninstalls cleanly', async () => {
  const f = await makeFixture();
  try {
    let running = [];
    const installer = createPowerPointInstaller({
      sandboxRoot: f.sandboxRoot,
      homeDirectory: f.homeDirectory,
      pptProcesses: async () => running,
      verifySignature: async () => {},
    });

    const baseReq = {
      schema: 'equationlab.ppt-plugin-request.v1',
      artifactDirectory: f.artifactDirectory,
      startupDirectory: f.startupDir,
    };

    // Initially not installed.
    const before = await installer.verify(baseReq);
    assert.equal(before.phase, 'not-installed');
    assert.equal(before.registryInstalled, false);

    // Plan warns about missing EquationLab.reg and any third-party add-in without modifying it.
    await fs.writeFile(path.join(f.startupDir, 'MathCaptureHelper.ppam'), 'third-party');
    const planned = await installer.plan(baseReq);
    assert.equal(planned.ok, true);
    assert.equal(planned.conflicts.length, 0);
    assert.ok(planned.warnings.some((w) => w.code === 'OTHER_EQUATION_ADDIN'));
    assert.ok(planned.warnings.some((w) => w.code === 'REGISTRY_FILE_MISSING'));

    // Refuse install while PowerPoint is running.
    running = [{ pid: 4242 }];
    await assert.rejects(() => installer.install({ ...baseReq, approvedPlanDigest: planned.planDigest }), (err) => err.code === 'PPT_RUNNING');

    // Install succeeds when PowerPoint is closed.
    running = [];
    const installed = await installer.install({ ...baseReq, approvedPlanDigest: planned.planDigest });
    assert.equal(installed.phase, 'awaiting-ppt-restart');
    assert.equal(installed.installedFiles.length, 2);

    // Before receipt exists -> awaiting-ppt-restart.
    const waiting = await installer.verify(baseReq);
    assert.equal(waiting.phase, 'awaiting-ppt-restart');

    // Write startup receipt with registrationState 2 (edit-only without .reg).
    const receiptDir = path.join(f.homeDirectory, 'Library/Group Containers/UBF8T346G9.Office/EquationLabPpt');
    await fs.mkdir(receiptDir, { recursive: true });
    running = [{ pid: 5151 }];
    await fs.writeFile(path.join(receiptDir, 'startup-receipt.json'), JSON.stringify({
      schema: 'equationlab.ppt-native-startup-receipt.v1',
      pptPID: 5151,
      helperSha256: f.binarySha256,
      registrationResult: 0,
      registrationState: 2,
      registeredCLSIDs: ['0002CE03-0000-0000-C000-000000000046'],
      timestamp: new Date(Date.now() + 1000).toISOString(),
    }));
    const editOnly = await installer.verify(baseReq);
    assert.equal(editOnly.phase, 'native-registered-edit-only');
    assert.equal(editOnly.nativeRegistrationVerified, true);
    assert.equal(editOnly.canInsertNewEquations, false);

    // Install .reg + state 1 receipt -> full native-registered.
    const regDest = path.join(f.sandboxRoot, PPT_REGISTRY_PATH.replace(/^\//, ''));
    await fs.mkdir(path.dirname(regDest), { recursive: true });
    await fs.writeFile(regDest, 'reg-bytes');
    await fs.writeFile(path.join(receiptDir, 'startup-receipt.json'), JSON.stringify({
      schema: 'equationlab.ppt-native-startup-receipt.v1',
      pptPID: 5151,
      helperSha256: f.binarySha256,
      registrationResult: 0,
      registrationState: 1,
      registeredCLSIDs: ['0002CE03-0000-0000-C000-000000000046'],
      timestamp: new Date(Date.now() + 2000).toISOString(),
    }));
    const full = await installer.verify(baseReq);
    assert.equal(full.phase, 'native-registered');
    assert.equal(full.canInsertNewEquations, true);

    // Uninstall requires PowerPoint closed and leaves third-party add-in intact.
    running = [];
    const removed = await installer.uninstall(baseReq);
    assert.equal(removed.phase, 'removed');
    assert.equal((await installer.verify(baseReq)).phase, 'not-installed');
    assert.equal(await fs.readFile(path.join(f.startupDir, 'MathCaptureHelper.ppam'), 'utf8'), 'third-party');
  } finally {
    await fs.rm(f.sandboxRoot, { recursive: true, force: true });
  }
});

test('PowerPoint installer rolls back cleanly on commit fault and rejects uncompiled artifact dir', async () => {
  const f = await makeFixture();
  try {
    let tripped = false;
    const installer = createPowerPointInstaller({
      sandboxRoot: f.sandboxRoot,
      homeDirectory: f.homeDirectory,
      pptProcesses: async () => [],
      verifySignature: async () => {},
      fault: async (phase) => {
        if (phase === 'target-committed' && !tripped) {
          tripped = true;
          throw new Error('simulated-disk-error');
        }
      },
    });
    const req = {
      schema: 'equationlab.ppt-plugin-request.v1',
      artifactDirectory: f.artifactDirectory,
      startupDirectory: f.startupDir,
    };
    const planned = await installer.plan(req);
    await assert.rejects(() => installer.install({ ...req, approvedPlanDigest: planned.planDigest }), /simulated-disk-error/);
    assert.equal((await installer.verify(req)).phase, 'not-installed');
    await assert.rejects(() => fs.lstat(path.join(f.startupDir, 'EquationLabPptBridge.bundle')));

    // Removing the compiled .ppam fails with ADDIN_NOT_COMPILED.
    await fs.unlink(path.join(f.artifactDirectory, 'EquationLabPowerPoint.ppam'));
    await assert.rejects(() => installer.plan(req), (err) => err.code === 'ADDIN_NOT_COMPILED');
  } finally {
    await fs.rm(f.sandboxRoot, { recursive: true, force: true });
  }
});

test('PowerPoint installer installs and removes EquationLab.reg atomically with idempotency and safety guards', async () => {
  const f = await makeFixture();
  try {
    let running = [];
    const installer = createPowerPointInstaller({
      sandboxRoot: f.sandboxRoot,
      homeDirectory: f.homeDirectory,
      pptProcesses: async () => running,
      verifySignature: async () => {},
    });
    const req = {
      schema: 'equationlab.ppt-plugin-request.v1',
      artifactDirectory: f.artifactDirectory,
      startupDirectory: f.startupDir,
    };

    // Plan indicates EquationLab.reg needs install.
    const planBefore = await installer.plan(req);
    assert.equal(planBefore.registryInstalled, false);
    assert.equal(planBefore.registryNeedsInstall, true);

    // Refuse registry install while PowerPoint is running.
    running = [{ pid: 7777 }];
    await assert.rejects(() => installer.installRegistry(req), (err) => err.code === 'PPT_RUNNING');
    running = [];

    // Install EquationLab.reg atomically.
    const installedReg = await installer.installRegistry(req);
    assert.equal(installedReg.ok, true);
    assert.equal(installedReg.phase, 'registry-installed');
    assert.equal(installedReg.unchanged, false);
    assert.equal(installedReg.registryInstalled, true);
    const regDest = path.join(f.sandboxRoot, PPT_REGISTRY_PATH.replace(/^\//, ''));
    assert.equal(await fs.readFile(regDest, 'utf8'), 'fake-reg');

    // Second install is idempotent (unchanged: true) and plan no longer asks for admin install.
    const planAfter = await installer.plan(req);
    assert.equal(planAfter.registryInstalled, true);
    assert.equal(planAfter.registryNeedsInstall, false);
    const secondReg = await installer.installRegistry(req);
    assert.equal(secondReg.unchanged, true);

    // Uninstall with allowMissingUserComponents succeeds when only EquationLab.reg exists.
    const noUserRemove = await installer.uninstall({ ...req, allowMissingUserComponents: true });
    assert.equal(noUserRemove.ok, true);
    assert.equal(noUserRemove.userComponentsRemoved, false);
    assert.equal(noUserRemove.registryInstalled, true);

    // Remove EquationLab.reg cleanly (and repeat removal is a clean no-op).
    const removedReg = await installer.removeRegistry(req);
    assert.equal(removedReg.ok, true);
    assert.equal(removedReg.removed, true);
    assert.equal(removedReg.registryInstalled, false);
    await assert.rejects(() => fs.lstat(regDest));

    const removedAgain = await installer.removeRegistry(req);
    assert.equal(removedAgain.ok, true);
    assert.equal(removedAgain.removed, false);

    // Reject symlink target at EquationLab.reg destination.
    await fs.symlink(path.join(f.artifactDirectory, 'EquationLabPowerPoint.ppam'), regDest);
    await assert.rejects(() => installer.installRegistry(req), (err) => err.code === 'SYMLINK_TARGET');
    await assert.rejects(() => installer.removeRegistry(req), (err) => err.code === 'SYMLINK_TARGET');
  } finally {
    await fs.rm(f.sandboxRoot, { recursive: true, force: true });
  }
});

test('build-ppt-pkg validates EquationLab.reg presence inside PowerPoint bundle', async () => {
  const f = await makeFixture();
  try {
    await fs.unlink(path.join(f.artifactDirectory, 'EquationLabPptBridge.bundle/Contents/Resources/EquationLab.reg'));
    await assert.rejects(() => validatePowerPointArtifactsDirectory(f.artifactDirectory), /EquationLab\.reg/);
  } finally {
    await fs.rm(f.sandboxRoot, { recursive: true, force: true });
  }
});
