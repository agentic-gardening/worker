import { ContainerModule } from 'inversify';

import { GitClient } from './git-client';
import { PatchCommitter } from './patch-committer';

export const gitModule = new ContainerModule(({ bind }) => {
  bind(GitClient).toSelf().inSingletonScope();
  bind(PatchCommitter).toSelf().inSingletonScope();
});
