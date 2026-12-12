import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildDesktopReleaseManifest,
  classifyDesktopArtifact,
  DESKTOP_DOWNLOADS_SCHEMA,
  formatArtifactSize,
  writeJsonAtomic,
} from '../../scripts/generate-release-manifest.mjs';

const SSOT_PATH = path.resolve(
  import.meta.dirname,
  '../../contracts/app-five-platform-packaging-ssot.json',
);
const MIRROR_ORIGIN = JSON.parse(fs.readFileSync(SSOT_PATH, 'utf8')).shared_product_soul
  .mirror_first_origin;
const SAMPLE_BASE = `${MIRROR_ORIGIN}/app-releases`;
const SAMPLE_NOTES_URL = '/releases/tag/v1.0.4';

test('classifyDesktopArtifact maps canonical Full and Standard desktop installers while excluding updater sidecars', () => {
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-Full-1.0.4-mac-arm64.dmg'), {
    platformId: 'macos-arm64',
    slot: 'full',
  });
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-1.0.4-mac-arm64.dmg'), {
    platformId: 'macos-arm64',
    slot: 'standard',
  });
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-Full-1.0.4-mac-x64.dmg'), {
    platformId: 'macos-x64',
    slot: 'full',
  });
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-Full-1.0.4-win-x64.exe'), {
    platformId: 'windows-x64',
    slot: 'full',
  });
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-1.0.4-win-x64.exe'), {
    platformId: 'windows-x64',
    slot: 'standard',
  });
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-Full-1.0.4-linux-x64.AppImage'), {
    platformId: 'linux-x64',
    slot: 'full',
  });
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-1.0.4-linux-x64.AppImage'), {
    platformId: 'linux-x64',
    slot: 'standard',
  });
  assert.deepEqual(classifyDesktopArtifact('One-Person-Lab-1.0.4-linux-x64.deb'), {
    platformId: 'linux-x64',
    slot: 'deb',
  });

  assert.equal(classifyDesktopArtifact('One-Person-Lab-1.0.4-mac-arm64.zip'), null);
  assert.equal(classifyDesktopArtifact('One-Person-Lab-1.0.4-win-x64.exe.blockmap'), null);
  assert.equal(classifyDesktopArtifact('One-Person-Lab-1.0.4-mac-arm64.submitted-for-notarization.dmg'), null);
  assert.equal(classifyDesktopArtifact('latest-mac.yml'), null);
  assert.equal(classifyDesktopArtifact('OnePersonLab-Android-arm64.apk'), null);
});

