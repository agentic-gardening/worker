import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import type { PullObservation, Target } from '../job/model';
import { Clock } from '../runtime/clock';
import { RepoRef } from '../runtime/repo-ref';
import { CiEvaluator, type FailingJob } from './ci-evaluator';
import { CommentService } from './comment-service';
import { HttpStatus } from './http-status';
import { TrustPolicy } from './trust-policy';

export interface Feedback {
  at: string;
  author: string;
  text: string;
}

export interface PullDetails extends PullObservation {
  title: string;
  body: string;
  headSha: string;
  headRef: string;
  /** undefined once the fork is deleted */
  headRepo?: string;
  feedback: Feedback[];
  failingJobs: FailingJob[];
}

@injectable()
export class PullRequestService {
  /** A pull request costs about 7 requests: with many open, reading them every minute would exhaust the hourly quota. */
  static readonly CACHE_MS = 5 * 60_000;
  private static readonly LOG_CHARS = 8000;
  private readonly cache = new Map<string, { at: number; pull: PullDetails }>();

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(TrustPolicy) private readonly trust: TrustPolicy,
    @inject(CommentService) private readonly comments: CommentService,
    @inject(CiEvaluator) private readonly ci: CiEvaluator,
    @inject(Clock) private readonly clock: Clock,
  ) {}

  async getCached(target: Target): Promise<PullDetails> {
    const now = this.clock.now().getTime();
    const cached = this.cache.get(this.key(target));
    if (cached && now - cached.at < PullRequestService.CACHE_MS) return cached.pull;
    const pull = await this.get(target);
    this.cache.set(this.key(target), { at: now, pull });
    return pull;
  }

  forget(target: Target): void {
    this.cache.delete(this.key(target));
  }

  async get(target: Target): Promise<PullDetails> {
    const ref = RepoRef.parse(target.repo);
    const pull_number = target.pr!;
    const { data: pr } = await this.octokit.rest.pulls.get({ ...ref, pull_number });
    const details: PullDetails = {
      state: pr.merged ? 'merged' : pr.state === 'open' ? 'open' : 'closed',
      conflict: pr.mergeable === false && pr.mergeable_state === 'dirty',
      ci: 'pending',
      updatedAt: pr.updated_at,
      title: pr.title,
      body: pr.body ?? '',
      headSha: pr.head.sha,
      headRef: pr.head.ref,
      headRepo: pr.head.repo?.full_name,
      feedback: [],
      failingJobs: [],
    };
    if (details.state !== 'open') return details;

    const [runs, combined, feedback] = await Promise.all([
      this.octokit.paginate(this.octokit.rest.checks.listForRef, { ...ref, ref: pr.head.sha, per_page: 100 }),
      this.octokit.rest.repos.getCombinedStatusForRef({ ...ref, ref: pr.head.sha, per_page: 100 }),
      this.feedback(ref, pull_number, target.feedbackSeen),
    ]);
    details.ci = this.ci.evaluate(runs, combined.data.statuses);
    details.failingJobs = this.ci.failing(runs, combined.data.statuses);
    details.feedback = feedback;
    details.feedbackAt = feedback.at(-1)?.at;
    return details;
  }

  /** End of the logs of the first failing jobs. */
  async failureLogs(repo: string, pull: PullDetails): Promise<{ name: string; url: string; log: string }[]> {
    return Promise.all(
      pull.failingJobs.slice(0, 3).map(async ({ name, url, jobId }) => {
        if (!jobId) return { name, url, log: '(log not available)' };
        try {
          const { data } = await this.octokit.rest.actions.downloadJobLogsForWorkflowRun({
            ...RepoRef.parse(repo),
            job_id: jobId,
          });
          return { name, url, log: String(data).slice(-PullRequestService.LOG_CHARS) };
        } catch (error) {
          if (!new HttpStatus(error).isOneOf(403, 404, 410)) throw error;
          return { name, url, log: '(log not available)' };
        }
      }),
    );
  }

  async diff(target: Target): Promise<string> {
    const { data } = await this.octokit.rest.pulls.get({
      ...RepoRef.parse(target.repo),
      pull_number: target.pr!,
      mediaType: { format: 'diff' },
    });
    return String(data);
  }

  async reply(target: Target, body: string): Promise<void> {
    await this.comments.add({ ...RepoRef.parse(target.repo), number: target.pr! }, body);
  }

  private async feedback(ref: RepoRef, pull_number: number, since: string): Promise<Feedback[]> {
    const args = { ...ref, pull_number, per_page: 100 };
    const [reviews, inline, comments] = await Promise.all([
      this.octokit.paginate(this.octokit.rest.pulls.listReviews, args),
      this.octokit.paginate(this.octokit.rest.pulls.listReviewComments, args),
      this.comments.list({ ...ref, number: pull_number }),
    ]);
    const submitted = new Map(reviews.map(r => [r.id, r.submitted_at]));
    return [
      // an approval needs no answer
      ...reviews
        .filter(r => r.submitted_at && (r.state === 'CHANGES_REQUESTED' || (r.state === 'COMMENTED' && r.body)))
        .map(r => ({
          at: r.submitted_at!,
          user: r.user,
          association: r.author_association,
          text: r.body || 'Requested changes.',
        })),
      // dated by their review: a comment drafted earlier only becomes visible when the review is submitted
      ...inline.map(c => ({
        at: submitted.get(c.pull_request_review_id ?? 0) ?? c.created_at,
        user: c.user,
        association: c.author_association,
        text: `${c.path}:${c.line ?? c.original_line ?? ''}\n${c.diff_hunk.slice(-800)}\n\n${c.body}`,
      })),
      ...comments.map(c => ({ at: c.created_at, user: c.user, association: c.author_association, text: c.body ?? '' })),
    ]
      .filter(f => f.at > since && this.trust.mayReview(f.user, f.association))
      .sort((a, b) => a.at.localeCompare(b.at))
      .map(({ at, user, text }) => ({ at, author: user!.login, text }));
  }

  private key(target: Target): string {
    return `${target.repo}#${target.pr}`;
  }
}
