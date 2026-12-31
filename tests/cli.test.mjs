import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { VERSION, parseArgs, runCli } from '../bin/gha-cache-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const binPath = path.join(rootDir, 'bin', 'gha-cache-guard.mjs');
const fixturePath = path.join(__dirname, 'fixtures', 'sample-caches.json');

function captureStream() {
  let content = '';
  return {
    write(chunk) {
      content += String(chunk);
    },
    toString() {
      return content;
    },
  };
}

describe('CLI parseArgs & runCli', () => {
  it('prints --version and --help cleanly', async () => {
    const outV = captureStream();
    const errV = captureStream();
    const codeV = await runCli(['--version'], { stdout: outV, stderr: errV });
    assert.equal(codeV, 0);
    assert.equal(outV.toString().trim(), VERSION);

    const outH = captureStream();
    const errH = captureStream();
    const codeH = await runCli(['--help'], { stdout: outH, stderr: errH });
    assert.equal(codeH, 0);
    assert.match(outH.toString(), /--fixture/);
    assert.match(outH.toString(), /--protect-refs/);
    assert.match(outH.toString(), /--fail-over-pct/);
  });

  it('runs --fixture in text, json, and markdown modes via real child process', () => {
    const textOut = execFileSync(
      process.execPath,
      [binPath, '--fixture', fixturePath, '--format', 'text'],
      { encoding: 'utf8' }
    );
    assert.match(textOut, /LRU Risk\s*:\s*CRITICAL/);
    assert.match(textOut, /nextjs-build-<hash>/);

    const jsonOut = execFileSync(
      process.execPath,
      [binPath, '--fixture', fixturePath, '--format', 'json'],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.summary.riskLevel, 'CRITICAL');
    assert.equal(parsed.prune.plan.skippedProtectedCount, 2);
    assert.equal(parsed.prune.result.deletedCount, 0);

    const mdOut = execFileSync(
      process.execPath,
      [binPath, '--fixture', fixturePath, '--format', 'markdown'],
      { encoding: 'utf8' }
    );
    assert.match(mdOut, /## gha-cache-guard Audit/);
    assert.match(mdOut, /Safe Prune Summary \(Dry-Run\)/);
  });

  it('exits with code 2 when --fail-over-pct is exceeded and 0 when within threshold', async () => {
    const outFail = captureStream();
    const errFail = captureStream();
    const failCode = await runCli(
      ['--fixture', fixturePath, '--format', 'json', '--fail-over-pct', '80'],
      { stdout: outFail, stderr: errFail }
    );
    assert.equal(failCode, 2);
    assert.match(errFail.toString(), /Threshold exceeded/);

    const outPass = captureStream();
    const errPass = captureStream();
    const passCode = await runCli(
      ['--fixture', fixturePath, '--format', 'json', '--fail-over-pct', '95'],
      { stdout: outPass, stderr: errPass }
    );
    assert.equal(passCode, 0);
    assert.equal(errPass.toString(), '');
  });

  it('writes $GITHUB_STEP_SUMMARY and $GITHUB_OUTPUT even when --fail-over-pct triggers exit code 2', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gha-cache-guard-'));
    const summaryFile = path.join(tmpDir, 'step-summary.md');
    const outputFile = path.join(tmpDir, 'github-output.txt');

    try {
      const stdout = captureStream();
      const stderr = captureStream();
      const code = await runCli(
        [
          '--fixture',
          fixturePath,
          '--format',
          'text',
          '--step-summary',
          '--github-output',
          '--fail-over-pct',
          '85',
        ],
        {
          env: {
            GITHUB_STEP_SUMMARY: summaryFile,
            GITHUB_OUTPUT: outputFile,
          },
          stdout,
          stderr,
        }
      );

      assert.equal(code, 2);
      const summaryContent = readFileSync(summaryFile, 'utf8');
      assert.match(summaryContent, /## gha-cache-guard Audit/);
      assert.match(summaryContent, /\*\*EXPLOSION\*\*/);

      const outputContent = readFileSync(outputFile, 'utf8');
      assert.match(outputContent, /^usage-bytes=9835642880$/m);
      assert.match(outputContent, /^quota-pct=91\.60$/m);
      assert.match(outputContent, /^risk-level=CRITICAL$/m);
      assert.match(outputContent, /^zombie-count=13$/m);
      assert.match(outputContent, /^reclaimable-bytes=6081740800$/m);
      assert.match(outputContent, /^pruned-count=0$/m);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses --prune with --fixture and rejects invalid flags', async () => {
    const stdout = captureStream();
    const stderr = captureStream();
    const code = await runCli(['--fixture', fixturePath, '--prune'], { stdout, stderr });
    assert.equal(code, 1);
    assert.match(stderr.toString(), /Cannot use --prune/);

    assert.throws(() => parseArgs(['--format', 'xml']), /Invalid --format/);
    assert.throws(() => parseArgs(['--quota-gb', '0']), /--quota-gb/);
    assert.throws(() => parseArgs(['--unknown-flag']), /Unknown option/);
  });

  it('supports mocked live --repo audit in dry-run and --prune --max-delete modes without leaking token or deleting protected refs', async () => {
    const fixtureObj = JSON.parse(readFileSync(fixturePath, 'utf8'));
    const deletedIds = [];
    const secretToken = 'ghp_super_secret_do_not_echo_999';

    const mockFetch = async (url, init) => {
      if (init.method === 'DELETE') {
        const id = Number(url.split('/').pop());
        deletedIds.push(id);
        return {
          ok: true,
          status: 204,
          statusText: 'No Content',
          headers: { get: () => null },
          async text() {
            return '';
          },
        };
      }
      if (url.endsWith('/actions/cache/usage')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { get: () => null },
          async text() {
            return JSON.stringify(fixtureObj.usage);
          },
        };
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => null },
        async text() {
          return JSON.stringify({
            total_count: fixtureObj.total_count,
            actions_caches: fixtureObj.actions_caches,
          });
        },
      };
    };

    // Dry-run by default: zero DELETE calls
    const outDry = captureStream();
    const errDry = captureStream();
    const codeDry = await runCli(
      ['--repo', 'acme/web-monorepo', '--format', 'json', '--now', fixtureObj.generated_at],
      {
        env: { GITHUB_TOKEN: secretToken },
        stdout: outDry,
        stderr: errDry,
        fetchImpl: mockFetch,
      }
    );
    assert.equal(codeDry, 0);
    assert.equal(deletedIds.length, 0);
    assert.equal(outDry.toString().includes(secretToken), false);
    assert.equal(errDry.toString().includes(secretToken), false);

    // Explicit --prune --max-delete 2: deletes only 2 top non-protected PR zombies, never main/master
    const outLive = captureStream();
    const errLive = captureStream();
    const codeLive = await runCli(
      [
        '--repo',
        'acme/web-monorepo',
        '--prune',
        '--max-delete',
        '2',
        '--format',
        'json',
        '--now',
        fixtureObj.generated_at,
      ],
      {
        env: { GITHUB_TOKEN: secretToken },
        stdout: outLive,
        stderr: errLive,
        fetchImpl: mockFetch,
      }
    );
    assert.equal(codeLive, 0);
    assert.deepEqual(deletedIds, [2004, 2002]);
    assert.equal(deletedIds.includes(1001), false);
    assert.equal(deletedIds.includes(1002), false);
    assert.equal(deletedIds.includes(1003), false);
    const livePayload = JSON.parse(outLive.toString());
    assert.equal(livePayload.prune.result.dryRun, false);
    assert.equal(livePayload.prune.result.deletedCount, 2);
    assert.equal(outLive.toString().includes(secretToken), false);
  });
});
