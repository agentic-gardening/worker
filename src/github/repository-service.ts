import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import { Clock } from '../runtime/clock';
import { RepoRef } from '../runtime/repo-ref';
import { HttpStatus } from './http-status';

@injectable()
export class RepositoryService {
  private static readonly FORK_TRIES = 30;

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(Clock) private readonly clock: Clock,
  ) {}

  async get(fullName: string): Promise<{ fullName: string; defaultBranch: string }> {
    const { data } = await this.octokit.rest.repos.get({ ...RepoRef.parse(fullName) });
    return { fullName: data.full_name, defaultBranch: data.default_branch };
  }

  /** Why a repository can't be a target, or undefined. */
  async rejectReason(fullName: string): Promise<string | undefined> {
    let ref: RepoRef;
    try {
      ref = RepoRef.parse(fullName);
    } catch {
      return 'not a repository name';
    }
    try {
      const { data } = await this.octokit.rest.repos.get({ ...ref });
      if (data.private) return 'private repository';
      return data.archived ? 'archived' : undefined;
    } catch (error) {
      if (new HttpStatus(error).isOneOf(404)) return 'repository not found';
      throw error;
    }
  }

  /** The bot's fork, created when missing. */
  async fork(upstream: string): Promise<string> {
    const { data } = await this.octokit.rest.repos.createFork({
      ...RepoRef.parse(upstream),
      default_branch_only: true,
    });
    const fork = RepoRef.parse(data.full_name);
    // creation is asynchronous
    for (let i = 0; i < RepositoryService.FORK_TRIES; i++) {
      if (await this.hasBranches(fork)) return data.full_name;
      await this.clock.sleep(2000);
    }
    throw new Error(`The fork ${data.full_name} is not ready`);
  }

  async commit(fullName: string, sha: string): Promise<{ parent?: string; authorEmail?: string }> {
    const { data } = await this.octokit.rest.repos.getCommit({ ...RepoRef.parse(fullName), ref: sha });
    return { parent: data.parents[0]?.sha, authorEmail: data.commit.author?.email };
  }

  async findOpenPull(upstream: string, fork: string, branch: string): Promise<number | undefined> {
    const head = `${RepoRef.parse(fork).owner}:${branch}`;
    const { data } = await this.octokit.rest.pulls.list({ ...RepoRef.parse(upstream), state: 'open', head });
    return data[0]?.number;
  }

  async openPull(upstream: string, fork: string, branch: string, title: string, body: string): Promise<number> {
    const { defaultBranch: base } = await this.get(upstream);
    const from = RepoRef.parse(fork);
    const { data } = await this.octokit.rest.pulls.create({
      ...RepoRef.parse(upstream),
      title,
      body,
      base,
      head: `${from.owner}:${branch}`,
      head_repo: from.repo,
    });
    return data.number;
  }

  private async hasBranches(ref: RepoRef): Promise<boolean> {
    try {
      const { data } = await this.octokit.rest.repos.listBranches({ ...ref, per_page: 1 });
      return data.length > 0;
    } catch (error) {
      if (new HttpStatus(error).isOneOf(404, 409)) return false;
      throw error;
    }
  }
}
