import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import { HttpStatus } from './http-status';
import type { Issue } from './issue-service';
import { TrustPolicy } from './trust-policy';

export type LabelKey = 'ready' | 'planReady' | 'approved' | 'progress' | 'blocked' | 'done';

@injectable()
export class LabelService {
  static readonly LABELS: Record<LabelKey, { name: string; color: string; description: string }> = {
    ready: { name: 'status/ready', color: '0e8a16', description: 'Worker: start planning' },
    planReady: { name: 'plan/ready', color: 'fbca04', description: 'Worker: plan waiting for approval' },
    approved: { name: 'plan/approved', color: '1d76db', description: 'Worker: plan approved, start the work' },
    progress: { name: 'status/in-progress', color: '5319e7', description: 'Worker: rollout running' },
    blocked: { name: 'status/blocked', color: 'd93f0b', description: 'Worker: needs an answer' },
    done: { name: 'status/done', color: 'c2e0c6', description: 'Worker: finished' },
  };
  private static readonly MANAGED = new Set(Object.values(LabelService.LABELS).map(l => l.name));

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(TrustPolicy) private readonly trust: TrustPolicy,
  ) {}

  /** Last time the label was added; undefined when it is absent or was last added by someone not trusted. */
  async addedAt(issue: Issue, key: LabelKey): Promise<string | undefined> {
    const { name } = LabelService.LABELS[key];
    if (!issue.labels.includes(name)) return undefined;
    const events = await this.octokit.paginate(this.octokit.rest.issues.listEvents, {
      owner: issue.owner,
      repo: issue.repo,
      issue_number: issue.number,
      per_page: 100,
    });
    const last = events.filter(e => e.event === 'labeled' && 'label' in e && e.label?.name === name).at(-1);
    return last && this.trust.isTrusted(last.actor?.login) ? last.created_at : undefined;
  }

  /** Leaves exactly one of the worker's labels. Without triage rights on the repository, labels are left alone. */
  async set(issue: Issue, key: LabelKey): Promise<void> {
    const { name } = LabelService.LABELS[key];
    const managed = issue.labels.filter(l => LabelService.MANAGED.has(l));
    if (managed.length === 1 && managed[0] === name) return;
    const labels = [...issue.labels.filter(l => !LabelService.MANAGED.has(l)), name];
    try {
      await this.ensureExists(issue, key);
      await this.octokit.rest.issues.setLabels({
        owner: issue.owner,
        repo: issue.repo,
        issue_number: issue.number,
        labels,
      });
      issue.labels = labels;
    } catch (error) {
      if (!new HttpStatus(error).isOneOf(403, 404)) throw error;
      console.log(`no permission to change labels on ${issue.owner}/${issue.repo}`);
    }
  }

  /** So that a person can pick a label even in a repository that never had it. */
  async ensureExists(issue: Issue, key: LabelKey): Promise<void> {
    try {
      await this.octokit.rest.issues.createLabel({ owner: issue.owner, repo: issue.repo, ...LabelService.LABELS[key] });
    } catch (error) {
      // 422: it exists
      if (!new HttpStatus(error).isOneOf(403, 404, 422)) throw error;
    }
  }
}
