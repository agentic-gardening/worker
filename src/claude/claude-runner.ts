import { Octokit } from '@octokit/rest';
import { inject, injectable } from 'inversify';

import type { Run } from '../job/model';
import { WorkerConfig } from '../runtime/worker-config';
import { ArtifactReader } from './artifact-reader';
import { ResultParser, type RunResult } from './result-parser';
import { RunImpossible } from './run-impossible';

export interface RunInput {
  context: object;
  /** branch to check out; none when planning */
  source?: { repo: string; ref: string };
}

/** Claude runs are workflow runs of the worker-runner repository. */
@injectable()
export class ClaudeRunner {
  private static readonly WORKFLOW = 'run.yml';
  /** GitHub accepts 65,535 characters for all inputs together */
  static readonly MAX_CONTEXT = 60_000;

  constructor(
    @inject(Octokit) private readonly octokit: Octokit,
    @inject(WorkerConfig) private readonly config: WorkerConfig,
    @inject(ResultParser) private readonly parser: ResultParser,
    @inject(ArtifactReader) private readonly artifacts: ArtifactReader,
  ) {}

  async dispatch(run: Run, { context, source }: RunInput): Promise<number | undefined> {
    const text = JSON.stringify(context);
    if (text.length > ClaudeRunner.MAX_CONTEXT) {
      throw new RunImpossible(
        `The context of this run is too long (${text.length} characters, maximum ${ClaudeRunner.MAX_CONTEXT})`,
      );
    }
    const { data } = await this.octokit.rest.actions.createWorkflowDispatch({
      ...this.config.runner,
      workflow_id: ClaudeRunner.WORKFLOW,
      ref: 'main',
      inputs: { name: run.name, kind: run.kind, context: text, source: source?.repo ?? '', ref: source?.ref ?? '' },
    });
    // returned since API version 2026-03-10, not yet in Octokit's types
    return (data as unknown as { workflow_run_id?: number } | undefined)?.workflow_run_id;
  }

  /** For a run dispatched just before the worker was replaced. */
  async findByName(name: string): Promise<number | undefined> {
    const { data } = await this.octokit.rest.actions.listWorkflowRuns({
      ...this.config.runner,
      workflow_id: ClaudeRunner.WORKFLOW,
      per_page: 50,
    });
    return data.workflow_runs.find(r => r.display_title === name)?.id;
  }

  async isFinished(id: number): Promise<boolean> {
    const { data } = await this.octokit.rest.actions.getWorkflowRun({ ...this.config.runner, run_id: id });
    return data.status === 'completed';
  }

  async cancel(id: number): Promise<void> {
    await this.octokit.rest.actions.cancelWorkflowRun({ ...this.config.runner, run_id: id }).catch((error: unknown) => {
      // 409: already finished
      console.log(`run ${id} not cancelled: ${String(error)}`);
    });
  }

  async result(run: Run): Promise<RunResult> {
    const { data } = await this.octokit.rest.actions.listWorkflowRunArtifacts({
      ...this.config.runner,
      run_id: run.id!,
    });
    const artifact = data.artifacts.find(a => a.name === 'result');
    if (!artifact) return { status: 'failed', error: 'The run ended without a result', costUsd: 0 };
    const download = await this.octokit.rest.actions.downloadArtifact({
      ...this.config.runner,
      artifact_id: artifact.id,
      archive_format: 'zip',
    });
    const zip = new Uint8Array(download.data as ArrayBuffer);
    const json = new TextDecoder().decode(this.artifacts.read(zip, 'result.json'));
    const result = this.parser.parse(run.kind, JSON.parse(json));
    if (result.change?.outcome === 'changed') result.patch = this.artifacts.read(zip, 'change.patch');
    return result;
  }

  urlOf(id: number): string {
    const { owner, repo } = this.config.runner;
    return `https://github.com/${owner}/${repo}/actions/runs/${id}`;
  }
}
