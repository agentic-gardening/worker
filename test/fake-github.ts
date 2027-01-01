import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FakeClock } from './fake-clock';

export interface FakeComment {
  id: number;
  node_id: string;
  user: { login: string };
  author_association: string;
  body: string;
  created_at: string;
  updated_at: string;
  editor?: string;
}
export interface FakePull {
  repo: string;
  number: number;
  title: string;
  body: string;
  head: string;
  sha: string;
  state: string;
  merged: boolean;
  mergeable: boolean;
  updated_at: string;
  checks: object[];
  statuses: object[];
  reviews: object[];
  inline: object[];
}
export interface FakeRun {
  id: number;
  name: string;
  inputs: Record<string, string>;
  context: any;
  finished: boolean;
  cancelled: boolean;
  files?: Record<string, string>;
}

/** GitHub in memory, answering the requests of the real Octokit. */
export class FakeGitHub {
  readonly variables = new Map<string, string>();
  readonly comments = new Map<string, FakeComment[]>();
  readonly pulls: FakePull[] = [];
  readonly runs: FakeRun[] = [];
  readonly loops: string[] = [];
  readonly repos = new Map<string, { private?: boolean; archived?: boolean }>();
  readonly commits = new Map<string, { parent: string; email: string }>();
  readonly requests: string[] = [];
  issue = {
    title: 'Bump node',
    body: 'Everywhere',
    state: 'OPEN',
    author: 'benoitf',
    editor: undefined as string | undefined,
    renamer: undefined as string | undefined,
    assignees: ['the-bot'],
    isPrivate: false,
    labels: [] as string[],
    events: [] as object[],
  };
  /** answers this status once, for a method and path prefix */
  failNext?: { match: RegExp; status: number };
  canLabel = true;
  forkReady = true;
  private nextId = 100;
  private readonly clock: FakeClock;

  constructor(clock: FakeClock) {
    this.clock = clock;
  }

