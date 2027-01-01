import { injectable } from 'inversify';

import type { Issue } from '../github/issue-service';
import type { Job, Target } from './model';

/** Changes of the job data. No I/O here. */
@injectable()
export class JobTransitions {
  create(issue: Issue): Job {
    const { owner, repo, number, id, title, textHash } = issue;
    return {
      owner,
      repo,
      number,
      issueId: id,
      title,
      phase: 'planning',
      textHash,
      targets: [],
      lessons: [],
      guidance: [],
      commentSeen: 0,
      runCount: 0,
      failures: 0,
      costUsd: 0,
    };
  }

  approve(job: Job): void {
    job.phase = 'rollout';
    job.approved = true;
  }

  replan(job: Job, title: string, textHash: string): void {
    job.phase = 'planning';
    job.approved = false;
    job.title = title;
    job.textHash = textHash;
  }

  clearRun(job: Job): void {
    const target = job.targets.find(t => t.repo === job.run?.repo);
    if (target?.state === 'running') target.state = 'pending';
    job.run = undefined;
  }

  addLesson(job: Job, text: string): void {
    const lesson = text.trim().slice(0, 500);
    if (lesson && !job.lessons.includes(lesson)) job.lessons = [...job.lessons, lesson].slice(-20);
  }

  target(job: Job, repo: string | undefined): Target {
    const target = job.targets.find(t => t.repo === repo);
    if (!target) throw new Error(`${repo} is not a target of this job`);
    return target;
  }

  /** Applies a trusted comment: an answer when blocked, a plan change when waiting for approval, advice otherwise. */
  applyComment(job: Job, body: string, textHash: string): void {
    const word = body.trim().split(/\W/, 1)[0]!.toLowerCase();
    const blocked = job.blocked;

    if (job.phase === 'blocked' && blocked) {
      const target = job.targets.find(t => t.repo === blocked.repo);
      job.blocked = undefined;
      job.failures = 0;
      job.phase = job.approved ? 'rollout' : 'planning';
      if (blocked.kind === 'edited') {
        job.acceptedHash = textHash;
      } else if (target && blocked.kind === 'closed' && word === 'retry') {
        Object.assign(target, { state: 'pending', pr: undefined, ci: undefined, ciAttempts: 0, silencePinged: false });
      } else if (target && (blocked.kind === 'closed' || word === 'skip')) {
        target.state = 'skipped';
        target.reason = blocked.kind === 'closed' ? 'pull request closed without merging' : 'skipped on request';
      } else if (target) {
        target.ciAttempts = 0;
      }
    } else if (job.phase === 'awaiting-approval') {
      job.phase = 'planning';
    } else if (word === 'continue') {
      for (const target of job.targets) if (target.silencePinged && target.state === 'pr-open') target.accepted = true;
    }
    if (!['skip', 'retry', 'continue'].includes(body.trim().toLowerCase())) job.guidance.push(body.slice(0, 4000));
  }

  /** New plan: repositories already worked on keep their state. */
  mergeTargets(old: Target[], repos: string[], skipped: { repo: string; reason: string }[], now: string): Target[] {
    const started = old.filter(t => t.state !== 'pending' && t.state !== 'skipped');
    const known = new Set(started.map(t => t.repo.toLowerCase()));
    const fresh = (repo: string, rest: Partial<Target>): Target[] => {
      if (known.has(repo.toLowerCase())) return [];
      known.add(repo.toLowerCase());
      return [{ repo, state: 'pending', ciAttempts: 0, feedbackSeen: now, ...rest }];
    };
    return [
      ...started,
      ...repos.flatMap(repo => fresh(repo, {})),
      ...skipped.flatMap(({ repo, reason }) => fresh(repo, { state: 'skipped', reason: reason.slice(0, 300) })),
    ];
  }
}
