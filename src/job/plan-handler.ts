import { inject, injectable } from 'inversify';

import type { PlanOutput } from '../claude/result-parser';
import { CommentService } from '../github/comment-service';
import type { Issue } from '../github/issue-service';
import { LabelService } from '../github/label-service';
import { RepositoryService } from '../github/repository-service';
import { Clock } from '../runtime/clock';
import { JobBlocker } from './job-blocker';
import { JobTransitions } from './job-transitions';
import type { Job } from './model';

/** Uses the plan written by Claude, then waits for approval. */
@injectable()
export class PlanHandler {
  constructor(
    @inject(RepositoryService) private readonly repositories: RepositoryService,
    @inject(CommentService) private readonly comments: CommentService,
    @inject(LabelService) private readonly labels: LabelService,
    @inject(JobTransitions) private readonly transitions: JobTransitions,
    @inject(JobBlocker) private readonly blocker: JobBlocker,
    @inject(Clock) private readonly clock: Clock,
  ) {}

  async handle(job: Job, issue: Issue, plan: PlanOutput): Promise<void> {
    const repos: string[] = [];
    const skipped = [...plan.skipped];
    for (const repo of plan.repos) {
      const reason = await this.repositories.rejectReason(repo);
      if (reason) skipped.push({ repo, reason });
      else repos.push(repo);
    }
    this.transitions.clearRun(job);
    job.failures = 0;
    if (plan.question.trim()) {
      await this.blocker.block(job, issue, 'question', plan.question);
      return;
    }
    job.plan = {
      summary: plan.summary.slice(0, 2000),
      approach: plan.approach.slice(0, 6000),
      touchesWorkflows: plan.touches_workflows,
    };
    job.targets = this.transitions.mergeTargets(job.targets, repos, skipped, this.clock.now().toISOString());
    if (job.targets.every(t => t.state === 'skipped')) {
      const reason = `I found no repository to change. ${plan.summary}\n\nReply with more details to plan again.`;
      await this.blocker.block(job, issue, 'question', reason);
      return;
    }
    await this.labels.ensureExists(issue, 'approved');
    await this.comments.ping(
      job,
      issue.author,
      'the plan is ready: see the status comment. Add `plan/approved` to start, or comment to change it.',
    );
    job.phase = 'awaiting-approval';
    job.planPostedAt = this.clock.now().toISOString();
  }
}
