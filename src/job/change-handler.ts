import { inject, injectable } from 'inversify';

import { PatchRefused } from '../git/patch-refused';
import type { Issue } from '../github/issue-service';
import { PullRequestService } from '../github/pull-request-service';
import { ChangePublisher, type ChangeResult } from './change-publisher';
import { JobBlocker } from './job-blocker';
import { JobStore } from './job-store';
import { JobTransitions } from './job-transitions';
import type { Job, Run, Target } from './model';

/** Uses the change Claude made in one repository. */
@injectable()
export class ChangeHandler {
  private static readonly MAX_PUBLISH_FAILURES = 2;

  constructor(
    @inject(ChangePublisher) private readonly publisher: ChangePublisher,
    @inject(PullRequestService) private readonly pulls: PullRequestService,
    @inject(JobTransitions) private readonly transitions: JobTransitions,
    @inject(JobBlocker) private readonly blocker: JobBlocker,
    @inject(JobStore) private readonly store: JobStore,
  ) {}

  async handle(job: Job, issue: Issue, run: Run, result: ChangeResult): Promise<void> {
    const target = this.transitions.target(job, run.repo);
    const { change } = result;
    switch (change.outcome) {
      case 'blocked':
        await this.giveUp(job, issue, target, `I'm stuck on ${target.repo}: ${change.summary}`);
        return;
      case 'no-change':
        if (!(await this.noChange(job, issue, run, target, change.summary))) return;
        break;
      case 'changed':
        if (!(await this.changed(job, issue, run, target, result))) return;
    }
    this.pulls.forget(target);
    if (run.kind === 'revise' && change.reply.trim()) {
      // saved first: if this process is killed, a missing reply is better than a repeated one
      await this.store.save(job);
      await this.pulls.reply(target, change.reply);
    }
  }

  /** False when the job is now blocked. */
  private async noChange(job: Job, issue: Issue, run: Run, target: Target, summary: string): Promise<boolean> {
    if (run.reason === 'ci' || run.reason === 'conflict') {
      await this.giveUp(job, issue, target, `No fix found for ${target.repo} (${run.reason}): ${summary}`);
      return false;
    }
    this.transitions.clearRun(job);
    job.failures = 0;
    if (run.reason === 'feedback') {
      target.feedbackSeen = run.feedbackUntil!;
    } else {
      target.state = 'skipped';
      target.reason = summary.slice(0, 300);
    }
    return true;
  }

  private async changed(job: Job, issue: Issue, run: Run, target: Target, result: ChangeResult): Promise<boolean> {
    try {
      await this.publisher.publish(job, target, run, result);
    } catch (error) {
      // the run is kept: the same result is tried again at the next iteration
      if (!(error instanceof PatchRefused) && ++job.failures < ChangeHandler.MAX_PUBLISH_FAILURES) throw error;
      const message = error instanceof Error ? error.message : String(error);
      await this.giveUp(job, issue, target, `I couldn't publish the change for ${target.repo}: ${message}`);
      return false;
    }
    job.failures = 0;
    target.state = 'pr-open';
    target.silencePinged = false;
    if (run.reason === 'rollout') target.feedbackSeen = run.startedAt;
    if (run.feedbackUntil) target.feedbackSeen = run.feedbackUntil;
    if (run.reason === 'ci') target.ciAttempts++;
    this.transitions.addLesson(job, result.change.lesson);
    this.transitions.clearRun(job);
    return true;
  }

  private async giveUp(job: Job, issue: Issue, target: Target, reason: string): Promise<void> {
    this.transitions.clearRun(job);
    await this.blocker.block(
      job,
      issue,
      'failure',
      `${reason}\n\n${this.blocker.howToAnswer(target.repo)}`,
      target.repo,
    );
  }
}
