import { injectable } from 'inversify';

import type { IssueRef } from '../job/model';

@injectable()
export class Logger {
  info(message: string, ref?: IssueRef): void {
    console.log(this.prefix(ref) + message);
  }

  error(message: string, error: unknown, ref?: IssueRef): void {
    console.error(
      `${this.prefix(ref)}${message}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  }

  private prefix(ref?: IssueRef): string {
    return ref ? `[${ref.owner}/${ref.repo}#${ref.number}] ` : '';
  }
}
