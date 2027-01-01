import { ContainerModule } from 'inversify';

import { CiEvaluator } from './ci-evaluator';
import { CommentService } from './comment-service';
import { IssueService } from './issue-service';
import { LabelService } from './label-service';
import { OctokitBuilder } from './octokit-builder';
import { PullRequestService } from './pull-request-service';
import { RepositoryService } from './repository-service';
import { TrustPolicy } from './trust-policy';

export const githubModule = new ContainerModule(({ bind }) => {
  bind(CiEvaluator).toSelf().inSingletonScope();
  bind(CommentService).toSelf().inSingletonScope();
  bind(IssueService).toSelf().inSingletonScope();
  bind(LabelService).toSelf().inSingletonScope();
  bind(OctokitBuilder).toSelf().inSingletonScope();
  bind(PullRequestService).toSelf().inSingletonScope();
  bind(RepositoryService).toSelf().inSingletonScope();
  bind(TrustPolicy).toSelf().inSingletonScope();
});
