import { inject, injectable } from 'inversify';

import { CommentService } from '../github/comment-service';
import { type Issue, IssueService } from '../github/issue-service';
import { LabelService } from '../github/label-service';
import { Clock } from '../runtime/clock';
import { Logger } from '../runtime/logger';
import { JobBlocker } from './job-blocker';
import { type DetailedObservation, JobObserver } from './job-observer';
import { JobStore } from './job-store';
import { JobTransitions } from './job-transitions';
import type { Action, Job, Target } from './model';
import { RolloutPolicy } from './rollout-policy';
import { RunCoordinator } from './run-coordinator';
import { StatusReporter } from './status-reporter';

/** Moves one job as far as it can go now. */
@injectable()
export class JobProcessor {
  constructor(
    @inject(IssueService) private readonly issues: IssueService,
    @inject(CommentService) private readonly comments: CommentService,
    @inject(LabelService) private readonly labels: LabelService,
    @inject(JobObserver) private readonly observer: JobObserver,
    @inject(RolloutPolicy) private readonly policy: RolloutPolicy,
    @inject(RunCoordinator) private readonly runs: RunCoordinator,
    @inject(JobTransitions) private readonly transitions: JobTransitions,
    @inject(JobBlocker) private readonly blocker: JobBlocker,
    @inject(StatusReporter) private readonly status: StatusReporter,
    @inject(JobStore) private readonly store: JobStore,
    @inject(Clock) private readonly clock: Clock,
    @inject(Logger) private readonly logger: Logger,
  ) {}

  /** `claudeBusy` is asked again before each action. Returns false when the job is over. */
  async process(job: Job, claudeBusy: () => boolean): Promise<boolean> {
    const issue = await this.issues.get(job);
    if (issue.isPrivate) {
      await this.end(job, issue, 'the repository is now private');
      return false;
    }
    if (issue.open && issue.assigned) {
      await this.runs.collect(job, issue);
      await this.store.save(job);
    }
    const obs = await this.observer.observe(job, issue);
    this.policy.reconcile(job, obs);

    for (;;) {
      const action = this.policy.decide(job, obs, this.clock.now(), claudeBusy());
      if (action.type === 'wait') break;
      this.logger.info(`action: ${JSON.stringify(action).slice(0, 300)}`, job);
      if (action.type === 'cancel' || action.type === 'finish') {
        await this.end(job, issue, action.type === 'cancel' ? action.reason : undefined);
        return false;
      }
      await this.perform(job, issue, obs, action);
      await this.store.save(job);
    }
    await this.status.show(job, issue);
    return true;
  }

  async blockTooLarge(job: Job): Promise<void> {
    const last = this.store.lastSaved(job);
    if (last.phase === 'blocked') return;
    const reason =
      'This job no longer fits in the 48 KB of a repository variable. Please split it into several issues.';
    await this.blocker.block(last, await this.issues.get(last), 'failure', reason);
    await this.store.save(last);
  }

  private async perform(
    job: Job,
    issue: Issue,
    obs: DetailedObservation,
    action: Exclude<Action, { type: 'wait' | 'cancel' | 'finish' }>,
  ): Promise<void> {
    switch (action.type) {
      case 'run':
        await this.runs.start(job, issue, action, obs.pulls[action.repo ?? '']);
        return;
      case 'block':
        await this.blocker.block(job, issue, action.kind, action.reason, action.repo);
        return;
      case 'approve':
        this.transitions.approve(job);
        await this.comments.clearPings(job);
        return;
      case 'replan':
        this.transitions.replan(job, issue.title, obs.textHash);
        return;
      case 'comments':
        for (const comment of obs.comments) {
          this.transitions.applyComment(job, comment.body, obs.textHash);
          job.commentSeen = Math.max(job.commentSeen, comment.id);
        }
        obs.comments = [];
        await this.comments.clearPings(job);
        return;
      case 'ping-silence': {
        const target = this.transitions.target(job, action.repo);
        const url = `https://github.com/${target.repo}/pull/${target.pr}`;
        await this.comments.ping(
          job,
          issue.author,
          `${url} has had no activity for 5 days, so the rollout is waiting. Reply \`continue\` to go on without waiting for it.`,
        );
        target.silencePinged = true;
      }
    }
  }

  private async end(job: Job, issue: Issue, cancelled?: string): Promise<void> {
    // a complete job found closed: a previous process was killed just before deleting it
    const reason = job.approved && this.policy.isComplete(job) ? undefined : cancelled;
    const text = this.finalText(job, reason);
    this.logger.info(text, job);
    await this.runs.cancel(job);
    await this.status.showFinal(job, text);
    if (!reason) {
      await this.labels.set(issue, 'done');
      if (issue.open) await this.issues.close(job);
    }
    await this.store.delete(job);
  }

  private finalText(job: Job, reason?: string): string {
    const count = (state: Target['state']): number => job.targets.filter(t => t.state === state).length;
    if (!reason) return `Done: ${count('merged')} merged, ${count('skipped')} skipped.`;
    const open = count('pr-open');
    return `Stopped: ${reason}.${open > 0 ? ` ${open} pull request(s) left open.` : ''}`;
  }
}
