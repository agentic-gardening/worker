import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { PatchRefused } from '../src/git/patch-refused';
import { World } from './world';

const repos = (n: number): string[] => Array.from({ length: n }, (_, i) => `acme/r${i}`);
let world: World;

beforeEach(() => {
  spyOn(console, 'log').mockImplementation(() => {});
  spyOn(console, 'error').mockImplementation(() => {});
  world = new World();
});

describe('whole job', () => {
  test('plans, waits for approval, rolls out 1 / 3 / rest, closes the issue', async () => {
    const { github } = world;
    github.label('status/ready');
    github.say('only the active ones please');
    await world.tick();
    expect(github.runs).toHaveLength(1);
    expect(github.runs[0]!.inputs.kind).toBe('plan');
    expect(github.runs[0]!.context.guidance).toEqual(['only the active ones please']);
    expect(github.status).toContain('Planning');

    github.repos.set('acme/old', { archived: true });
    github.finish(world.plan([...repos(6), 'acme/old']));
    await world.tick();
    expect(github.issue.labels).toEqual(['plan/ready']);
    expect(github.pings).toHaveLength(1);
    expect(github.pings[0]).toContain('@benoitf');
    expect(github.status).toContain('| acme/old | ⏭️ skipped |');
    await world.tick();
    expect(github.runs).toHaveLength(1);

    github.label('plan/approved');
    await world.tick();
    expect(github.pings).toHaveLength(0);
    expect(github.issue.labels).toEqual(['status/in-progress']);

    const waves: number[] = [];
    while (github.issue.state === 'OPEN') {
      let opened = 0;
      while (github.runs.some(r => !r.finished)) {
        expect(github.runs.filter(r => !r.finished)).toHaveLength(1);
        github.finish(world.change({ lesson: 'use corepack' }));
        opened++;
        await world.tick();
      }
      waves.push(opened);
      github.pulls.filter(p => p.state === 'open').forEach(p => github.merge(p));
      await world.later();
    }
    expect(waves).toEqual([1, 3, 2]);
    expect(github.pulls).toHaveLength(6);
    expect(github.pulls[0]!.head).toBe('the-bot:worker/acme-tracker-7');
    expect(github.pulls[0]!.body).toContain('Tracking issue: https://github.com/acme/tracker/issues/7');
    expect(world.pushes[0]!.push.targetUrl).toBe('https://github.com/the-bot/r0.git');
    expect(github.issue.labels).toEqual(['status/done']);
    expect(github.status).toContain('Done: 6 merged, 1 skipped.');
    expect(github.status).toContain('- use corepack');
    expect(github.status).toContain('$7.00');
    expect(github.bot()).toHaveLength(1);
    expect(github.variables.size).toBe(0);
  });

  test('a repository that needs nothing is skipped and replaced', async () => {
    await world.approved(repos(3));
    world.github.finish(world.change({ outcome: 'no-change', summary: 'already done' }));
    await world.tick();
    expect(world.github.job.targets.map((t: any) => t.state)).toEqual(['skipped', 'running', 'pending']);
  });
});

describe('trust', () => {
  test.each([
    ['label added by someone else', (w: World) => w.github.label('status/ready', 'mallory')],
    [
      'text edited by someone else',
      (w: World) => {
        w.github.label('status/ready');
        w.github.issue.editor = 'mallory';
      },
    ],
    [
      'title changed by someone else',
      (w: World) => {
        w.github.label('status/ready');
        w.github.issue.renamer = 'mallory';
      },
    ],
    [
      'not assigned',
      (w: World) => {
        w.github.label('status/ready');
        w.github.issue.assignees = [];
      },
    ],
    [
      'private',
      (w: World) => {
        w.github.label('status/ready');
        w.github.issue.isPrivate = true;
      },
    ],
  ])('does not start: %s', async (_, arrange) => {
    arrange(world);
    await world.tick();
    expect(world.github.runs).toHaveLength(0);
    expect(world.github.variables.size).toBe(0);
  });

  test('an approval by someone else is ignored', async () => {
    world.github.label('status/ready');
    await world.tick();
    world.github.finish(world.plan(repos(2)));
    await world.tick();
    world.github.label('plan/approved', 'mallory');
    await world.tick();
    expect(world.github.job.phase).toBe('awaiting-approval');
  });

  test('comments count only when written and edited by trusted people', async () => {
    await world.approved(repos(2));
    world.github.finish(world.change({ outcome: 'blocked', summary: 'no idea' }));
    await world.tick();
    expect(world.github.job.phase).toBe('blocked');
    world.github.say('skip', 'mallory');
    const forged = world.github.say('skip');
    forged.updated_at = 'later';
    forged.editor = 'mallory';
    await world.tick();
    expect(world.github.job.phase).toBe('blocked');
    forged.editor = 'benoitf';
    await world.tick();
    expect(world.github.job.targets[0].state).toBe('skipped');
  });

  test('an edit by someone else during the rollout blocks until accepted, then plans again', async () => {
    await world.piloted(repos(2));
    world.github.issue.body = 'Something else';
    world.github.issue.editor = 'mallory';
    await world.tick();
    expect(world.github.job.blocked.kind).toBe('edited');
    world.github.say('fine');
    await world.tick();
    expect(world.github.runs.at(-1)!.inputs.kind).toBe('plan');
    expect(world.github.runs.at(-1)!.context.targets).toHaveLength(1);
  });
});

