#!/usr/bin/env node

// Canonical Homebrew App Cask renderer.
// Single source of truth: homebrew-one-person-lab/scripts/homebrew-cask-renderer.mjs

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULT_APP_REPO = 'gaofeng21cn/one-person-lab-app';

export const CASK_CONFLICT_MAP = Object.freeze({
  'one-person-lab': ['one-person-lab-full', 'one-person-lab-nightly'],
  'one-person-lab-nightly': ['one-person-lab', 'one-person-lab-full'],
  'one-person-lab-full': ['one-person-lab', 'one-person-lab-nightly'],
});

export const APP_ZAP_TRASH_PATHS = Object.freeze([
  '~/Library/Application Support/One Person Lab',
  '~/Library/Application Support/OPL',
  '~/Library/Caches/cn.onepersonlab.opl',
  '~/Library/Caches/cn.onepersonlab.opl.ShipIt',
  '~/Library/Caches/com.onepersonlab.opl',
  '~/Library/Logs/One Person Lab',
  '~/Library/Logs/OPL',
  '~/Library/Preferences/cn.onepersonlab.opl.plist',
  '~/Library/Saved Application State/cn.onepersonlab.opl.savedState',
]);

export function renderHomebrewVersion({ version, updaterVersion = version }) {
  const resolvedUpdater = updaterVersion || version;
  return resolvedUpdater === version ? resolvedUpdater : `${resolvedUpdater},${version}`;
}

export function renderHomebrewDownloadUrl({
  version,
  updaterVersion = version,
  downloadUrl = null,
  packageKind = 'app_standard',
  dmgAssetName = null,
  appRepo = DEFAULT_APP_REPO,
}) {
  const resolvedUpdater = updaterVersion || version;
  const usesCsvVersion = resolvedUpdater !== version;
  if (downloadUrl) {
    const versionToken = usesCsvVersion ? '#{version.csv.second}' : '#{version}';
    if (!downloadUrl.includes(version)) {
      if (usesCsvVersion) {
        throw new Error('Homebrew download URL must include display_version when updater_version differs.');
      }
      return downloadUrl;
    }
    return downloadUrl.replaceAll(version, versionToken);
  }
  const isFull = packageKind === 'app_full_first_install';
  const versionToken = usesCsvVersion ? '#{version.csv.second}' : '#{version}';
  const expectedPrefix = isFull ? 'One-Person-Lab-Full' : 'One-Person-Lab';
  const expectedDmgAssetName = `${expectedPrefix}-${version}-mac-arm64.dmg`;
  const renderedDmgAssetName = !dmgAssetName || dmgAssetName === expectedDmgAssetName
    ? `${expectedPrefix}-${versionToken}-mac-arm64.dmg`
    : dmgAssetName;
  return `https://github.com/${appRepo}/releases/download/v${versionToken}/${renderedDmgAssetName}`;
}

export function renderHomebrewBoundaryBlock({
  channel,
  packageKind = 'app_standard',
  version,
  updaterVersion = version,
  manifestUrl,
  checksumSha256,
  dependsOnOplFormula = packageKind !== 'app_full_first_install',
}) {
  const fullFirstInstall = packageKind === 'app_full_first_install';
  const normalizedChannel = fullFirstInstall ? 'stable' : channel;
  const resolvedUpdater = updaterVersion || version;
  const formulaRequired = fullFirstInstall ? false : Boolean(dependsOnOplFormula);
  return [
    '# OPL_HOMEBREW_BOUNDARY_START',
    `# channel: ${normalizedChannel}`,
    `# package_kind: ${packageKind}`,
    `# version: ${version}`,
    `# display_version: ${version}`,
    `# updater_version: ${resolvedUpdater}`,
    `# manifest: ${manifestUrl}`,
    `# checksum: sha256:${checksumSha256}`,
    '# downstream_mirror_only: true',
    '# release_truth_authority: app_release',
    '# failure_feedback_owner: app_release_operator',
    `# full_first_install_allowed: ${fullFirstInstall ? 'true' : 'false'}`,
    '# stable_promotion_from_nightly_allowed: false',
    '# publishes_or_pushes_remote: false',
    `# cohort: ${fullFirstInstall ? 'full_first_install_homebrew_distribution' : 'standard_desktop_homebrew_distribution'}`,
    `# standard_updater_visible: ${fullFirstInstall ? 'false' : 'true'}`,
    `# bundled_full_runtime_payload_allowed: ${fullFirstInstall ? 'true' : 'false'}`,
    `# formula_dependency_required: ${formulaRequired ? 'true' : 'false'}`,
    `# framework_carrier: ${fullFirstInstall ? 'full_dmg_embedded_opl_base' : 'homebrew_formula_opl'}`,
    '# active_framework_count_target: 1',
    '# homebrew_allowed_software_objects: opl_base,opl_app',
    '# opl_packages_lifecycle_owned_by_homebrew: false',
    '# opl_packages_lifecycle_owner: one-person-lab',
    '# opl_packages_lifecycle_command: opl pack',
    '# package_specific_formula_allowed: false',
    '# package_specific_cask_allowed: false',
    '# forbidden_package_formulae: mas,mag,rca,oma,obf,mas-scholar-skills,opl-flow',
    '# forbidden_package_casks: mas,mag,rca,oma,obf,mas-scholar-skills,opl-flow',
    '# must_not_define_release_currentness: true',
    '# must_not_write_user_codex_state: true',
    '# must_not_define_agent_semantics: true',
    '# OPL_HOMEBREW_BOUNDARY_END',
  ].join('\n');
}

