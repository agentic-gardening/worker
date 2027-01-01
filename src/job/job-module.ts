import { ContainerModule } from 'inversify';

import { ChangeHandler } from './change-handler';
import { ChangePublisher } from './change-publisher';
import { JobBlocker } from './job-blocker';
import { JobFinder } from './job-finder';
import { JobObserver } from './job-observer';
import { JobProcessor } from './job-processor';
import { JobStore } from './job-store';
import { JobTransitions } from './job-transitions';
import { PlanHandler } from './plan-handler';
import { RolloutPolicy } from './rollout-policy';
import { RunCoordinator } from './run-coordinator';
import { StatusRenderer } from './status-renderer';
import { StatusReporter } from './status-reporter';

export const jobModule = new ContainerModule(({ bind }) => {
  bind(ChangeHandler).toSelf().inSingletonScope();
  bind(ChangePublisher).toSelf().inSingletonScope();
  bind(JobBlocker).toSelf().inSingletonScope();
  bind(JobFinder).toSelf().inSingletonScope();
  bind(JobObserver).toSelf().inSingletonScope();
  bind(JobProcessor).toSelf().inSingletonScope();
  bind(JobStore).toSelf().inSingletonScope();
  bind(JobTransitions).toSelf().inSingletonScope();
  bind(PlanHandler).toSelf().inSingletonScope();
  bind(RolloutPolicy).toSelf().inSingletonScope();
  bind(RunCoordinator).toSelf().inSingletonScope();
  bind(StatusRenderer).toSelf().inSingletonScope();
  bind(StatusReporter).toSelf().inSingletonScope();
});
