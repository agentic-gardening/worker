import { inject, injectable } from 'inversify';

import type { ChangeOutput, RunResult } from '../claude/result-parser';
import { PatchCommitter } from '../git/patch-committer';
import { PatchRefused } from '../git/patch-refused';
import { BotIdentity } from '../github/bot-identity';
import { PullRequestService } from '../github/pull-request-service';
import { RepositoryService } from '../github/repository-service';
import { Logger } from '../runtime/logger';
import type { Job, Run, Target } from './model';

export type ChangeResult = RunResult & { change: ChangeOutput };

/** Pushes to the bot's fork and opens the pull request. Safe to repeat after a killed process. */
@injectable()
export class ChangePublisher {
  constructor(
    @inject(RepositoryService) private readonly repositories: RepositoryService,
    @inject(PullRequestService) private readonly pulls: PullRequestService,
    @inject(PatchCommitter) private readonly committer: PatchCommitter,
    @inject(BotIdentity) private readonly bot: BotIdentity,
    @inject(Logger) private readonly logger: Logger,
  ) {}

  async publish(job: Job, target: Target, run: Run, result: ChangeResult): Promise<void> {
    if (run.kind === 'revise') await this.addCommit(job, target, result);
    else await this.openOrReplace(job, target, run, result);
  }

  private async addCommit(job: Job, target: Target, result: ChangeResult): Promise<void> {
    const pull = await this.pulls.get(target);
    // merged or closed during the run: the next observation handles it
    if (!pull.headRepo || pull.state !== 'open') return;
    if (pull.headSha !== result.baseSha) {
      const head = await this.repositories.commit(pull.headRepo, pull.headSha);
      const alreadyPushed = head.parent === result.baseSha && head.authorEmail === this.bot.email;
      if (alreadyPushed) return;
      throw new PatchRefused('someone else pushed to the pull request branch in the meantime');
    }
    this.push(job, result, pull.headRepo, pull.headRepo, pull.headRef, false);
  }

  private async openOrReplace(job: Job, target: Target, run: Run, result: ChangeResult): Promise<void> {
    const branch = `worker/${job.owner}-${job.repo}-${job.number}`;
    const fork = await this.repositories.fork(target.repo);
    this.push(job, result, target.repo, fork, branch, true);
    if (target.pr && run.reason === 'conflict') return;
    const { title, body } = result.change;
    const text = `${body}\n\nTracking issue: https://github.com/${job.owner}/${job.repo}/issues/${job.number}`;
    target.pr =
      (await this.repositories.findOpenPull(target.repo, fork, branch)) ??
      (await this.repositories.openPull(target.repo, fork, branch, title, text));
    this.logger.info(`opened ${target.repo}#${target.pr}`, job);
  }

  private push(job: Job, result: ChangeResult, source: string, fork: string, branch: string, force: boolean): void {
    this.committer.commitAndPush(
      {
        baseSha: result.baseSha!,
        content: result.patch!,
        title: result.change.title,
        allowWorkflows: job.plan?.touchesWorkflows === true,
      },
      { sourceUrl: `https://github.com/${source}.git`, targetUrl: `https://github.com/${fork}.git`, branch, force },
    );
  }
}
