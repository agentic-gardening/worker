import { ContainerModule } from 'inversify';

import { Clock } from './clock';
import { Logger } from './logger';
import { LoopWorkflow } from './loop-workflow';

export const runtimeModule = new ContainerModule(({ bind }) => {
  bind(Clock).toSelf().inSingletonScope();
  bind(Logger).toSelf().inSingletonScope();
  bind(LoopWorkflow).toSelf().inSingletonScope();
});