describe('pull requests', () => {
  test('maintainer feedback is handled, other comments are not', async () => {
    await world.piloted(repos(2));
    const pull = world.github.pulls[0]!;
    const where = `acme/r0#${pull.number}`;
    world.github.say('do something else', 'mallory', where, 'CONTRIBUTOR');
    await world.later();
    expect(world.github.runs).toHaveLength(2);
    await world.clock.sleep(60_000);
    const at = world.clock.stamp();
    pull.reviews.push({
      id: 1,
      user: { login: 'maint' },
      author_association: 'MEMBER',
      state: 'CHANGES_REQUESTED',
      body: '',
      submitted_at: at,
    });
    // drafted long before the review was submitted
    pull.inline.push({
      pull_request_review_id: 1,
      user: { login: 'maint' },
      author_association: 'MEMBER',
      path: 'a.ts',
      line: 3,
      diff_hunk: '@@',
      body: 'rename this',
      created_at: '2026-01-01T00:00:00Z',
    });
    await world.later();
    const run = world.github.runs.at(-1)!;
    expect(run.inputs).toMatchObject({ kind: 'revise', source: 'the-bot/r0', ref: 'worker/acme-tracker-7' });
    expect(run.context.feedback).toHaveLength(2);
    expect(run.context.feedback[1].text).toContain('rename this');
    world.github.finish(world.change({ reply: 'Renamed.' }));
    await world.tick();
    expect(world.pushes.at(-1)!.push.force).toBe(false);
    expect(world.github.bot(where)).toEqual(['Renamed.']);
    await world.later();
    expect(world.github.runs).toHaveLength(3);
  });

  test('thanks needs no commit and no reply', async () => {
    await world.piloted(repos(1));
    const where = `acme/r0#${world.github.pulls[0]!.number}`;
    await world.clock.sleep(60_000);
    world.github.say('thanks!', 'maint', where, 'OWNER');
    await world.later();
    world.github.finish(world.change({ outcome: 'no-change' }));
    await world.later();
    expect(world.github.bot(where)).toHaveLength(0);
    expect(world.pushes).toHaveLength(1);
    expect(world.github.runs).toHaveLength(3);
  });

  test('red CI: three fixes with the logs, then asks', async () => {
    await world.piloted(repos(1));
    world.github.pulls[0]!.checks.push({
      id: 5,
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      details_url: 'u',
      app: { slug: 'github-actions' },
    });
    for (let i = 1; i <= 3; i++) {
      await world.later();
      expect(world.github.runs.at(-1)!.context.ci_failures[0].log).toBe('boom at line 3');
      world.github.finish(world.change());
      await world.tick();
      expect(world.github.job.targets[0].ciAttempts).toBe(i);
    }
    await world.later();
    expect(world.github.job.blocked.kind).toBe('ci');
    world.github.say('the cache is stale');
    await world.tick();
    expect(world.github.runs.at(-1)!.context.guidance).toEqual(['the cache is stale']);
    world.github.finish(world.change({ outcome: 'no-change', summary: 'unrelated' }));
    await world.tick();
    expect(world.github.status).toContain('No fix found for acme/r0 (ci): unrelated');
  });

  test('a conflict redoes the change on the same pull request', async () => {
    await world.piloted(repos(1));
    world.github.pulls[0]!.mergeable = false;
    await world.later();
    expect(world.github.runs.at(-1)!.context.previous_diff).toContain('diff cut here');
    world.github.finish(world.change());
    await world.tick();
    expect(world.pushes.at(-1)!.push.force).toBe(true);
    expect(world.github.pulls).toHaveLength(1);
  });

  test('closed without merging pauses everything; any answer goes on without it', async () => {
    await world.piloted(repos(2));
    world.github.pulls[0]!.state = 'closed';
    await world.later();
    expect(world.github.issue.labels).toEqual(['status/blocked']);
    expect(world.github.pings[0]).toContain('closed without being merged');
    world.github.say('ok, go on');
    await world.tick();
    expect(world.github.pings).toHaveLength(0);
    expect(world.github.job.targets.map((t: any) => t.state)).toEqual(['skipped', 'running']);
  });

  test('silence pings once, continue goes on', async () => {
    await world.piloted(repos(2));
    await world.clock.sleep(5 * 24 * 3600_000);
    await world.later();
    expect(world.github.pings[0]).toContain('no activity for 5 days');
    await world.later();
    expect(world.github.pings).toHaveLength(1);
    world.github.say('continue');
    await world.tick();
    expect(world.github.job.targets[1].state).toBe('running');
  });

  test('a push by someone else is never overwritten', async () => {
    await world.piloted(repos(1));
    const pull = world.github.pulls[0]!;
    pull.statuses.push({ context: 'ci', state: 'error' });
    await world.later();
    pull.sha = 'b'.repeat(40);
    world.github.commits.set(pull.sha, { parent: 'a'.repeat(40), email: 'maint@example.com' });
    world.github.finish(world.change());
    await world.tick();
    expect(world.pushes).toHaveLength(1);
    expect(world.github.status).toContain('someone else pushed');
  });
});

