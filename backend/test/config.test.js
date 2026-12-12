import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const backendDirectory = join(dirname(fileURLToPath(import.meta.url)), '..');

function importConfig(jwtSecret) {
  const env = { ...process.env };
  if (jwtSecret === undefined) {
    delete env.JWT_SECRET;
  } else {
    env.JWT_SECRET = jwtSecret;
  }
  return spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "import('./src/config.js')"],
    { cwd: backendDirectory, env, encoding: 'utf8' },
  );
}

test('backend config rejects missing, empty, short, and known default JWT secrets', () => {
  for (const secret of [
    undefined,
    '',
    'too-short',
    'development-only-secret',
    'replace-this-development-secret',
    'replace-with-a-development-secret',
    'secret',
    'changeme',
  ]) {
    const result = importConfig(secret);
    assert.notEqual(result.status, 0, `accepted JWT_SECRET ${String(secret)}`);
    assert.match(result.stderr, /JWT_SECRET must be set/);
  }
});

test('backend config accepts a sufficiently long non-default JWT secret', () => {
  const result = importConfig('a-test-only-secret-that-is-long-enough');
  assert.equal(result.status, 0, result.stderr);
});
