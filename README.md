# worker

Works on GitHub issues assigned to a bot account. Claude Opus 5.6 makes the changes, in an OpenShell sandbox of
[worker-runner](https://github.com/agentic-gardening/worker-runner). When an issue concerns several repositories,
the change is rolled out in stages: 1 repository, then 3, then the rest, each stage starting once the pull requests
of the previous one are merged.

## Use

1. Create an issue in a public repository. Name or describe the repositories to change.
2. Assign it to the bot and add `status/ready`.
3. The bot writes its plan in the status comment and sets `plan/ready`. Comment to change the plan, or add
   `plan/approved` to start.
4. Follow the status comment. When the bot needs you, it mentions you in a short comment that it deletes afterwards.

| Your comment  | When                      | Effect                                                                                       |
| ------------- | ------------------------- | -------------------------------------------------------------------------------------------- |
| anything      | plan ready                | plans again with your comment                                                                |
| anything      | blocked                   | tries again with your advice; after a closed pull request, continues without that repository |
| `skip`        | blocked on a repository   | leaves it out                                                                                |
| `retry`       | a pull request was closed | opens a new one                                                                              |
| `continue`    | no activity for 5 days    | goes on without waiting for that pull request                                                |
| anything else | rollout running           | advice for the next runs                                                                     |

To stop, close the issue or unassign the bot. Open pull requests stay open.

Only logins in `TRUSTED_LOGINS` can start, approve or answer. On a pull request, members and collaborators of that
repository can ask for changes to it.

## How it runs

`loop.yml` runs for 5 h 30, looks at every job each minute, then starts its successor. A new loop replaces the running
one. The hourly cron only matters if that chain breaks. Each job is stored in a repository variable, `JOB_<issue id>`,
so a new loop resumes where the last one stopped.

## Set up

1. Create the bot account. Invite it to your organizations, or give it write access: GitHub only lets you assign
   members, people with write access and people who already commented. It needs triage rights to change labels.
2. Give it write access to this repository and to `worker-runner`.
3. Create a classic token for it with the `repo` and `workflow` scopes, and save it here as the `BOT_TOKEN` secret.
4. Set the `TRUSTED_LOGINS` variable here, for example `benoitf` (comma separated).
5. Set up `worker-runner`: see its README.

`LOOP_MINUTES` is an optional variable to shorten the loop for a test.

## Develop

```sh
bun install
bun fmt         # needs Bun 1.5; CI runs bun fmt --check
bun run typecheck
bun test        # with coverage, fails below 100 % of lines and functions
```

See what it would do, without writing anything:

```sh
BOT_TOKEN=$(gh auth token) TRUSTED_LOGINS=benoitf bun start --once --dry-run
```

Classes are wired with Inversify in `src/inversify-binding.ts`, one module per folder. Dependencies are injected
through constructors; only the entry point uses the container. `test/worker.test.ts` runs the real container against
GitHub in memory.
