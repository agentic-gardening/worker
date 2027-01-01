import { inject, injectable } from 'inversify';

import { WorkerConfig } from '../runtime/worker-config';
import { BotIdentity } from './bot-identity';

export interface Actor {
  login: string;
  type?: string;
}

/** Who may give orders, and who may ask for changes on a pull request. */
@injectable()
export class TrustPolicy {
  private static readonly MAINTAINERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
  private readonly trusted: Set<string>;

  constructor(
    @inject(WorkerConfig) config: WorkerConfig,
    @inject(BotIdentity) private readonly bot: BotIdentity,
  ) {
    this.trusted = new Set(config.trustedLogins.map(login => login.toLowerCase()));
  }

  get logins(): string[] {
    return [...this.trusted];
  }

  isTrusted(login: string | null | undefined): boolean {
    return !!login && this.trusted.has(login.toLowerCase());
  }

  /**
   * GitHub shows exact permissions only to people who can write to the repository, so the association is the
   * closest available check.
   */
  mayReview(user: Actor | null | undefined, association: string): boolean {
    if (!user || this.bot.is(user.login) || user.type === 'Bot') return false;
    return TrustPolicy.MAINTAINERS.has(association) || this.isTrusted(user.login);
  }
}
