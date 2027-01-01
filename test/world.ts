import { PatchCommitter, type Patch, type Push } from '../src/git/patch-committer';
import { InversifyBinding } from '../src/inversify-binding';
import { Clock } from '../src/runtime/clock';
import { WorkerConfig } from '../src/runtime/worker-config';
import { Worker } from '../src/worker';
import { FakeClock } from './fake-clock';
import { FakeGitHub } from './fake-github';

/** The real container, with time, GitHub's servers and git replaced. */
export class World {
  readonly clock = new FakeClock();
  readonly github = new FakeGitHub(this.clock);
  readonly pushes: { patch: Patch; push: Push }[] = [];
  pushError?: Error;
  private worker?: Worker;

  constructor() {
    this.github.install();
  }

  async start(argv: string[] = ['--once'], env: Record<string, string> = {}): Promise<Worker> {
    const config = WorkerConfig.fromEnv({ BOT_TOKEN: 'secret', TRUSTED_LOGINS: 'benoitf', ...env }, argv);
    const container = await new InversifyBinding(config).initBindings();
    (await container.rebind(Clock)).toConstantValue(this.clock);
    (await container.rebind(PatchCommitter)).toConstantValue({
      commitAndPush: (patch: Patch, push: Push) => {
        if (this.pushError) throw this.pushError;
        this.pushes.push({ patch, push });
      },
    } as unknown as PatchCommitter);
    this.worker = container.get(Worker);
    return this.worker;
  }

  /** One iteration, a minute later. `restart`: in a new process. */
  async tick(restart = false): Promise<void> {
    await this.clock.sleep(60_000);
    if (!this.worker || restart) await this.start();
    await this.worker!.run();
  }

  /** Long enough for cached pull requests to be read again. */
  async later(): Promise<void> {
    await this.clock.sleep(6 * 60_000);
    await this.tick();
  }

  plan(repos: string[], over: object = {}): object {
    for (const repo of repos) if (!this.github.repos.has(repo)) this.github.repos.set(repo, {});
    return {
      question: '',
      summary: 'Bump it',
      approach: '- bump',
      repos,
      skipped: [],
      touches_workflows: false,
      ...over,
    };
  }

  change(over: object = {}): object {
    return {
      outcome: 'changed',
      title: 'chore: bump',
      body: 'Bumps node.',
      summary: 'done',
      reply: '',
      lesson: '',
      ...over,
    };
  }

  /** From a new issue to an approved plan whose pilot is running. */
  async approved(repos: string[], over: object = {}): Promise<void> {
    this.github.label('status/ready');
    await this.tick();
    this.github.finish(this.plan(repos, over));
    await this.tick();
    await this.clock.sleep(60_000);
    this.github.label('plan/approved');
    await this.tick();
  }

  /** The same, with the pilot's pull request open. */
  async piloted(repos: string[], over: object = {}): Promise<void> {
    await this.approved(repos, over);
    this.github.finish(this.change());
    await this.tick();
  }
}
