import { RepoRef } from './repo-ref';

export interface WorkerConfigValues {
  botToken: string;
  /** this repository: holds the job variables and the loop workflow */
  home: RepoRef;
  /** repository whose run.yml runs Claude */
  runner: RepoRef;
  trustedLogins: string[];
  loopMs: number;
  once: boolean;
  dryRun: boolean;
}

export class WorkerConfig implements WorkerConfigValues {
  readonly botToken: string;
  readonly home: RepoRef;
  readonly runner: RepoRef;
  readonly trustedLogins: string[];
  readonly loopMs: number;
  readonly once: boolean;
  readonly dryRun: boolean;

  constructor(values: WorkerConfigValues) {
    this.botToken = values.botToken;
    this.home = values.home;
    this.runner = values.runner;
    this.trustedLogins = values.trustedLogins;
    this.loopMs = values.loopMs;
    this.once = values.once;
    this.dryRun = values.dryRun;
  }

  static fromEnv(env: Record<string, string | undefined>, argv: readonly string[]): WorkerConfig {
    if (!env.BOT_TOKEN) throw new Error('BOT_TOKEN is not set');
    // no default: a forgotten variable must not decide who can give orders
    const trustedLogins = (env.TRUSTED_LOGINS ?? '')
      .split(',')
      .map(login => login.trim())
      .filter(Boolean);
    if (trustedLogins.length === 0) throw new Error('TRUSTED_LOGINS is not set');
    // 5 h 30: GitHub stops a job after 6 h
    const minutes = Number(env.LOOP_MINUTES || 330);
    if (!(minutes > 0)) throw new Error(`LOOP_MINUTES is not a duration: ${env.LOOP_MINUTES}`);
    return new WorkerConfig({
      botToken: env.BOT_TOKEN,
      home: RepoRef.parse(env.GITHUB_REPOSITORY || 'agentic-gardening/worker'),
      runner: RepoRef.parse(env.RUNNER_REPOSITORY || 'agentic-gardening/worker-runner'),
      trustedLogins,
      loopMs: minutes * 60_000,
      once: argv.includes('--once'),
      dryRun: argv.includes('--dry-run'),
    });
  }
}
