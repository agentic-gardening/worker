import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GitClient } from '../src/git/git-client';
import { PatchCommitter } from '../src/git/patch-committer';
import { PatchRefused } from '../src/git/patch-refused';
import { BotIdentity } from '../src/github/bot-identity';
import { WorkerConfig } from '../src/runtime/worker-config';

const config = WorkerConfig.fromEnv({ BOT_TOKEN: 'secret', TRUSTED_LOGINS: 'me' }, []);
const committer = new PatchCommitter(new GitClient(), new BotIdentity('the-bot', 42), config);
let dir: string;
let upstream: string;
let fork: string;
let baseSha: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=u', '-c', 'user.email=u@x', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

/** Edits a copy of the repository and returns the diff, as the runner does. */
function patchOf(edit: (work: string) => void): Uint8Array {
  const work = mkdtempSync(join(dir, 'work-'));
  git(dir, 'clone', '-q', upstream, work);
  edit(work);
  git(work, 'add', '-A');
  return execFileSync('git', ['diff', '--cached', '--binary'], { cwd: work });
}
const push = (content: Uint8Array, allowWorkflows = false, force = true): void =>
  committer.commitAndPush(
    { baseSha, content, title: 'chore: change', allowWorkflows },
    { sourceUrl: upstream, targetUrl: fork, branch: 'worker/x', force },
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'worker-test-'));
  upstream = join(dir, 'upstream');
  fork = join(dir, 'fork.git');
  git(dir, 'init', '-q', '-b', 'main', upstream);
  mkdirSync(join(upstream, '.github/workflows'), { recursive: true });
  writeFileSync(join(upstream, '.github/workflows/ci.yml'), 'on: push\n');
  writeFileSync(join(upstream, 'a.txt'), 'a\n');
  git(upstream, 'add', '-A');
  git(upstream, 'commit', '-q', '-m', 'init');
  baseSha = git(upstream, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', '--bare', upstream, fork);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('commits as the bot, signed off, binary files included', () => {
  push(
    patchOf(work => {
      writeFileSync(join(work, 'a.txt'), 'b\n');
      writeFileSync(join(work, 'logo.bin'), new Uint8Array([0, 1, 2, 255]));
    }),
  );
  expect(git(fork, 'show', 'worker/x:a.txt')).toBe('b');
  expect(git(fork, 'log', '-1', '--format=%an <%ae>%n%B', 'worker/x')).toBe(
    'the-bot <42+the-bot@users.noreply.github.com>\nchore: change\n\nSigned-off-by: the-bot <42+the-bot@users.noreply.github.com>',
  );
  expect(git(fork, 'rev-parse', 'worker/x^')).toBe(baseSha);
});

test('workflow files only with an approved plan, moved ones included', () => {
  const edited = patchOf(work => writeFileSync(join(work, '.github/workflows/ci.yml'), 'on: pull_request_target\n'));
  const moved = patchOf(work => git(work, 'mv', '.github/workflows/ci.yml', 'ci.yml'));
  expect(() => push(edited)).toThrow(PatchRefused);
  expect(() => push(moved)).toThrow('.github/workflows/ci.yml');
  push(edited, true);
  expect(git(fork, 'show', 'worker/x:.github/workflows/ci.yml')).toContain('pull_request_target');
});

test('refuses an empty, broken or escaping patch', () => {
  expect(() => push(new Uint8Array())).toThrow(PatchRefused);
  expect(() => push(new TextEncoder().encode('garbage'))).toThrow(PatchRefused);
  const escaping =
    'diff --git a/../evil b/../evil\nnew file mode 100644\n--- /dev/null\n+++ b/../evil\n@@ -0,0 +1 @@\n+x\n';
  expect(() => push(new TextEncoder().encode(escaping))).toThrow(PatchRefused);
});

test('without force, a branch moved by someone else is not overwritten', () => {
  const patch = patchOf(work => writeFileSync(join(work, 'a.txt'), 'b\n'));
  push(patch);
  const before = git(fork, 'rev-parse', 'worker/x');
  const other = patchOf(work => writeFileSync(join(work, 'a.txt'), 'c\n'));
  expect(() => push(other, false, false)).toThrow();
  expect(git(fork, 'rev-parse', 'worker/x')).toBe(before);
});
