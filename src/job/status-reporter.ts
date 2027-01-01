import { inject, injectable } from 'inversify';

import { CommentService } from '../github/comment-service';
import type { Issue } from '../github/issue-service';
import { type LabelKey, LabelService } from '../github/label-service';
import { Clock } from '../runtime/clock';
import type { Job } from './model';
import { StatusRenderer } from './status-renderer';

/** Shows the state of a job on its issue: one label, one comment. */
@injectable()
export class StatusReporter {
  private static readonly LABEL: Record<Job['phase'], LabelKey> = {
    planning: 'ready',
    'awaiting-approval': 'planReady',
    rollout: 'progress',
    blocked: 'blocked',
  };
  private readonly written = new Map<number, string>();

  constructor(
    @inject(CommentService) private readonly comments: CommentService,
    @inject(LabelService) private readonly labels: LabelService,
    @inject(StatusRenderer) private readonly renderer: StatusRenderer,
    @inject(Clock) private readonly clock: Clock,
  ) {}

  async show(job: Job, issue: Issue): Promise<void> {
    await this.labels.set(issue, StatusReporter.LABEL[job.phase]);
    const body = this.renderer.render(job);
    if (this.written.get(job.issueId) === body) return;
    const date = this.clock.now().toISOString().slice(0, 16).replace('T', ' ');
    await this.comments.writeStatus(job, `${body}\n\n_Updated ${date} UTC_`);
    this.written.set(job.issueId, body);
  }

  async showFinal(job: Job, text: string): Promise<void> {
    await this.comments.clearPings(job);
    await this.comments.writeStatus(job, this.renderer.render(job, text));
    this.written.delete(job.issueId);
  }
}
