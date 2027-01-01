import { inject, injectable } from 'inversify';

import { IssueService } from '../github/issue-service';
import { LabelService } from '../github/label-service';
import { Logger } from '../runtime/logger';
import { JobStore } from './job-store';
import { JobTransitions } from './job-transitions';
import type { Job } from './model';

/** Turns issues that are ready into jobs. */
@injectable()
export class JobFinder {
  constructor(
    @inject(IssueService) private readonly issues: IssueService,
    @inject(LabelService) private readonly labels: LabelService,
    @inject(JobTransitions) private readonly transitions: JobTransitions,
    @inject(JobStore) private readonly store: JobStore,
    @inject(Logger) private readonly logger: Logger,
  ) {}

  async find(known: readonly Job[]): Promise<Job[]> {
    const found: Job[] = [];
    for (const ref of await this.issues.findReady()) {
      if (known.some(j => j.owner === ref.owner && j.repo === ref.repo && j.number === ref.number)) continue;
      const issue = await this.issues.get(ref);
      // the search index can be late
      if (known.some(j => j.issueId === issue.id) || !issue.open || !issue.assigned || issue.isPrivate) continue;
      if (!issue.textTrusted || !(await this.labels.addedAt(issue, 'ready'))) {
        this.logger.info('ignored: the text or the label comes from someone who is not trusted', ref);
        continue;
      }
      const job = this.transitions.create(issue);
      await this.store.save(job);
      this.logger.info('new job', job);
      found.push(job);
    }
    return found;
  }
}
