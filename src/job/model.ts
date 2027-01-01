/** Plain data: a job is stored as JSON in a repository variable. */

export type TargetState = 'pending' | 'running' | 'pr-open' | 'merged' | 'closed' | 'skipped';

export interface Target {
  repo: string;
  state: TargetState;
  reason?: string;
  pr?: number;
  ci?: Ci;
  /** fix attempts already made for red CI */
  ciAttempts: number;
  /** PR feedback up to this time has been handled */
  feedbackSeen: string;
  silencePinged?: boolean;
  /** a trusted login said to continue without waiting for the merge */
  accepted?: boolean;
}

export interface Plan {
  summary: string;
  approach: string;
  touchesWorkflows: boolean;
}

export type RunKind = 'plan' | 'implement' | 'revise';
export type RunReason = 'plan' | 'rollout' | 'conflict' | 'feedback' | 'ci';

export interface Run {
  /** unique, used to find the workflow run again after a restart */
  name: string;
  kind: RunKind;
  reason: RunReason;
  repo?: string;
  id?: number;
  startedAt: string;
  feedbackUntil?: string;
}

export type BlockKind = 'question' | 'closed' | 'ci' | 'failure' | 'edited';

export interface IssueRef {
  owner: string;
  repo: string;
  number: number;
}

export interface Job extends IssueRef {
  issueId: number;
  title: string;
  phase: 'planning' | 'awaiting-approval' | 'rollout' | 'blocked';
  textHash: string;
  /** hash of a text edited by someone else, that a trusted login accepted by replying */
  acceptedHash?: string;
  plan?: Plan;
  planPostedAt?: string;
  approved?: boolean;
  targets: Target[];
  lessons: string[];
  guidance: string[];
  /** last trusted issue comment taken into account */
  commentSeen: number;
  run?: Run;
  runCount: number;
  failures: number;
  retryAt?: string;
  blocked?: { kind: BlockKind; reason: string; repo?: string };
  costUsd: number;
}

export type Ci = 'pending' | 'green' | 'red';

export interface PullObservation {
  state: 'open' | 'merged' | 'closed';
  conflict: boolean;
  ci: Ci;
  /** time of the latest unhandled maintainer feedback */
  feedbackAt?: string;
  updatedAt: string;
}

export interface Observation {
  open: boolean;
  assigned: boolean;
  textHash: string;
  /** author, last editor and last renamer are all trusted */
  textTrusted: boolean;
  /** last time a trusted login added plan/approved */
  approvedAt?: string;
  /** trusted comments newer than job.commentSeen */
  comments: { id: number; body: string }[];
  /** by repository */
  pulls: Record<string, PullObservation>;
}

export type Action =
  | { type: 'wait' }
  | { type: 'cancel'; reason: string }
  | { type: 'finish' }
  | { type: 'replan' }
  | { type: 'approve' }
  | { type: 'comments' }
  | { type: 'block'; kind: BlockKind; reason: string; repo?: string }
  | { type: 'ping-silence'; repo: string }
  | RunAction;

export interface RunAction {
  type: 'run';
  kind: RunKind;
  reason: RunReason;
  repo?: string;
}
