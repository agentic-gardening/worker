import { inject, injectable } from 'inversify';

import { ClaudeRunner } from '../claude/claude-runner';
import { ContextBuilder } from '../claude/context-builder';
import type { RunResult } from '../claude/result-parser';
import { RunImpossible } from '../claude/run-impossible';
import { HttpStatus } from '../github/http-status';
import type { Issue } from '../github/issue-service';
import type { PullDetails } from '../github/pull-request-service';
import { Clock } from '../runtime/clock';
import { Logger } from '../runtime/logger';
import { WorkerConfig } from '../runtime/worker-config';
import { ChangeHandler } from './change-handler';
import type { ChangeResult } from './change-publisher';
import { JobBlocker } from './job-blocker';
import { JobStore } from './job-store';
import { JobTransitions } from './job-transitions';
import type { Job, Run, RunAction } from './model';
import { PlanHandler } from './plan-handler';

/** Starts Claude runs and uses their results. */
@injectable()
export class RunCoordinator {
  static readonly QUOTA_RETRY_MS = 30 * 60_000;
  /** a dispatched run that GitHub doesn't list after this time was never created */
  static readonly LOST_RUN_MS = 2 * 60_000;
  private static readonly MAX_FAILURES = 2;

  constructor(
    @inject(ClaudeRunner) private readonly runner: ClaudeRunner,
    @inject(ContextBuilder) private readonly contexts: ContextBuilder,
    @inject(PlanHandler) private readonly plans: PlanHandler,
    @inject(ChangeHandler) private readonly changes: ChangeHandler,
    @inject(JobTransitions) private readonly transitions: JobTransitions,
    @inject(JobBlocker) private readonly blocker: JobBlocker,
    @inject(JobStore) private readonly store: JobStore,
    @inject(WorkerConfig) private readonly config: WorkerConfig,
    @inject(Clock) private readonly clock: Clock,
    @inject(Logger) private readonly logger: Logger,
  ) {}

  async start(job: Job, issue: Issue, { kind, reason, repo }: RunAction, pull?: PullDetails): Promise<void> {
    const run: Run = {
      name: [`${job.issueId}-${job.runCount + 1}`, kind, repo].filter(Boolean).join(' '),
      kind,
      reason,
      repo,
      startedAt: this.clock.now().toISOString(),
      feedbackUntil: kind === 'revise' ? pull?.feedbackAt : undefined,
    };
    try {
      const input = await this.contexts.build(job, issue, run, pull);
      job.runCount++;
      job.retryAt = undefined;
      job.run = run;
      if (reason === 'rollout') this.transitions.target(job, repo).state = 'running';
      // saved before the dispatch: if this process is killed in between, the next one finds the run by name
      await this.store.save(job);
      this.logger.info(`starting ${run.name}`, job);
      run.id = await this.runner.dispatch(run, input);
    } catch (error) {
      // anything else may be temporary: thrown, and tried again at the next iteration
      if (!(error instanceof RunImpossible) && !new HttpStatus(error).isOneOf(401, 403, 404, 422)) throw error;
      this.transitions.clearRun(job);
      const message = error instanceof Error ? error.message : String(error);
      await this.blocker.block(
        job,
        issue,
        'failure',
        `I couldn't start Claude: ${message}\n\n${this.blocker.howToAnswer(repo)}`,
        repo,
      );
    }
  }

  /** Uses the result of the active run if it is finished. */
  async collect(job: Job, issue: Issue): Promise<void> {
    const { run } = job;
    if (!run || !(await this.locate(job, run)) || !(await this.runner.isFinished(run.id!))) return;
    if (this.config.dryRun) {
      this.logger.info(`[dry-run] would use the result of ${run.name}`, job);
      return;
    }
    const result = await this.runner.result(run);
    this.logger.info(`${run.name}: ${result.status} ${result.error}`, job);
    if (result.status === 'ok') {
      if (result.plan) await this.plans.handle(job, issue, result.plan);
      else await this.changes.handle(job, issue, run, result as ChangeResult);
    } else {
      await this.notOk(job, issue, run, result);
    }
    // last: a publication that failed is tried again with the same result, and must not be counted twice
    job.costUsd += result.costUsd;
  }

  async cancel(job: Job): Promise<void> {
    if (job.run?.id) await this.runner.cancel(job.run.id);
  }

  /** Finds the id of a run dispatched by a process that was killed before saving it. */
  private async locate(job: Job, run: Run): Promise<boolean> {
    run.id ??= await this.runner.findByName(run.name);
    if (run.id) return true;
    if (this.clock.now().getTime() - Date.parse(run.startedAt) >= RunCoordinator.LOST_RUN_MS) {
      this.logger.info(`${run.name} was never created, starting over`, job);
      this.transitions.clearRun(job);
    }
    return false;
  }

  private async notOk(job: Job, issue: Issue, run: Run, result: RunResult): Promise<void> {
    this.transitions.clearRun(job);
    if (result.status === 'quota') {
      job.retryAt = new Date(this.clock.now().getTime() + RunCoordinator.QUOTA_RETRY_MS).toISOString();
      return;
    }
    if (++job.failures < RunCoordinator.MAX_FAILURES) return;
    const where = run.repo ? ` on ${run.repo}` : '';
    const reason = `Claude failed ${job.failures} times${where}: ${result.error}\n\n${this.runner.urlOf(run.id!)}\n\n${this.blocker.howToAnswer(run.repo)}`;
    await this.blocker.block(job, issue, 'failure', reason, run.repo);
  }
}
