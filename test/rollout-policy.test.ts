import { expect, test } from 'bun:test';

import { JobTransitions } from '../src/job/job-transitions';
import type { Action, Job, Observation, PullObservation, TargetState } from '../src/job/model';
import { RolloutPolicy } from '../src/job/rollout-policy';

const NOW = new Date('2027-01-10T12:00:00Z');
const RECENT = '2027-01-10T11:00:00Z';
const policy = new RolloutPolicy();
const transitions = new JobTransitions();

function job(states: TargetState[], over: Partial<Job> = {}): Job {
  return {
    issueId: 1,
    owner: 'o',
    repo: 'tracker',
    number: 7,
    title: 't',
    phase: 'rollout',
    textHash: 'h',
    approved: true,
    planPostedAt: '2027-01-09T00:00:00Z',
    lessons: [],
    guidance: [],
    commentSeen: 0,
    runCount: 0,
    failures: 0,
    costUsd: 0,
    targets: states.map((state, i) => ({ repo: `o/r${i}`, state, pr: i, ciAttempts: 0, feedbackSeen: RECENT })),
    ...over,
  };
}
const pull = (over: Partial<PullObservation> = {}): PullObservation => ({
  state: 'open',
  conflict: false,
  ci: 'green',
  updatedAt: RECENT,
  ...over,
});
function next(j: Job, over: Partial<Observation> = {}, busy = false): Action {
  const pulls = Object.fromEntries(j.targets.filter(t => t.state === 'pr-open').map(t => [t.repo, pull()]));
  return policy.decide(
    j,
    { open: true, assigned: true, textHash: 'h', textTrusted: true, comments: [], pulls, ...over },
    NOW,
    busy,
  );
}

test('20 repositories: 1, then 3, then 16, only once the whole wave is merged', () => {
  const j = job(Array<TargetState>(20).fill('pending'));
  const openAll = (): number => {
    for (let opened = 0; ; opened++) {
      const action = next(j);
      if (action.type !== 'run') return opened;
      transitions.target(j, action.repo).state = 'pr-open';
    }
  };
  const merge = (count: number): void =>
    j.targets
      .filter(t => t.state === 'pr-open')
      .slice(0, count)
      .forEach(t => {
        t.state = 'merged';
      });
  expect(openAll()).toBe(1);
  merge(1);
  expect(openAll()).toBe(3);
  merge(2);
  expect(openAll()).toBe(0);
  merge(1);
  expect(openAll()).toBe(16);
  merge(16);
  expect(next(j)).toEqual({ type: 'finish' });
});

test('a skipped repository is not acceptance', () => {
  expect(next(job(['skipped', 'pending', 'pending']))).toMatchObject({ type: 'run', repo: 'o/r1' });
  expect(next(job(['skipped', 'pr-open', 'pending'])).type).toBe('wait');
});

test('approval must be newer than the plan, and for the text that was planned', () => {
  const j = job(['pending'], { phase: 'awaiting-approval', approved: false });
  expect(next(j, { approvedAt: '2027-01-08T00:00:00Z' }).type).toBe('wait');
  const lgtm = { approvedAt: RECENT, comments: [{ id: 1, body: 'LGTM' }] };
  expect(next(j, lgtm).type).toBe('approve');
  expect(next(j, { ...lgtm, textHash: 'new' }).type).toBe('comments');
});

test('feedback waits until the reviewer is done, and comes before a conflict', () => {
  const j = job(['pr-open']);
  expect(next(j, { pulls: { 'o/r0': pull({ feedbackAt: '2027-01-10T11:58:00Z' }) } }).type).toBe('wait');
  expect(next(j, { pulls: { 'o/r0': pull({ feedbackAt: RECENT, conflict: true }) } })).toMatchObject({
    kind: 'revise',
    reason: 'feedback',
  });
});

test('one Claude run at a time, but a closed pull request blocks at once', () => {
  expect(next(job(['pending']), {}, true).type).toBe('wait');
  expect(next(job(['closed', 'pending']), {}, true)).toMatchObject({ type: 'block', kind: 'closed' });
});

test('retry after a closed pull request starts again', () => {
  const j = job(['closed'], { phase: 'blocked', blocked: { kind: 'closed', reason: '', repo: 'o/r0' } });
  transitions.applyComment(j, 'retry', 'h');
  expect(j.targets[0]).toMatchObject({ state: 'pending', ciAttempts: 0 });
  expect(j.guidance).toEqual([]);
});

test('a comment on a plan asks for a new one, which keeps started repositories', () => {
  const j = job(['merged', 'pending'], { phase: 'awaiting-approval' });
  transitions.applyComment(j, 'leave r1 out', 'h');
  expect(j.phase).toBe('planning');
  const targets = transitions.mergeTargets(
    j.targets,
    ['O/r0', 'o/r5', 'o/r5'],
    [{ repo: 'o/r1', reason: 'asked' }],
    RECENT,
  );
  expect(targets.map(t => [t.repo, t.state])).toEqual([
    ['o/r0', 'merged'],
    ['o/r5', 'pending'],
    ['o/r1', 'skipped'],
  ]);
});

test('an unknown repository is an error', () => {
  expect(() => transitions.target(job([]), 'o/x')).toThrow('not a target');
});
