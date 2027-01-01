import { inject, injectable } from 'inversify';

import type { Issue } from '../github/issue-service';
import { type PullDetails, PullRequestService } from '../github/pull-request-service';
import { RepositoryService } from '../github/repository-service';
import { JobTransitions } from '../job/job-transitions';
import type { Job, Run } from '../job/model';
import type { RunInput } from './claude-runner';
import { RunImpossible } from './run-impossible';

/** What Claude gets to read for a run. */
@injectable()
export class ContextBuilder {
  private static readonly DIFF_CHARS = 20_000;

  constructor(
    @inject(RepositoryService) private readonly repositories: RepositoryService,
    @inject(PullRequestService) private readonly pulls: PullRequestService,
    @inject(JobTransitions) private readonly transitions: JobTransitions,
  ) {}

  async build(job: Job, issue: Issue, run: Run, pull?: PullDetails): Promise<RunInput> {
    if (run.kind === 'plan') return { context: this.planContext(job, issue) };
    return run.kind === 'implement' ? this.implement(job, issue, run) : this.revise(job, issue, run, pull);
  }

  private planContext(job: Job, issue: Issue): object {
    const targets = job.targets
      .filter(t => t.state !== 'pending')
      .map(({ repo, state, reason }) => ({ repo, state, reason }));
    return { ...this.request(job, issue), previous_plan: job.plan, targets };
  }

  private async implement(job: Job, issue: Issue, run: Run): Promise<RunInput> {
    const { fullName, defaultBranch } = await this.repositories.get(run.repo!);
    const previous_diff = run.reason === 'conflict' ? await this.previousDiff(job, run) : undefined;
    return {
      context: { ...this.change(job, issue, run), previous_diff },
      source: { repo: fullName, ref: defaultBranch },
    };
  }

  private async revise(job: Job, issue: Issue, run: Run, pull?: PullDetails): Promise<RunInput> {
    if (!pull?.headRepo) throw new RunImpossible(`The fork used by the pull request on ${run.repo} no longer exists`);
    const ci_failures = pull.ci === 'red' ? await this.pulls.failureLogs(run.repo!, pull) : [];
    return {
      context: {
        ...this.change(job, issue, run),
        pull_request: { title: pull.title, body: pull.body },
        feedback: pull.feedback,
        ci_failures,
      },
      source: { repo: pull.headRepo, ref: pull.headRef },
    };
  }

  private request(job: Job, issue: Issue): object {
    const url = `https://github.com/${job.owner}/${job.repo}/issues/${job.number}`;
    return { issue: { url, title: issue.title, body: issue.body }, guidance: job.guidance };
  }

  private change(job: Job, issue: Issue, run: Run): object {
    return { ...this.request(job, issue), repository: run.repo, plan: job.plan, lessons: job.lessons };
  }

  private async previousDiff(job: Job, run: Run): Promise<string> {
    const diff = await this.pulls.diff(this.transitions.target(job, run.repo));
    if (diff.length <= ContextBuilder.DIFF_CHARS) return diff;
    return `${diff.slice(0, ContextBuilder.DIFF_CHARS)}\n[diff cut here, it was ${diff.length} characters long]`;
  }
}
