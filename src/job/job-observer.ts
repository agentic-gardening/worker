import { inject, injectable } from 'inversify';

import { CommentService } from '../github/comment-service';
import type { Issue } from '../github/issue-service';
import { LabelService } from '../github/label-service';
import { type PullDetails, PullRequestService } from '../github/pull-request-service';
import type { Job, Observation } from './model';

export interface DetailedObservation extends Observation {
  pulls: Record<string, PullDetails>;
}

/** Gathers what GitHub shows about a job. */
@injectable()
export class JobObserver {
  constructor(
    @inject(CommentService) private readonly comments: CommentService,
    @inject(LabelService) private readonly labels: LabelService,
    @inject(PullRequestService) private readonly pullRequests: PullRequestService,
  ) {}

  async observe(job: Job, issue: Issue): Promise<DetailedObservation> {
    const pulls: Record<string, PullDetails> = {};
    for (const target of job.targets) {
      if (target.state === 'pr-open') pulls[target.repo] = await this.pullRequests.getCached(target);
    }
    return {
      open: issue.open,
      assigned: issue.assigned,
      textHash: issue.textHash,
      textTrusted: issue.textTrusted,
      approvedAt: job.phase === 'awaiting-approval' ? await this.labels.addedAt(issue, 'approved') : undefined,
      comments: await this.comments.trustedSince(job, job.commentSeen),
      pulls,
    };
  }
}