export function renderAppHomebrewCask({
  token = null,
  channel,
  packageKind = 'app_standard',
  version,
  updaterVersion = version,
  checksumSha256,
  manifestUrl,
  downloadUrl = null,
  dmgAssetName = null,
  dependsOnOplFormula = packageKind !== 'app_full_first_install',
  appRepo = DEFAULT_APP_REPO,
}) {
  const fullFirstInstall = packageKind === 'app_full_first_install';
  const normalizedChannel = fullFirstInstall ? 'stable' : channel;
  const resolvedToken = token
    || (normalizedChannel === 'nightly'
      ? 'one-person-lab-nightly'
      : fullFirstInstall
        ? 'one-person-lab-full'
        : 'one-person-lab');
  const conflicts = CASK_CONFLICT_MAP[resolvedToken] ?? [];
  const includeFormula = !fullFirstInstall && Boolean(dependsOnOplFormula);
  const boundary = renderHomebrewBoundaryBlock({
    channel: normalizedChannel,
    packageKind,
    version,
    updaterVersion,
    manifestUrl,
    checksumSha256,
    dependsOnOplFormula: includeFormula,
  });
  return [
    `cask "${resolvedToken}" do`,
    `  version "${renderHomebrewVersion({ version, updaterVersion })}"`,
    `  sha256 "${checksumSha256}"`,
    '',
    `  url "${renderHomebrewDownloadUrl({
      version,
      updaterVersion,
      downloadUrl,
      packageKind,
      dmgAssetName,
      appRepo,
    })}"`,
    `  name "${fullFirstInstall ? 'One Person Lab Full' : 'One Person Lab'}"`,
    `  desc "${fullFirstInstall ? 'Complete first-install package for One Person Lab' : 'AI-first desktop research and agent orchestration app'}"`,
    `  homepage "https://github.com/${appRepo}"`,
    '',
    '  livecheck do',
    `    skip "${normalizedChannel === 'nightly'
      ? 'Nightly casks track prerelease cohorts through App release automation'
      : 'Stable casks pair display tags with monotonic updater versions'}"`,
    '  end',
    '',
    ...(fullFirstInstall ? [] : ['  auto_updates true']),
    ...(conflicts.length > 0
      ? [
          `  conflicts_with cask: ${conflicts.length === 1
            ? `"${conflicts[0]}"`
            : `[${conflicts.map((conflict) => `"${conflict}"`).join(', ')}]`}`,
        ]
      : []),
    '  depends_on arch: :arm64',
    ...(includeFormula ? ['  depends_on formula: "opl"'] : []),
    '  depends_on macos: :ventura',
    '',
    `  ${boundary.split('\n').join('\n  ')}`,
    '',
    '  app "One Person Lab.app"',
    '',
    '  zap trash: [',
    ...APP_ZAP_TRASH_PATHS.map((entry) => `    "${entry}",`),
    '  ]',
    ...(fullFirstInstall
      ? [
          '',
          '  caveats <<~EOS',
          '    This cask installs the complete first-install package (~1 GB).',
          '    After launch, One Person Lab manages runtime, Packages, and Agent',
          '    exposure through the App/CLI; Full assets stay outside standard',
          '    updater metadata.',
          '',
          '    If single-stream Homebrew downloads stall or drop (curl error 18),',
          '    grab the identical SHA-256 DMG from https://medopl.com/#clients',
          '    (dl.medopl.com edge mirror) or pre-fetch into Homebrew cache with',
          '    aria2c -c -x 8 -s 8. See tap README for the copy-paste snippet:',
          '      https://github.com/gaofeng21cn/homebrew-one-person-lab#readme',
          '  EOS',
        ]
      : []),
    'end',
    '',
  ].join('\n');
}

const cliChecksumPattern = /^(?:sha256:)?(?<hash>[a-f0-9]{64})$/i;

