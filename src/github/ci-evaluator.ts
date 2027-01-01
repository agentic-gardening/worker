import { injectable } from 'inversify';

import type { Ci } from '../job/model';

export interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  details_url?: string | null;
  html_url?: string | null;
  app?: { slug?: string } | null;
}

export interface CommitStatus {
  context: string;
  state: string;
  target_url?: string | null;
}

export interface FailingJob {
  name: string;
  url: string;
  /** set when the log can be read */
  jobId?: number;
}

@injectable()
export class CiEvaluator {
  private static readonly FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

  /** Red only once everything has finished, so that one revision can fix all failures. */
  evaluate(runs: CheckRun[], statuses: CommitStatus[]): Ci {
    // action_required: a maintainer has to allow the workflows of a first-time contributor
    if (runs.some(r => r.status !== 'completed' || r.conclusion === 'action_required')) return 'pending';
    if (statuses.some(s => s.state === 'pending')) return 'pending';
    return this.failing(runs, statuses).length > 0 ? 'red' : 'green';
  }

  failing(runs: CheckRun[], statuses: CommitStatus[]): FailingJob[] {
    return [
      ...runs
        .filter(r => CiEvaluator.FAILED.has(r.conclusion ?? ''))
        .map(r => ({
          name: r.name,
          url: r.details_url ?? r.html_url ?? '',
          // for GitHub Actions, the check run id is the job id
          jobId: r.app?.slug === 'github-actions' ? r.id : undefined,
        })),
      ...statuses
        .filter(s => s.state === 'failure' || s.state === 'error')
        .map(s => ({ name: s.context, url: s.target_url ?? '' })),
    ];
  }
}
