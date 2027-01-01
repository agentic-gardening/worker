import { inject, injectable } from 'inversify';

import { JobFinder } from './job/job-finder';
import { JobProcessor } from './job/job-processor';
import { JobStore } from './job/job-store';
import type { Job } from './job/model';
import { StateTooLarge } from './job/state-too-large';
import { Clock } from './runtime/clock';
import { Logger } from './runtime/logger';
import { LoopWorkflow } from './runtime/loop-workflow';
import { WorkerConfig } from './runtime/worker-config';

/** The loop: looks at every job each minute, then hands over to the next loop. */
@injectable()
export class Worker {
  static readonly POLL_MS = 60_000;

  constructor(
    @inject(JobStore) private readonly store: JobStore,
    @inject(JobFinder) private readonly finder: JobFinder,
    @inject(JobProcessor) private readonly processor: JobProcessor,
    @inject(LoopWorkflow) private readonly workflow: LoopWorkflow,
    @inject(WorkerConfig) private readonly config: WorkerConfig,
    @inject(Clock) private readonly clock: Clock,
    @inject(Logger) private readonly logger: Logger,
  ) {}

  async run(): Promise<void> {
    if (this.config.once) {
      await this.iterate();
      return;
    }
    const deadline = this.clock.now().getTime() + this.config.loopMs;
    await this.attempt('keep-alive failed', () => this.workflow.keepAlive());
    while (this.clock.now().getTime() + Worker.POLL_MS <= deadline) {
      await this.attempt('iteration failed', () => this.iterate());
      await this.clock.sleep(Worker.POLL_MS);
    }
    // the cron is often hours late: start the next loop now
    await this.workflow.startNext();
    this.logger.info('next loop started');
  }

  private async iterate(): Promise<void> {
    const jobs = await this.store.load();
    await this.attempt('search failed', async () => {
      jobs.push(...(await this.finder.find(jobs)));
    });
    this.logger.info(`${jobs.length} job(s)`);
    const over = new Set<Job>();
    // one Claude run at a time, over all jobs
    const claudeBusy = (): boolean => jobs.some(j => j.run && !over.has(j));
    for (const job of jobs) {
      try {
        if (!(await this.processor.process(job, claudeBusy))) over.add(job);
      } catch (error) {
        this.logger.error('failed', error, job);
        await this.attempt('state not saved', () =>
          error instanceof StateTooLarge ? this.processor.blockTooLarge(job) : this.store.save(job),
        );
      }
    }
  }

  private async attempt(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(what, error);
    }
  }
}