describe('failures', () => {
  test('a question blocks, the answer plans again', async () => {
    world.github.label('status/ready');
    await world.tick();
    world.github.finish(world.plan([], { question: 'Which node version, @everyone?' }));
    await world.tick();
    expect(world.github.pings[0]).toContain('Which node version');
    expect(world.github.pings[0]).not.toContain('@everyone');
    world.github.say('24');
    await world.tick();
    expect(world.github.runs.at(-1)!.context.guidance).toEqual(['24']);
    world.github.finish(world.plan([], { repos: ['acme/nowhere', 'bad name'] }));
    await world.tick();
    expect(world.github.status).toContain('no repository to change');
    expect(world.github.job.targets.map((t: any) => t.reason)).toEqual([
      'repository not found',
      'not a repository name',
    ]);
  });

  test('quota: tries again after 30 minutes', async () => {
    world.github.label('status/ready');
    await world.tick();
    world.github.finish(undefined, { status: 'quota', error: '429' });
    await world.tick();
    await world.tick();
    expect(world.github.runs).toHaveLength(1);
    expect(world.github.status).toContain('quota is used up');
    await world.clock.sleep(30 * 60_000);
    await world.tick();
    expect(world.github.runs).toHaveLength(2);
  });

  test('two failed runs block with a link', async () => {
    await world.approved(repos(1));
    world.github.finish(undefined, { status: 'failed', error: 'crash' });
    await world.tick();
    expect(world.github.job.phase).toBe('rollout');
    world.github.finish({ outcome: 'nonsense' });
    await world.tick();
    expect(world.github.job.phase).toBe('blocked');
    expect(world.github.pings[0]).toContain('actions/runs/');
  });

  test('a refused patch blocks at once, a failed push is tried twice with the same result', async () => {
    await world.approved(repos(2));
    world.pushError = new PatchRefused('edits workflows');
    world.github.finish(world.change());
    await world.tick();
    expect(world.github.pings[0]).toContain('edits workflows');
    world.github.say('try again');
    await world.tick();
    world.pushError = new Error('network');
    world.github.finish(world.change());
    await world.tick();
    expect(world.github.job).toMatchObject({ phase: 'rollout', failures: 1 });
    world.pushError = undefined;
    await world.tick();
    expect(world.github.pulls).toHaveLength(1);
    expect(world.github.runs).toHaveLength(3);
  });

  test('a temporary error when starting is retried, a permanent one blocks', async () => {
    world.github.label('status/ready');
    world.github.failNext = { match: /dispatches/, status: 502 };
    await world.tick();
    expect(world.github.job.phase).toBe('planning');
    for (let i = 0; i < 3; i++) await world.tick();
    expect(world.github.runs).toHaveLength(1);
    world.github.finish(undefined, { status: 'failed' });
    world.github.failNext = { match: /dispatches/, status: 403 };
    await world.tick();
    expect(world.github.job.phase).toBe('blocked');
  });

  test('a text too long for the run blocks', async () => {
    world.github.issue.body = 'x'.repeat(60_001);
    world.github.label('status/ready');
    await world.tick();
    expect(world.github.pings[0]).toContain('too long');
  });

  test('a job too large for a variable blocks instead of losing data', async () => {
    await world.approved(repos(1));
    for (let i = 0; i < 13; i++) world.github.say('y'.repeat(4000));
    world.github.finish(world.change());
    await world.tick();
    expect(world.github.job.blocked.reason).toContain('48 KB');
  });

  test('works without permission to label', async () => {
    world.github.label('status/ready');
    await world.tick();
    world.github.canLabel = false;
    world.github.finish(world.plan(repos(1)));
    await world.tick();
    expect(world.github.status).toContain('Plan ready');
  });
});

