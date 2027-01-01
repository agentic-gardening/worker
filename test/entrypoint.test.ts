import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';

import { FakeClock } from './fake-clock';
import { FakeGitHub } from './fake-github';

const env = { ...process.env };
const argv = process.argv;
const src = join(import.meta.dir, '../src');

afterEach(() => {
  process.env = env;
  process.argv = argv;
});

test('starts the worker from the environment', async () => {
  spyOn(console, 'log').mockImplementation(() => {});
  const github = new FakeGitHub(new FakeClock());
  github.install();
  process.env = { ...env, BOT_TOKEN: 'secret', TRUSTED_LOGINS: 'benoitf', GITHUB_REPOSITORY: 'acme/worker' };
  process.argv = [...argv.slice(0, 2), '--once'];
  await import('../src/entrypoint');
  expect(github.requests).toContain('GET /repos/acme/worker/actions/variables');
});

// Bun leaves files that no test loads out of the coverage report, which would hide them from the threshold.
test('every source file is loaded, so that coverage counts it', async () => {
  await import('../src/entrypoint');
  const files = [...new Bun.Glob('**/*.ts').scanSync(src)];
  const loaded = new Set(Object.keys(require.cache));
  // job/model.ts only has types: nothing of it exists at run time
  expect(files.filter(f => !loaded.has(join(src, f)))).toEqual(['job/model.ts']);
});
