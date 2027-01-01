import { injectable } from 'inversify';

import type { Action, Job, Observation, Target } from './model';

/** Decides what happens next, from the saved job and what GitHub shows. No I/O here. */
@injectable()
export class RolloutPolicy {
  static readonly MAX_CI_ATTEMPTS = 3;
  static readonly SILENCE_MS = 5 * 24 * 3600_000;
  /** let a reviewer finish writing before acting */
  static readonly FEEDBACK_SETTLE_MS = 5 * 60_000;

  /** 1 repository until one is accepted, then 4 in total (1 + 3), then all. */
  limit(accepted: number): number {
    if (accepted >= 4) return Infinity;
    return accepted >= 1 ? 4 : 1;
  }

  isAccepted(target: Target): boolean {
    return target.state === 'merged' || (target.state === 'pr-open' && target.accepted === true);
  }

  /** Every repository reached its end. */
  isComplete(job: Job): boolean {
    return job.targets.length > 0 && job.targets.every(t => t.state === 'merged' || t.state === 'skipped');
  }

  /** Copies what GitHub says about the pull requests into the job. */
  reconcile(job: Job, obs: Observation): void {
    for (const target of job.targets) {
      const pull = obs.pulls[target.repo];
      if (target.state !== 'pr-open' || !pull) continue;
      target.ci = pull.ci;
      if (pull.state !== 'open') target.state = pull.state;
    }
  }

  /** `claudeBusy`: a Claude run is active, in this job or another one. */
  decide(job: Job, obs: Observation, now: Date, claudeBusy: boolean): Action {
    if (!obs.open) return { type: 'cancel', reason: 'the issue was closed' };
    if (!obs.assigned) return { type: 'cancel', reason: 'the worker was unassigned' };
    const canRun = !claudeBusy && !(job.retryAt && new Date(job.retryAt) > now);

    // Approval first: a "looks good" comment next to the label must not trigger a new plan.
    const approved = obs.approvedAt && job.planPostedAt && obs.approvedAt > job.planPostedAt;
    if (job.phase === 'awaiting-approval' && approved && obs.textHash === job.textHash) return { type: 'approve' };
    if (obs.comments.length > 0 && !job.run) return { type: 'comments' };
    if (job.phase === 'blocked') return { type: 'wait' };

    if (obs.textHash !== job.textHash && !job.run) {
      if (obs.textTrusted || obs.textHash === job.acceptedHash) return { type: 'replan' };
      return {
        type: 'block',
        kind: 'edited',
        reason:
          'The issue was edited by someone who is not a trusted login. Reply to accept the new text and plan again.',
      };
    }

    if (job.phase === 'planning') return canRun ? { type: 'run', kind: 'plan', reason: 'plan' } : { type: 'wait' };

    if (job.phase === 'awaiting-approval') return { type: 'wait' };

    return this.decideRollout(job, obs, now, canRun);
  }

  private decideRollout(job: Job, obs: Observation, now: Date, canRun: boolean): Action {
    const busyRepo = job.run?.repo;
    const openPulls = job.targets.filter(t => t.state === 'pr-open' && t.repo !== busyRepo);

    const closed = job.targets.find(t => t.state === 'closed');
    if (closed) {
      return {
        type: 'block',
        kind: 'closed',
        repo: closed.repo,
        reason: `The pull request on ${closed.repo} was closed without being merged. Reply \`retry\` to open a new one, or anything else to skip this repository and continue.`,
      };
    }

    for (const target of openPulls) {
      const pull = obs.pulls[target.repo];
      if (!pull) continue;
      const exhausted = pull.ci === 'red' && target.ciAttempts >= RolloutPolicy.MAX_CI_ATTEMPTS;
      const settled =
        pull.feedbackAt && now.getTime() - Date.parse(pull.feedbackAt) >= RolloutPolicy.FEEDBACK_SETTLE_MS;
      if (exhausted && !pull.feedbackAt) {
        return {
          type: 'block',
          kind: 'ci',
          repo: target.repo,
          reason: `CI is still red on ${target.repo} after ${RolloutPolicy.MAX_CI_ATTEMPTS} attempts. Reply with advice to try again, or \`skip\` to leave this repository out.`,
        };
      }
      if (canRun && settled) return { type: 'run', kind: 'revise', reason: 'feedback', repo: target.repo };
      if (canRun && pull.conflict) return { type: 'run', kind: 'implement', reason: 'conflict', repo: target.repo };
      if (canRun && pull.ci === 'red' && !exhausted)
        return { type: 'run', kind: 'revise', reason: 'ci', repo: target.repo };
    }

    for (const target of openPulls) {
      const pull = obs.pulls[target.repo];
      if (pull && !target.silencePinged && now.getTime() - Date.parse(pull.updatedAt) >= RolloutPolicy.SILENCE_MS) {
        return { type: 'ping-silence', repo: target.repo };
      }
    }

    if (this.isComplete(job)) return { type: 'finish' };

    const accepted = job.targets.filter(t => this.isAccepted(t)).length;
    const inFlight = job.targets.filter(
      t => (t.state === 'running' || t.state === 'pr-open') && !this.isAccepted(t),
    ).length;
    const next = job.targets.find(t => t.state === 'pending');
    if (next && canRun && accepted + inFlight < this.limit(accepted)) {
      return { type: 'run', kind: 'implement', reason: 'rollout', repo: next.repo };
    }
    return { type: 'wait' };
  }
}
