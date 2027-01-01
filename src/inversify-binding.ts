import { Octokit } from '@octokit/rest';
import { Container } from 'inversify';

import { claudeModule } from './claude/claude-module';
import { gitModule } from './git/git-module';
import { BotIdentity } from './github/bot-identity';
import { githubModule } from './github/github-module';
import { OctokitBuilder } from './github/octokit-builder';
import { jobModule } from './job/job-module';
import { runtimeModule } from './runtime/runtime-module';
import { WorkerConfig } from './runtime/worker-config';
import { Worker } from './worker';

/** Composition root: the only place that builds objects and the only one that uses the container. */
export class InversifyBinding {
  private readonly config: WorkerConfig;

  constructor(config: WorkerConfig) {
    this.config = config;
  }

  async initBindings(): Promise<Container> {
    const container = new Container();
    container.bind(WorkerConfig).toConstantValue(this.config);
    await container.load(runtimeModule, githubModule, gitModule, claudeModule, jobModule);
    const octokit = container.get(OctokitBuilder).build(this.config.botToken, this.config.dryRun);
    const { data: user } = await octokit.rest.users.getAuthenticated();
    container.bind(Octokit).toConstantValue(octokit);
    container.bind(BotIdentity).toConstantValue(new BotIdentity(user.login, user.id));
    container.bind(Worker).toSelf().inSingletonScope();
    return container;
  }
}
