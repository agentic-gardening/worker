import { describe, expect, test } from 'bun:test';

import { ResultParser } from '../src/claude/result-parser';
import { CiEvaluator, type CheckRun } from '../src/github/ci-evaluator';
import { Clock } from '../src/runtime/clock';
import { WorkerConfig } from '../src/runtime/worker-config';

describe('WorkerConfig', () => {
  const env = { BOT_TOKEN: 't', TRUSTED_LOGINS: ' a, b ,' };
  test('reads the environment', () => {
    const config = WorkerConfig.fromEnv({ ...env, GITHUB_REPOSITORY: 'x/y' }, ['--dry-run']);
    expect(config).toMatchObject({
      trustedLogins: ['a', 'b'],
      home: { owner: 'x', repo: 'y' },
      loopMs: 330 * 60_000,
      once: false,
      dryRun: true,
    });
  });
  test.each([
    [{ ...env, BOT_TOKEN: '' }, 'BOT_TOKEN'],
    [{ ...env, TRUSTED_LOGINS: ' , ' }, 'TRUSTED_LOGINS'],
    [{ ...env, LOOP_MINUTES: 'soon' }, 'LOOP_MINUTES'],
    [{ ...env, RUNNER_REPOSITORY: 'nope' }, 'invalid repository'],
  ])('rejects bad values %#', (bad, message) => {
    expect(() => WorkerConfig.fromEnv(bad, [])).toThrow(message);
  });
});

describe('ResultParser', () => {
  const parser = new ResultParser();
  const change = { outcome: 'changed', title: 'a\nb', body: '', summary: '', reply: '', lesson: '' };
  const plan = { question: '', summary: '', approach: '', repos: ['a/b'], skipped: [], touches_workflows: 'yes' };
  const ok = (output: unknown, base_sha = 'a'.repeat(40)): object => ({ status: 'ok', output, base_sha });
  test('accepts valid output', () => {
    expect(parser.parse('implement', ok(change)).change?.title).toBe('a');
    expect(parser.parse('plan', ok(plan)).plan?.touches_workflows).toBe(false);
  });
  test.each([
    ['plan', ok(null)],
    ['plan', ok({ ...plan, summary: 1 })],
    ['plan', ok({ ...plan, repos: [1] })],
    ['plan', ok({ ...plan, skipped: [{}] })],
    ['revise', ok({ ...change, outcome: 'merged' })],
    ['revise', ok({ ...change, reply: null })],
    ['revise', ok(change, '--upload-pack=x')],
    ['revise', { status: 'great' }],
    ['revise', null],
  ] as const)('rejects invalid output %#', (kind, raw) => {
    expect(parser.parse(kind, raw).status).toBe('failed');
  });
});

describe('CiEvaluator', () => {
  const ci = new CiEvaluator();
  const run = (conclusion: string | null, status = 'completed'): CheckRun => ({ id: 1, name: 'n', status, conclusion });
  test.each([
    [[], [], 'green'],
    [[run('success'), run('skipped'), run('cancelled')], [], 'green'],
    [[run('failure'), run(null, 'in_progress')], [], 'pending'],
    [[run('action_required')], [], 'pending'],
    [[run('timed_out')], [], 'red'],
    [[run('success')], [{ context: 'c', state: 'pending' }], 'pending'],
    [[], [{ context: 'c', state: 'error' }], 'red'],
  ] as const)('case %#', (runs, statuses, expected) => {
    expect(ci.evaluate([...runs], [...statuses])).toBe(expected);
  });
});

test('Clock', async () => {
  const clock = new Clock();
  const before = clock.now().getTime();
  await clock.sleep(5);
  expect(clock.now().getTime()).toBeGreaterThanOrEqual(before + 4);
});
