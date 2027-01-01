import { inject, injectable } from 'inversify';

import { CommentService } from '../github/comment-service';
import type { Issue } from '../github/issue-service';
import { Logger } from '../runtime/logger';
import type { BlockKind, Job } from './model';

/** Stops a job until the requester answers. */
@injectable()
export class JobBlocker {
  constructor(
    @inject(CommentService) private readonly comments: CommentService,
    @inject(Logger) private readonly logger: Logger,
  ) {}

  howToAnswer(repo?: string): string {
    return repo ? 'Reply with advice to try again, or `skip` to leave this repository out.' : 'Reply to try again.';
  }

  async block(job: Job, issue: Issue, kind: BlockKind, reason: string, repo?: string): Promise<void> {
    this.logger.info(`blocked: ${reason}`, job);
    job.phase = 'blocked';
    job.blocked = { kind, reason: reason.slice(0, 1500), repo };
    await this.comments.ping(job, issue.author, `I need your answer on this issue.\n\n${job.blocked.reason}`);
  }
}