  install(): void {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const response = this.answer(new URL(String(url)), init);
      // Octokit's pagination reads it
      Object.defineProperty(response, 'url', { value: String(url) });
      return response;
    }) as typeof fetch;
  }

  // ---- what people do

  label(name: string, actor = 'benoitf'): void {
    this.issue.labels.push(name);
    this.issue.events.push({
      event: 'labeled',
      label: { name },
      actor: { login: actor },
      created_at: this.clock.stamp(),
    });
  }

  say(body: string, login = 'benoitf', where = 'acme/tracker#7', association = 'NONE'): FakeComment {
    const id = this.nextId++;
    const comment = {
      id,
      node_id: `N${id}`,
      user: { login },
      author_association: association,
      body,
      created_at: this.clock.stamp(),
      updated_at: this.clock.stamp(),
    };
    this.comments.set(where, [...(this.comments.get(where) ?? []), comment]);
    return comment;
  }

  finish(output: object | undefined, over: object = {}, patch = 'the patch'): FakeRun {
    const run = this.runs.find(r => !r.finished && !r.cancelled);
    if (!run) throw new Error('no active run');
    run.finished = true;
    const result = { status: 'ok', error: '', cost_usd: 1, base_sha: 'a'.repeat(40), output, ...over };
    run.files = { 'result.json': JSON.stringify(result), 'change.patch': patch };
    return run;
  }

  merge(pull: FakePull): void {
    pull.state = 'closed';
    pull.merged = true;
  }

  // ---- what tests look at

  bot(where = 'acme/tracker#7'): string[] {
    return (this.comments.get(where) ?? []).filter(c => c.user.login === 'the-bot').map(c => c.body);
  }

  get status(): string {
    return this.bot().find(b => b.startsWith('<!-- worker-status -->')) ?? '';
  }

  get pings(): string[] {
    return this.bot().filter(b => b.startsWith('<!-- worker-ping -->'));
  }

  get job(): any {
    return JSON.parse([...this.variables.entries()].find(([k]) => k.startsWith('JOB_'))?.[1] ?? 'null');
  }

  // ---- HTTP

  private answer(url: URL, init: RequestInit = {}): Response {
    const method = init.method ?? 'GET';
    const path = url.pathname;
    this.requests.push(`${method} ${path}`);
    if (this.failNext?.match.test(`${method} ${path}`)) {
      const { status } = this.failNext;
      this.failNext = undefined;
      return Response.json({ message: 'nope' }, { status });
    }
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const accept = new Headers(init.headers).get('accept') ?? '';
    const result = this.route(method, path, url.searchParams, body, accept);
    if (result === undefined) return Response.json({ message: `Not Found ${method} ${path}` }, { status: 404 });
    return result instanceof Response ? result : Response.json(result);
  }

  private route(method: string, path: string, query: URLSearchParams, body: any, accept: string): unknown {
    if (path === '/user') return { login: 'the-bot', id: 42 };
    if (path === '/graphql') return { data: this.graphql(body) };
    if (path === '/search/issues') {
      const match =
        this.issue.state === 'OPEN' &&
        this.issue.labels.includes('status/ready') &&
        query.get('q')?.includes(`author:${this.issue.author}`);
      return {
        total_count: 0,
        items: match ? [{ number: 7, repository_url: 'https://api.github.com/repos/acme/tracker' }] : [],
      };
    }
    const [, owner, repo, rest = ''] = /^\/repos\/([^/]+)\/([^/]+)\/?(.*)$/.exec(path) ?? [];
    const full = `${owner}/${repo}`;
    const key = `${method} ${rest}`;
    let m: RegExpExecArray | null;
    const is = (pattern: RegExp): boolean => (m = pattern.exec(key)) !== null;

    if (is(/^GET actions\/variables$/))
      return {
        total_count: this.variables.size,
        variables: [...this.variables].map(([name, value]) => ({ name, value })),
      };
    if (is(/^(POST|PATCH) actions\/variables/)) {
      this.variables.set(body.name ?? rest.split('/').at(-1), body.value);
      return {};
    }
    if (is(/^DELETE actions\/variables\/(.+)$/)) {
      this.variables.delete(m![1]!);
      return {};
    }
    if (is(/^PUT actions\/workflows\/loop.yml\/enable$/)) return {};
    if (is(/^POST actions\/workflows\/loop.yml\/dispatches$/)) {
      this.loops.push(body.ref);
      return {};
    }
    if (is(/^POST actions\/workflows\/run.yml\/dispatches$/)) {
      const run = {
        id: this.nextId++,
        name: body.inputs.name,
        inputs: body.inputs,
        context: JSON.parse(body.inputs.context),
        finished: false,
        cancelled: false,
      };
      this.runs.push(run);
      return { workflow_run_id: run.id };
    }
    if (is(/^GET actions\/workflows\/run.yml\/runs$/))
      return { workflow_runs: this.runs.map(r => ({ id: r.id, display_title: r.name })) };
    if (is(/^GET actions\/runs\/(\d+)$/)) return { status: this.run(m!).finished ? 'completed' : 'in_progress' };
    if (is(/^POST actions\/runs\/(\d+)\/cancel$/)) {
      this.run(m!).cancelled = true;
      return {};
    }
    if (is(/^GET actions\/runs\/(\d+)\/artifacts$/))
      return { artifacts: this.run(m!).files ? [{ id: this.run(m!).id, name: 'result' }] : [] };
    if (is(/^GET actions\/artifacts\/(\d+)\/zip$/))
      return new Response(this.zip(this.run(m!).files!), { headers: { 'content-type': 'application/zip' } });
    if (is(/^GET actions\/jobs\/\d+\/logs$/))
      return new Response('boom at line 3', { headers: { 'content-type': 'text/plain' } });

    if (is(/^GET issues\/\d+\/events$/)) return this.issue.events;
    if (is(/^GET issues\/(\d+)\/comments$/)) return this.comments.get(`${full}#${m![1]}`) ?? [];
    if (is(/^POST issues\/(\d+)\/comments$/)) return this.say(body.body, 'the-bot', `${full}#${m![1]}`);
    if (is(/^PATCH issues\/comments\/(\d+)$/)) {
      this.comment(Number(m![1])).body = body.body;
      return {};
    }
    if (is(/^DELETE issues\/comments\/(\d+)$/)) {
      for (const [where, list] of this.comments)
        this.comments.set(
          where,
          list.filter(c => c.id !== Number(m![1])),
        );
      return {};
    }
    if (is(/^POST labels$/)) return this.canLabel ? {} : undefined;
    if (is(/^PUT issues\/\d+\/labels$/)) {
      if (!this.canLabel) return undefined;
      this.issue.labels = body.labels;
      return [];
    }
    if (is(/^PATCH issues\/\d+$/)) {
      this.issue.state = body.state.toUpperCase();
      return {};
    }

    if (is(/^POST forks$/)) return { full_name: `the-bot/${repo}` };
    if (is(/^GET branches$/)) return this.forkReady ? [{ name: 'main' }] : [];
    if (is(/^GET commits\/([^/]+)$/)) {
      const c = this.commits.get(m![1]!)!;
      return { parents: [{ sha: c.parent }], commit: { author: { email: c.email } } };
    }
    if (is(/^GET commits\/([^/]+)\/check-runs$/))
      return { total_count: 0, check_runs: this.bySha(m![1]!)?.checks ?? [] };
    if (is(/^GET commits\/([^/]+)\/status$/)) return { statuses: this.bySha(m![1]!)?.statuses ?? [] };
    if (is(/^GET pulls$/))
      return this.pulls.filter(p => p.repo === full && p.state === 'open' && p.head === query.get('head'));
    if (is(/^POST pulls$/)) {
      const pull: FakePull = {
        repo: full,
        number: this.nextId++,
        title: body.title,
        body: body.body,
        head: body.head,
        sha: 'a'.repeat(40),
        state: 'open',
        merged: false,
        mergeable: true,
        updated_at: this.clock.stamp(),
        checks: [],
        statuses: [],
        reviews: [],
        inline: [],
      };
      this.pulls.push(pull);
      return pull;
    }
    if (is(/^GET pulls\/(\d+)$/)) {
      if (accept.includes('diff'))
        return new Response('d'.repeat(20_001), { headers: { 'content-type': 'text/plain' } });
      const p = this.pull(m!);
      return {
        ...p,
        mergeable_state: p.mergeable ? 'clean' : 'dirty',
        head: { sha: p.sha, ref: p.head.split(':')[1], repo: { full_name: `the-bot/${repo}` } },
      };
    }
    if (is(/^GET pulls\/(\d+)\/reviews$/)) return this.pull(m!).reviews;
    if (is(/^GET pulls\/(\d+)\/comments$/)) return this.pull(m!).inline;
    if (key === 'GET ') {
      const known = this.repos.get(full);
      return known && { full_name: full, default_branch: 'main', private: false, archived: false, ...known };
    }
    return undefined;
  }

  private graphql({ query, variables }: { query: string; variables: { id?: string } }): unknown {
    if (query.includes('node(')) {
      const c = [...this.comments.values()].flat().find(x => x.node_id === variables.id);
      return { node: { lastEditedAt: c?.editor ? 'x' : null, editor: c?.editor ? { login: c.editor } : null } };
    }
    const i = this.issue;
    return {
      repository: {
        isPrivate: i.isPrivate,
        issue: {
          fullDatabaseId: '9001',
          title: i.title,
          body: i.body,
          state: i.state,
          lastEditedAt: i.editor ? 'x' : null,
          author: { login: i.author },
          editor: i.editor ? { login: i.editor } : null,
          assignees: { nodes: i.assignees.map(login => ({ login })) },
          labels: { nodes: i.labels.map(name => ({ name })) },
          timelineItems: { nodes: i.renamer ? [{ actor: { login: i.renamer } }] : [] },
        },
      },
    };
  }

  private zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
    const dir = mkdtempSync(join(tmpdir(), 'fake-zip-'));
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    execFileSync('zip', ['-q', 'a.zip', ...Object.keys(files)], { cwd: dir });
    const data = new Uint8Array(readFileSync(join(dir, 'a.zip')));
    rmSync(dir, { recursive: true });
    return data;
  }

  private run(m: RegExpExecArray): FakeRun {
    return this.runs.find(r => r.id === Number(m[1]))!;
  }
  private pull(m: RegExpExecArray): FakePull {
    return this.pulls.find(p => p.number === Number(m[1]))!;
  }
  private bySha(sha: string): FakePull | undefined {
    return this.pulls.find(p => p.sha === sha);
  }
  private comment(id: number): FakeComment {
    return [...this.comments.values()].flat().find(c => c.id === id)!;
  }
}
