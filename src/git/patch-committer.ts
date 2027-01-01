import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { inject, injectable } from 'inversify';

import { BotIdentity } from '../github/bot-identity';
import { WorkerConfig } from '../runtime/worker-config';
import { GitClient } from './git-client';
import { PatchRefused } from './patch-refused';

export interface Patch {
  baseSha: string;
  content: Uint8Array;
  title: string;
  allowWorkflows: boolean;
}

export interface Push {
  /** repository holding the commit the patch applies to */
  sourceUrl: string;
  targetUrl: string;
  branch: string;
  /** replace the branch; otherwise add to it, and fail if someone else pushed */
  force: boolean;
}

/** Turns a patch into a signed-off commit. Runs git only, never code of the repository. */
@injectable()
export class PatchCommitter {
  constructor(
    @inject(GitClient) private readonly git: GitClient,
    @inject(BotIdentity) private readonly bot: BotIdentity,
    @inject(WorkerConfig) private readonly config: WorkerConfig,
  ) {}

  commitAndPush(patch: Patch, push: Push): void {
    const dir = mkdtempSync(join(tmpdir(), 'worker-'));
    try {
      const clone = join(dir, 'clone');
      this.git.run(dir, ['clone', '--quiet', '--no-checkout', push.sourceUrl, clone]);
      this.git.run(clone, ['checkout', '--quiet', '--detach', patch.baseSha]);
      this.apply(clone, join(dir, 'change.patch'), patch);
      this.checkFiles(clone, patch.allowWorkflows);
      this.git.run(clone, ['commit', '--quiet', '--signoff', '-m', patch.title], {
        GIT_AUTHOR_NAME: this.bot.login,
        GIT_AUTHOR_EMAIL: this.bot.email,
        GIT_COMMITTER_NAME: this.bot.login,
        GIT_COMMITTER_EMAIL: this.bot.email,
      });
      const force = push.force ? ['--force'] : [];
      this.git.run(
        clone,
        ['push', '--quiet', ...force, push.targetUrl, `HEAD:refs/heads/${push.branch}`],
        this.credentials(),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private apply(clone: string, file: string, patch: Patch): void {
    writeFileSync(file, patch.content);
    try {
      this.git.run(clone, ['apply', '--index', '--binary', '--whitespace=nowarn', file]);
    } catch (error) {
      throw new PatchRefused(
        `The patch doesn't apply: ${String((error as { stderr?: unknown }).stderr).slice(0, 500)}`,
      );
    }
  }

  private checkFiles(clone: string, allowWorkflows: boolean): void {
    // --no-renames: a file moved out of the workflows folder must show too
    const files = this.git
      .run(clone, ['diff', '--cached', '--name-only', '--no-renames', '-z'])
      .split('\0')
      .filter(Boolean);
    if (files.length === 0) throw new PatchRefused('The patch is empty');
    const workflow = files.find(f => f.toLowerCase().startsWith('.github/workflows/'));
    if (workflow && !allowWorkflows) {
      throw new PatchRefused(`The change edits ${workflow}, which the approved plan doesn't mention`);
    }
  }

  /** Through the environment: not visible in the process list, nor in error messages. */
  private credentials(): Record<string, string> {
    const basic = Buffer.from(`x-access-token:${this.config.botToken}`).toString('base64');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    };
  }
}
