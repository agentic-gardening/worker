import { ContainerModule } from 'inversify';

import { ArtifactReader } from './artifact-reader';
import { ClaudeRunner } from './claude-runner';
import { ContextBuilder } from './context-builder';
import { ResultParser } from './result-parser';

export const claudeModule = new ContainerModule(({ bind }) => {
  bind(ArtifactReader).toSelf().inSingletonScope();
  bind(ClaudeRunner).toSelf().inSingletonScope();
  bind(ContextBuilder).toSelf().inSingletonScope();
  bind(ResultParser).toSelf().inSingletonScope();
});