describe('end', () => {
  test.each([
    [
      'closed',
      (w: World) => {
        w.github.issue.state = 'CLOSED';
      },
      'the issue was closed',
    ],
    [
      'unassigned',
      (w: World) => {
        w.github.issue.assignees = [];
      },
      'the worker was unassigned',
    ],
    [
      'made private',
      (w: World) => {
        w.github.issue.isPrivate = true;
      },
      'now private',
    ],
  ])('%s: cancels the run and forgets the job', async (_, arrange, text) => {
    await world.approved(repos(1));
    arrange(world);
    await world.tick();
    expect(world.github.runs.at(-1)!.cancelled).toBe(true);
    expect(world.github.status).toContain(text);
    expect(world.github.variables.size).toBe(0);
  });
});

describe('unusual', () => {
  test('CI logs that have expired do not stop the fix', async () => {
    await world.piloted(repos(1));
    world.github.pulls[0]!.checks.push({
      id: 5,
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      details_url: 'u',
      app: { slug: 'github-actions' },
    });
    world.github.failNext = { match: /logs$/, status: 410 };
    await world.later();
    expect(world.github.runs.at(-1)!.context.ci_failures[0].log).toBe('(log not available)');
  });

  test('CI logs that fail for another reason are read again later', async () => {
    await world.piloted(repos(1));
    world.github.pulls[0]!.checks.push({
      id: 5,
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      details_url: 'u',
      app: { slug: 'github-actions' },
    });
    world.github.failNext = { match: /logs$/, status: 500 };
    await world.later();
    expect(world.github.runs).toHaveLength(2);
    await world.tick();
    expect(world.github.runs.at(-1)!.context.ci_failures[0].log).toBe('boom at line 3');
  });

  test('waits for a fork that is still being created', async () => {
    await world.approved(repos(1));
    world.github.failNext = { match: /^GET .*branches$/, status: 404 };
    world.github.finish(world.change());
    await world.tick();
    expect(world.github.pulls).toHaveLength(1);
  });

  test('a fork that never becomes ready blocks, without pushing', async () => {
    await world.approved(repos(1));
    world.github.forkReady = false;
    world.github.finish(world.change());
    await world.tick();
    expect(world.github.job.phase).toBe('rollout');
    await world.tick();
    expect(world.github.job.blocked.reason).toContain('is not ready');
    expect(world.pushes).toHaveLength(0);
  });

  test('a GitHub error while publishing is tried again', async () => {
    await world.approved(repos(1));
    world.github.failNext = { match: /^GET .*branches$/, status: 500 };
    world.github.finish(world.change());
    await world.tick();
    expect(world.github.pulls).toHaveLength(0);
    await world.tick();
    expect(world.github.pulls).toHaveLength(1);
  });

  test('a GitHub error while checking a repository does not drop it from the plan', async () => {
    world.github.label('status/ready');
    await world.tick();
    world.github.finish(world.plan(repos(1)));
    world.github.failNext = { match: /^GET .repos.acme.r0$/, status: 500 };
    await world.tick();
    expect(world.github.job.phase).toBe('planning');
    await world.tick();
    expect(world.github.job).toMatchObject({ phase: 'awaiting-approval', costUsd: 1 });
    expect(world.github.job.targets[0].state).toBe('pending');
  });

  test('a dry run leaves a finished result for the real worker', async () => {
    await world.approved(repos(1));
    world.github.finish(world.change());
    const before = world.github.variables.get('JOB_9001');
    const sent = world.github.requests.length;
    await (await world.start(['--once', '--dry-run'])).run();
    const writes = world.github.requests.slice(sent).filter(r => !r.startsWith('GET') && r !== 'POST /graphql');
    expect(writes).toEqual([]);
    expect(world.github.variables.get('JOB_9001')).toBe(before);
    expect(world.pushes).toHaveLength(0);
  });

  test('a run that can no longer be cancelled does not keep the job alive', async () => {
    await world.approved(repos(1));
    world.github.issue.state = 'CLOSED';
    world.github.failNext = { match: /cancel$/, status: 409 };
    await world.tick();
    expect(world.github.variables.size).toBe(0);
  });

  test('an issue whose repository was renamed is not started twice', async () => {
    world.github.label('status/ready');
    await world.tick();
    world.github.variables.set('JOB_9001', JSON.stringify({ ...world.github.job, repo: 'old-name' }));
    await world.tick();
    expect(world.github.variables.size).toBe(1);
    expect(world.github.runs).toHaveLength(1);
  });
});

