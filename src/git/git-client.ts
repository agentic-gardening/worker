import { execFileSync } from 'node:child_process';

import { injectable } from 'inversify';

@injectable()
export class GitClient {
  run(cwd: string, args: string[], env: Record<string, string> = {}): string {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 20 * 1024 * 1024,
      // a clean environment: system and user config may define filters (git-lfs) that run programs
      env: { PATH: process.env.PATH ?? '', HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...env },
    });
  }
}
