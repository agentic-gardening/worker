import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import { WorkerConfig } from './worker-config';

/** The GitHub workflow this process runs in. */
@injectable()
export class LoopWorkflow {
  private static readonly FILE = 'loop.yml';

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(WorkerConfig) private readonly config: WorkerConfig,
  ) {}

  /** GitHub disables scheduled workflows of public repositories after 60 days without commits. */
  async keepAlive(): Promise<void> {
    await this.octokit.rest.actions.enableWorkflow({ ...this.config.home, workflow_id: LoopWorkflow.FILE });
  }

  async startNext(): Promise<void> {
    await this.octokit.rest.actions.createWorkflowDispatch({
      ...this.config.home,
      workflow_id: LoopWorkflow.FILE,
      ref: 'main',
    });
  }
}
