import { Octokit } from '@octokit/rest';
import { injectable } from 'inversify';

@injectable()
export class OctokitBuilder {
  /** first version whose workflow dispatch returns the run id */
  static readonly API_VERSION = '2026-03-10';

  /** `dryRun`: reads go through, writes are only printed. */
  build(token: string, dryRun: boolean): Octokit {
    const octokit = new Octokit({ auth: token });
    octokit.hook.before('request', options => {
      options.headers['x-github-api-version'] = OctokitBuilder.API_VERSION;
    });
    if (dryRun) {
      octokit.hook.wrap('request', async (request, options) => {
        // every GraphQL call of the worker is a query
        if (options.method === 'GET' || options.url === '/graphql') return request(options);
        const { headers: _, request: __, ...shown } = options;
        console.log(`[dry-run] ${options.method} ${options.url} ${JSON.stringify(shown).slice(0, 400)}`);
        return { status: 200, url: options.url, headers: {}, data: {} } as never;
      });
    }
    return octokit;
  }
}