test('buildDesktopReleaseManifest merges GitHub Release metadata with local streaming SHA-256 overrides and preserves empty slots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-desktop-manifest-test-'));
  try {
    const macFullPayload = Buffer.from('opl-mac-full-dmg-payload-v1.0.4');
    const macFullExpectedSha = crypto.createHash('sha256').update(macFullPayload).digest('hex');
    const artifactsDir = path.join(tmpDir, 'artifacts');
    fs.mkdirSync(artifactsDir, { recursive: true });
    fs.writeFileSync(
      path.join(artifactsDir, 'One-Person-Lab-Full-1.0.4-mac-arm64.dmg'),
      macFullPayload,
    );

    const winStdSha = 'a'.repeat(64);
    const winFullSha = 'b'.repeat(64);
    const macStdSha = 'c'.repeat(64);
    const linuxFullSha = 'd'.repeat(64);
    const linuxStdSha = 'e'.repeat(64);
    const linuxDebSha = 'f'.repeat(64);

    const releaseJsonPath = path.join(tmpDir, 'release-view.json');
    fs.writeFileSync(
      releaseJsonPath,
      JSON.stringify({
        tagName: 'v1.0.4',
        publishedAt: '2026-12-12T08:20:43Z',
        url: SAMPLE_NOTES_URL,
        assets: [
          {
            name: 'One-Person-Lab-1.0.4-mac-arm64.dmg',
            size: 358568626,
            digest: `sha256:${macStdSha}`,
          },
          {
            name: 'One-Person-Lab-1.0.4-win-x64.exe',
            size: 871112250,
            digest: `sha256:${winStdSha}`,
          },
          {
            name: 'One-Person-Lab-Full-1.0.4-win-x64.exe',
            size: 1730628087,
            digest: `sha256:${winFullSha}`,
          },
          {
            name: 'One-Person-Lab-Full-1.0.4-linux-x64.AppImage',
            size: 840818131,
            digest: `sha256:${linuxFullSha}`,
          },
          {
            name: 'One-Person-Lab-1.0.4-linux-x64.AppImage',
            size: 231864574,
            digest: `sha256:${linuxStdSha}`,
          },
          {
            name: 'One-Person-Lab-1.0.4-linux-x64.deb',
            size: 259471284,
            digest: `sha256:${linuxDebSha}`,
          },
        ],
      }),
    );

    const manifest = await buildDesktopReleaseManifest({
      artifactsDir,
      releaseJsonPath,
    });

    assert.equal(manifest.schema, DESKTOP_DOWNLOADS_SCHEMA);
    assert.equal(manifest.version, 'v1.0.4');
    assert.equal(manifest.releaseDate, '2026-12-12');
    assert.equal(manifest.releaseNotesUrl, SAMPLE_NOTES_URL);

    assert.equal(
      manifest.platforms['macos-arm64'].full.url,
      `${SAMPLE_BASE}/v1.0.4/One-Person-Lab-Full-1.0.4-mac-arm64.dmg`,
    );
    assert.equal(manifest.platforms['macos-arm64'].full.sha256, macFullExpectedSha);
    assert.equal(manifest.platforms['macos-arm64'].full.ext, '.dmg');

    assert.equal(manifest.platforms['macos-arm64'].standard.sha256, macStdSha);
    assert.equal(manifest.platforms['macos-arm64'].standard.size, '约 342 MB');
    assert.equal(manifest.platforms['macos-arm64'].standard.sizeEn, '~342 MB');

    assert.equal(manifest.platforms['windows-x64'].full.sha256, winFullSha);
    assert.equal(manifest.platforms['windows-x64'].full.size, '约 1.61 GB');
    assert.equal(manifest.platforms['windows-x64'].full.sizeEn, '~1.61 GB');
    assert.equal(manifest.platforms['windows-x64'].standard.sha256, winStdSha);

    assert.equal(manifest.platforms['linux-x64'].full.sha256, linuxFullSha);
    assert.equal(manifest.platforms['linux-x64'].full.ext, '.AppImage');
    assert.equal(manifest.platforms['linux-x64'].standard.sha256, linuxStdSha);
    assert.equal(manifest.platforms['linux-x64'].deb.sha256, linuxDebSha);

    assert.equal(manifest.platforms['macos-x64'].full.url, '');
    assert.equal(manifest.platforms['macos-x64'].standard.url, '');

    const outPath = path.join(tmpDir, 'out', 'opl-desktop-downloads.json');
    writeJsonAtomic(outPath, manifest);
    const dirFiles = fs.readdirSync(path.dirname(outPath));
    assert.deepEqual(dirFiles, ['opl-desktop-downloads.json']);
    const reloaded = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.equal(reloaded.version, 'v1.0.4');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('formatArtifactSize handles MiB, GiB, and invalid/zero sizes symmetrically in zh-CN and en', () => {
  assert.deepEqual(formatArtifactSize(0), { size: '--', sizeEn: '--', sizeBytes: 0 });
  assert.deepEqual(formatArtifactSize(787282584), {
    size: '约 751 MB',
    sizeEn: '~751 MB',
    sizeBytes: 787282584,
  });
  assert.deepEqual(formatArtifactSize(1730628087), {
    size: '约 1.61 GB',
    sizeEn: '~1.61 GB',
    sizeBytes: 1730628087,
  });
});

test('release-stable.yml publishes and warms opl-desktop-downloads.json across all four desktop publish jobs', () => {
  const wfText = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../.github/workflows/release-stable.yml'),
    'utf8',
  );
  const manifestInvocations = wfText.match(/generate-release-manifest\.mjs/g) ?? [];
  assert.equal(
    manifestInvocations.length,
    4,
    `Expected 4 desktop publish stages to invoke generate-release-manifest.mjs, got ${manifestInvocations.length}`,
  );
  const latestJsonPrewarms = wfText.match(/\/desktop\/latest\.json/g) ?? [];
  assert.equal(
    latestJsonPrewarms.length,
    4,
    `Expected 4 desktop publish stages to warm /desktop/latest.json, got ${latestJsonPrewarms.length}`,
  );
});
