import { createHash } from 'node:crypto';

import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import type { IssueRef } from '../job/model';
import { BotIdentity } from './bot-identity';
import { LabelService } from './label-service';
import { TrustPolicy } from './trust-policy';

export interface Issue extends IssueRef {
  id: number;
  author: string;
  title: string;
  body: string;
  open: boolean;
  assigned: boolean;
  isPrivate: boolean;
  labels: string[];
  textHash: string;
  /** author, last editor and last renamer are all trusted */
  textTrusted: boolean;
}

interface Login {
  login: string;
}

interface IssueQuery {
  repository: {
    isPrivate: boolean;
    issue: {
      fullDatabaseId: string;
      title: string;
      body: string;
      state: string;
      lastEditedAt: string | null;
      author: Login | null;
      editor: Login | null;
      assignees: { nodes: Login[] };
      labels: { nodes: { name: string }[] };
      timelineItems: { nodes: { actor: Login | null }[] };
    };
  };
}

@injectable()
export class IssueService {
  private static readonly QUERY = `query ($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      isPrivate
      issue(number: $number) {
        fullDatabaseId title body state lastEditedAt
        author { login } editor { login }
        assignees(first: 20) { nodes { login } }
        labels(first: 100) { nodes { name } }
        timelineItems(last: 1, itemTypes: RENAMED_TITLE_EVENT) { nodes { ... on RenamedTitleEvent { actor { login } } } }
      }
    }
  }`;

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(TrustPolicy) private readonly trust: TrustPolicy,
    @inject(BotIdentity) private readonly bot: BotIdentity,
  ) {}

  /** Open public issues assigned to the bot, labelled status/ready and created by a trusted login. */
  async findReady(): Promise<IssueRef[]> {
    const found: IssueRef[] = [];
    for (const author of this.trust.logins) {
      const { data } = await this.octokit.rest.search.issuesAndPullRequests({
        q: `is:issue is:open is:public assignee:${this.bot.login} author:${author} label:"${LabelService.LABELS.ready.name}"`,
        advanced_search: 'true',
        per_page: 50,
      });
      for (const item of data.items) {
        const [owner, repo] = item.repository_url.split('/').slice(-2);
        found.push({ owner: owner!, repo: repo!, number: item.number });
      }
    }
    return found;
  }

  async get(ref: IssueRef): Promise<Issue> {
    const { owner, repo, number } = ref;
    const { repository } = await this.octokit.graphql<IssueQuery>(IssueService.QUERY, { owner, repo, number });
    const { issue } = repository;
    const renamed = issue.timelineItems.nodes[0];
    return {
      owner,
      repo,
      number,
      id: Number(issue.fullDatabaseId),
      author: issue.author?.login ?? '',
      title: issue.title,
      body: issue.body,
      open: issue.state === 'OPEN',
      assigned: issue.assignees.nodes.some(a => this.bot.is(a.login)),
      isPrivate: repository.isPrivate,
      labels: issue.labels.nodes.map(l => l.name),
      textHash: createHash('sha256').update(`${issue.title}\n${issue.body}`).digest('hex').slice(0, 16),
      // everyone who shaped the text Claude will follow
      textTrusted:
        this.trust.isTrusted(issue.author?.login) &&
        (!issue.lastEditedAt || this.trust.isTrusted(issue.editor?.login)) &&
        (!renamed || this.trust.isTrusted(renamed.actor?.login)),
    };
  }

  async close(ref: IssueRef): Promise<void> {
    await this.octokit.rest.issues.update({
      owner: ref.owner,
      repo: ref.repo,
      issue_number: ref.number,
      state: 'closed',
      state_reason: 'completed',
    });
  }
}
