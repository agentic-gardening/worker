import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import type { IssueRef } from '../job/model';
import { BotIdentity } from './bot-identity';
import { TrustPolicy } from './trust-policy';

/** The single status comment, short pings, and what trusted people wrote. */
@injectable()
export class CommentService {
  private static readonly STATUS = '<!-- worker-status -->';
  private static readonly PING = '<!-- worker-ping -->';

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(TrustPolicy) private readonly trust: TrustPolicy,
    @inject(BotIdentity) private readonly bot: BotIdentity,
  ) {}

  async list(ref: IssueRef) {
    return this.octokit.paginate(this.octokit.rest.issues.listComments, {
      owner: ref.owner,
      repo: ref.repo,
      issue_number: ref.number,
      per_page: 100,
    });
  }

  /** Comments of trusted logins after `seen`, unless someone else edited them. */
  async trustedSince(ref: IssueRef, seen: number): Promise<{ id: number; body: string }[]> {
    const found: { id: number; body: string }[] = [];
    for (const c of await this.list(ref)) {
      if (c.id <= seen || this.bot.is(c.user?.login) || !this.trust.isTrusted(c.user?.login)) continue;
      if (c.created_at !== c.updated_at && !(await this.editorTrusted(c.node_id))) continue;
      found.push({ id: c.id, body: c.body ?? '' });
    }
    return found;
  }

  async add(ref: IssueRef, body: string): Promise<void> {
    await this.octokit.rest.issues.createComment({ owner: ref.owner, repo: ref.repo, issue_number: ref.number, body });
  }

  async writeStatus(ref: IssueRef, markdown: string): Promise<void> {
    const body = `${CommentService.STATUS}\n${markdown}`;
    const existing = (await this.list(ref)).find(
      c => this.bot.is(c.user?.login) && c.body?.startsWith(CommentService.STATUS),
    );
    if (existing)
      await this.octokit.rest.issues.updateComment({ owner: ref.owner, repo: ref.repo, comment_id: existing.id, body });
    else await this.add(ref, body);
  }

  /** Editing a comment notifies nobody: a short separate comment does, until the answer comes. */
  async ping(ref: IssueRef, login: string, text: string): Promise<void> {
    await this.clearPings(ref);
    // the text may come from a model: only the requester is mentioned
    await this.add(ref, `${CommentService.PING}\n@${login} ${text.replaceAll('@', '@\u200b')}`);
  }

  async clearPings(ref: IssueRef): Promise<void> {
    for (const c of await this.list(ref)) {
      if (!this.bot.is(c.user?.login) || !c.body?.startsWith(CommentService.PING)) continue;
      await this.octokit.rest.issues.deleteComment({ owner: ref.owner, repo: ref.repo, comment_id: c.id });
    }
  }

  /** Maintainers can edit other people's comments: a trusted author is not enough. */
  private async editorTrusted(nodeId: string): Promise<boolean> {
    const { node } = await this.octokit.graphql<{
      node: { lastEditedAt: string | null; editor: { login: string } | null };
    }>('query ($id: ID!) { node(id: $id) { ... on IssueComment { lastEditedAt editor { login } } } }', { id: nodeId });
    return !node.lastEditedAt || this.trust.isTrusted(node.editor?.login);
  }
}