function rendererUsage() {
  return [
    'Usage: homebrew-cask-renderer.mjs --channel <stable|nightly|full> --version <ver> --checksum-sha256 <sha256> --manifest-url <url> [options]',
    '',
    'Options:',
    '  --channel <stable|nightly|full>         Release channel (default: stable)',
    '  --package-kind <kind>                   app_standard or app_full_first_install',
    '  --version <ver>                         Display version (e.g. 26.12.2 or 26.12.2-nightly)',
    '  --updater-version <ver>                 Monotonic updater version (defaults to --version)',
    '  --checksum-sha256 <hash>                64-char SHA-256 hex digest (optional sha256: prefix)',
    '  --manifest-url <url>                    Release manifest asset URL',
    '  --download-url <url>                    Optional explicit DMG download URL',
    '  --dmg-asset-name <name>                 Optional explicit DMG filename',
    '  --token <cask-token>                    Optional cask token override',
    '  --app-repo <owner/repo>                 Optional App GitHub repo (default: gaofeng21cn/one-person-lab-app)',
    '  --with-opl-formula / --no-opl-formula   Toggle Formula opl dependency (forbidden for Full)',
    '  --output <path>                         Write rendered cask atomically instead of stdout',
    '  --help                                  Show this usage message',
  ].join('\n');
}

export function parseRendererArgs(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      channel: { type: 'string', default: 'stable' },
      'package-kind': { type: 'string' },
      version: { type: 'string' },
      'updater-version': { type: 'string' },
      'checksum-sha256': { type: 'string' },
      'manifest-url': { type: 'string' },
      'download-url': { type: 'string' },
      'dmg-asset-name': { type: 'string' },
      token: { type: 'string' },
      'app-repo': { type: 'string', default: DEFAULT_APP_REPO },
      'with-opl-formula': { type: 'boolean', default: false },
      'no-opl-formula': { type: 'boolean', default: false },
      output: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
    strict: true,
  });

  if (values.help) return { help: true };

  const rawChannel = values.channel ?? 'stable';
  if (!['stable', 'nightly', 'full'].includes(rawChannel)) {
    throw new Error('--channel must be stable, nightly, or full.');
  }
  const packageKind = values['package-kind']
    ?? (rawChannel === 'full' ? 'app_full_first_install' : 'app_standard');
  if (!['app_standard', 'app_full_first_install'].includes(packageKind)) {
    throw new Error('--package-kind must be app_standard or app_full_first_install.');
  }
  if (rawChannel === 'full' && packageKind !== 'app_full_first_install') {
    throw new Error('--channel full requires package kind app_full_first_install.');
  }
  if (rawChannel === 'nightly' && packageKind === 'app_full_first_install') {
    throw new Error('Full first-install casks must use the stable channel.');
  }

  const version = values.version ?? '';
  if (!version || version.startsWith('--')) {
    throw new Error('--version is required.');
  }
  const updaterVersion = values['updater-version'] || version;
  const checksumMatch = String(values['checksum-sha256'] ?? '').trim().match(cliChecksumPattern);
  if (!checksumMatch?.groups?.hash) {
    throw new Error('--checksum-sha256 must be a 64-character SHA-256 hex digest.');
  }
  const manifestUrl = values['manifest-url'] ?? '';
  if (!manifestUrl || manifestUrl.startsWith('--')) {
    throw new Error('--manifest-url is required.');
  }
  if (values['with-opl-formula'] && values['no-opl-formula']) {
    throw new Error('Cannot combine --with-opl-formula and --no-opl-formula.');
  }
  if (packageKind === 'app_full_first_install' && values['with-opl-formula']) {
    throw new Error('Full casks consume the embedded Base and must not depend on Formula opl.');
  }

  const dependsOnOplFormula = packageKind === 'app_full_first_install'
    ? false
    : values['no-opl-formula']
      ? false
      : values['with-opl-formula']
        ? true
        : true;

  return {
    help: false,
    token: values.token || null,
    channel: packageKind === 'app_full_first_install' ? 'stable' : rawChannel,
    packageKind,
    version,
    updaterVersion,
    checksumSha256: checksumMatch.groups.hash.toLowerCase(),
    manifestUrl,
    downloadUrl: values['download-url'] || null,
    dmgAssetName: values['dmg-asset-name'] || null,
    dependsOnOplFormula,
    appRepo: values['app-repo'] || DEFAULT_APP_REPO,
    output: values.output || null,
  };
}

function writeRenderedAtomically(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o644 });
    fs.renameSync(tempPath, targetPath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

export function runRendererCli(argv = process.argv.slice(2)) {
  const options = parseRendererArgs(argv);
  if (options.help) {
    process.stdout.write(`${rendererUsage()}\n`);
    return 0;
  }
  const rendered = renderAppHomebrewCask(options);
  if (options.output) {
    writeRenderedAtomically(options.output, rendered);
  } else {
    process.stdout.write(rendered);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = runRendererCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
