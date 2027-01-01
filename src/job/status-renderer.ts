import { inject, injectable } from 'inversify';

import { Clock } from '../runtime/clock';
import type { Job, Target } from './model';
import { RolloutPolicy } from './rollout-policy';

const STATE: Record<Target['state'], string> = {
  pending: '⏳ waiting',
  running: '🔧 in progress',
  'pr-open': '👀 in review',
  merged: '✅ merged',
  closed: '❌ closed',
  skipped: '⏭️ skipped',
};

/** Markdown of the status comment. */
@injectable()
export class StatusRenderer {
  constructor(
    @inject(RolloutPolicy) private readonly policy: RolloutPolicy,
    @inject(Clock) private readonly clock: Clock,
  ) {}

  /** Text from a model or from other people: no notifications, no broken table. */
  private safe(text: string): string {
    return text.replaceAll('@', '@\u200b').replaceAll('<!--', '&lt;!--');
  }

  private cell(text: string): string {
    return this.safe(text).replaceAll('|', '\\|').replace(/\s+/g, ' ').slice(0, 300);
  }

  private headline(job: Job): string {
    if (job.phase === 'blocked') return `⛔ **Waiting for your answer.** ${this.safe(job.blocked?.reason ?? '')}`;
    if (job.phase === 'planning') return '📝 **Planning.** Looking for the repositories and the right approach.';
    if (job.phase === 'awaiting-approval')
      return '🟡 **Plan ready.** Add the `plan/approved` label to start, or comment to change the plan.';
    return '🚀 **Rollout in progress.**';
  }

  private nextStep(job: Job): string {
    if (job.retryAt && new Date(job.retryAt) > this.clock.now() && !job.run)
      return `Claude's quota is used up, next try after ${job.retryAt.slice(0, 16)} UTC.`;
    if (job.run)
      return job.run.repo
        ? `Claude is working on ${job.run.repo} (${job.run.reason}).`
        : 'Claude is preparing the plan.';
    if (job.phase !== 'rollout') return '';
    const pending = job.targets.filter(t => t.state === 'pending').length;
    const open = job.targets.filter(t => t.state === 'pr-open').length;
    if (pending === 0) return `Waiting for ${open} open pull request(s) to be merged.`;
    const limit = this.policy.limit(job.targets.filter(t => this.policy.isAccepted(t)).length);
    const stage = limit === 1 ? 'the pilot' : limit === 4 ? 'the second wave (3 repositories)' : 'the last wave';
    return `Working on ${stage}. ${pending} more repositories start as pull requests get merged.`;
  }

  /** Everything but the date, so that an unchanged status is not rewritten. */
  render(job: Job, final?: string): string {
    const parts = [final ? `🏁 **${this.safe(final)}**` : this.headline(job)];
    const next = final ? '' : this.nextStep(job);
    if (next) parts.push(`**Next:** ${next}`);
    if (job.plan) parts.push(`### Plan\n\n${this.safe(job.plan.summary)}\n\n${this.safe(job.plan.approach)}`);
    if (job.plan?.touchesWorkflows) parts.push('⚠️ This plan edits files under `.github/workflows`.');
    if (job.targets.length > 0) {
      const rows = job.targets.map((t, i) => {
        const pr = t.pr ? `[#${t.pr}](https://github.com/${t.repo}/pull/${t.pr})` : '';
        const notes = [
          t.reason,
          t.ciAttempts ? `CI fixes: ${t.ciAttempts}` : '',
          t.accepted ? 'accepted without merge' : '',
        ]
          .filter(Boolean)
          .join(', ');
        return `| ${i + 1} | ${this.cell(t.repo)} | ${STATE[t.state]} | ${pr} | ${t.state === 'pr-open' ? (t.ci ?? '') : ''} | ${this.cell(notes)} |`;
      });
      parts.push(
        `### Repositories\n\n| | Repository | State | PR | CI | Notes |\n|---|---|---|---|---|---|\n${rows.join('\n')}`,
      );
    }
    if (job.lessons.length > 0)
      parts.push(`### Lessons so far\n\n${job.lessons.map(l => `- ${this.cell(l)}`).join('\n')}`);
    parts.push(`Claude cost so far: about $${job.costUsd.toFixed(2)}`);
    return parts.join('\n\n');
  }
}
