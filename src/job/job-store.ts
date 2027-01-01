import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import { WorkerConfig } from '../runtime/worker-config';
import type { Job } from './model';
import { StateTooLarge } from './state-too-large';

/** One repository variable per job. Deliberately not in the issue comment, which others can edit. */
@injectable()
export class JobStore {
  private static readonly PREFIX = 'JOB_';
  /** GitHub's limit for one variable */
  static readonly MAX_BYTES = 48 * 1024;
  /** what is stored now: skips useless writes, and is the way back when a job outgrows the limit */
  private readonly saved = new Map<number, string>();

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(WorkerConfig) private readonly config: WorkerConfig,
  ) {}

  async load(): Promise<Job[]> {
    const variables = (await this.octokit.paginate('GET /repos/{owner}/{repo}/actions/variables', {
      ...this.config.home,
      per_page: 30,
    })) as unknown as { name: string; value: string }[];
    return variables
      .filter(v => v.name.startsWith(JobStore.PREFIX))
      .map(({ value }) => {
        const job = JSON.parse(value) as Job;
        this.saved.set(job.issueId, value);
        return job;
      });
  }

  async save(job: Job): Promise<void> {
    const value = JSON.stringify(job);
    const previous = this.saved.get(job.issueId);
    if (value === previous) return;
    if (Buffer.byteLength(value) > JobStore.MAX_BYTES) throw new StateTooLarge();
    const variable = { ...this.config.home, name: this.nameOf(job), value };
    if (previous === undefined) await this.octokit.rest.actions.createRepoVariable(variable);
    else await this.octokit.rest.actions.updateRepoVariable(variable);
    this.saved.set(job.issueId, value);
  }

  /** The job as last stored. */
  lastSaved(job: Job): Job {
    const value = this.saved.get(job.issueId);
    if (!value) throw new Error(`job ${job.issueId} was never saved`);
    return JSON.parse(value) as Job;
  }

  async delete(job: Job): Promise<void> {
    await this.octokit.rest.actions.deleteRepoVariable({ ...this.config.home, name: this.nameOf(job) });
    this.saved.delete(job.issueId);
  }

  private nameOf(job: Job): string {
    return `${JobStore.PREFIX}${job.issueId}`;
  }
}
