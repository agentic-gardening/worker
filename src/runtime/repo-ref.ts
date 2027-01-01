/** A repository, in the shape Octokit takes. */
export class RepoRef {
  readonly owner: string;
  readonly repo: string;

  constructor(owner: string, repo: string) {
    this.owner = owner;
    this.repo = repo;
  }

  static parse(fullName: string): RepoRef {
    const match = /^([\w.-]+)\/([\w.-]+)$/.exec(fullName);
    if (!match) throw new Error(`invalid repository "${fullName}", expected owner/name`);
    return new RepoRef(match[1]!, match[2]!);
  }
}
