import { injectable } from 'inversify';

import type { RunKind } from '../job/model';

export interface PlanOutput {
  question: string;
  summary: string;
  approach: string;
  repos: string[];
  skipped: { repo: string; reason: string }[];
  touches_workflows: boolean;
}

export interface ChangeOutput {
  outcome: 'changed' | 'no-change' | 'blocked';
  title: string;
  body: string;
  summary: string;
  reply: string;
  lesson: string;
}

export interface RunResult {
  status: 'ok' | 'quota' | 'failed';
  error: string;
  costUsd: number;
  baseSha?: string;
  plan?: PlanOutput;
  change?: ChangeOutput;
  patch?: Uint8Array;
}

/** The output is written by a model that read other people's text: every field is checked. */
@injectable()
export class ResultParser {
  private static isString(value: unknown): value is string {
    return typeof value === 'string';
  }

  parse(kind: RunKind, raw: any): RunResult {
    const result: RunResult = {
      status: ['ok', 'quota', 'failed'].includes(raw?.status) ? raw.status : 'failed',
      error: String(raw?.error ?? '').slice(0, 1000),
      costUsd: Number(raw?.cost_usd) || 0,
    };
    if (result.status !== 'ok') return result;
    const o = raw.output;
    const invalid = (what: string): RunResult => ({ ...result, status: 'failed', error: `Invalid output: ${what}` });
    if (typeof o !== 'object' || o === null) return invalid('no output');
    if (kind === 'plan') {
      if (![o.question, o.summary, o.approach].every(ResultParser.isString)) return invalid('plan texts');
      if (!Array.isArray(o.repos) || !o.repos.every(ResultParser.isString)) return invalid('repos');
      if (
        !Array.isArray(o.skipped) ||
        !o.skipped.every((s: any) => ResultParser.isString(s?.repo) && ResultParser.isString(s?.reason))
      )
        return invalid('skipped');
      result.plan = { ...o, touches_workflows: o.touches_workflows === true };
      return result;
    }
    if (!['changed', 'no-change', 'blocked'].includes(o.outcome)) return invalid('outcome');
    if (![o.title, o.body, o.summary, o.reply, o.lesson].every(ResultParser.isString)) return invalid('change texts');
    if (!/^[0-9a-f]{40}$/.test(raw.base_sha)) return invalid('base_sha');
    result.change = { ...o, title: o.title.split('\n')[0].slice(0, 200) };
    result.baseSha = raw.base_sha;
    return result;
  }
}