describe('restart', () => {
  test('a new process at every step repeats nothing', async () => {
    const { github } = world;
    github.label('status/ready');
    await world.tick(true);
    await world.tick(true);
    github.finish(world.plan(repos(1)));
    await world.tick(true);
    await world.tick(true);
    github.label('plan/approved');
    await world.tick(true);
    await world.tick(true);
    expect(github.runs).toHaveLength(2);
    github.finish(world.change());
    await world.tick(true);
    github.merge(github.pulls[0]!);
    await world.tick(true);
    expect(github.pulls).toHaveLength(1);
    expect(github.bot()).toHaveLength(1);
    expect(github.issue.state).toBe('CLOSED');
  });

  test('killed after the dispatch, before saving the run id', async () => {
    await world.approved(repos(1));
    const job = world.github.job;
    delete job.run.id;
    world.github.variables.set('JOB_9001', JSON.stringify(job));
    await world.tick(true);
    expect(world.github.runs).toHaveLength(2);
    expect(world.github.job.run.id).toBe(world.github.runs[1]!.id);
  });

  test('killed after opening the pull request, or after pushing a fix', async () => {
    await world.approved(repos(1));
    const before = world.github.variables.get('JOB_9001')!;
    world.github.finish(world.change());
    await world.tick();
    world.github.variables.set('JOB_9001', before);
    await world.tick(true);
    expect(world.github.pulls).toHaveLength(1);

    const pull = world.github.pulls[0]!;
    pull.statuses.push({ context: 'ci', state: 'failure' });
    await world.later();
    pull.sha = 'c'.repeat(40);
    world.github.commits.set(pull.sha, { parent: 'a'.repeat(40), email: '42+the-bot@users.noreply.github.com' });
    const pushes = world.pushes.length;
    world.github.finish(world.change());
    await world.tick(true);
    expect(world.pushes).toHaveLength(pushes);
    expect(world.github.job.targets[0].ciAttempts).toBe(1);
  });
});

describe('loop', () => {
  test('runs until the deadline, survives errors, starts its successor', async () => {
    world.github.failNext = { match: /variables/, status: 500 };
    const worker = await world.start([], { LOOP_MINUTES: '5' });
    await worker.run();
    expect(world.github.requests.filter(r => r.endsWith('/variables'))).toHaveLength(5);
    expect(world.github.requests).toContain('PUT /repos/agentic-gardening/worker/actions/workflows/loop.yml/enable');
    expect(world.github.loops).toEqual(['main']);
  });

  test('dry run writes nothing', async () => {
    world.github.label('status/ready');
    const worker = await world.start(['--once', '--dry-run']);
    await worker.run();
    expect(world.github.requests.filter(r => !r.startsWith('GET') && r !== 'POST /graphql')).toEqual([]);
  });
});
