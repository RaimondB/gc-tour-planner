# Branching + PRs

## Branches

- `main` — always deployable and **branch-protected**: changes land only via a pull request with green CI; no direct pushes or force-pushes. **prod tracks `main`** (see Development workflow).
- Feature branches: `<area>/<short-slug>`, e.g. `planner/marginal-trim`, `infra/deploy-uat`. Claude sessions use `claude/<short-slug>`.
- No long-lived release branches — prod is cut from `main`.

## Development workflow (dev → PR → UAT → main → prod)

The path for any change, from idea to running in prod:

1. **Branch** off `main` ([names](#branches)). `main` is protected — you can't push to it directly.
2. **Build and self-validate on dev.** Iterate with `pnpm dev` — the isolated `gctp-dev` compose project on shifted ports (see [release-and-deploy.md](release-and-deploy.md)); run unit / integration / e2e ([testing.md](testing.md)).
3. **Review,** as much as [the change's level](testing.md#how-much-review-a-change-needs) asks for. Claude sessions follow the [`feature`](../../.claude/skills/feature/SKILL.md) skill from brief to merge.
4. **[Push](#pushing) + open a PR** into `main`. CI is the **final validation gate** (build / lint / typecheck / test / licenses / docs-links / e2e).
5. **UAT, when the owner wants to try the change** before the merge, with [`pnpm uat`](release-and-deploy.md#putting-a-branch-on-uat-pnpm-uat). Offer it once the PR's CI is green, browser tests included.
6. **Accept + merge** once CI is green, with `pnpm land` (see [Merge policy](#merge-policy)).
7. **Promote to prod,** by hand after the merge ([steps](release-and-deploy.md#environments--promotion)).

## Pushing

- **Push only what is [ready to push](testing.md#how-much-review-a-change-needs).** Pushing a feature branch and opening its PR then need no approval from the owner.
- **A fix for a CI error** may go without a new review, unless it changes what the change does or what a test checks.
- **Conflicts you solved** while taking in `main` go through the review first (at Low, the checklist).
- **Batch commits:** every push to an open PR [runs CI again](testing.md#the-full-set-runs-on-github).

## Commit messages

Conventional Commits, scoped to the area touched:

- `feat(planner): loop-aware Pass 2 legs + numbered tour UI`
- `fix(web): MapLibre style fallback + container resize observer`
- `feat(infra): UAT deployment via reverse proxy + planner env knobs`
- `docs(planner): add PLANNER_TUNING.md`
- `chore(deps): bump kysely to 0.27.x`

Tense: imperative (`add`, `fix`, `update`) — not past tense.

Body: focus on the **why**, not the what. The diff already shows what. Keep to one paragraph; use bullets sparingly.

Trailer: when a Claude-assisted commit goes in, include the `Co-Authored-By` line that Claude Code emits.

## PRs

Use the [PR template](../../.github/PULL_REQUEST_TEMPLATE.md). One logical change per PR. A PR that does three unrelated things should be three PRs.

Title: Conventional Commit format, summarising the whole PR. It appears in the merge commit, and the PR's own commits stay in the history too (see [Merge policy](#merge-policy)), so each commit message must also stand on its own.

Keep PRs small enough to review in one sitting (~400 lines diff is a rough north star). Long-running multi-PR work (e.g. a milestone) gets a tracking issue.

## Merge policy

`main` is **branch-protected** (configured on GitHub):

- A pull request is required — direct pushes to `main` are blocked.
- The **`build`** and **`licenses`** CI checks must pass, and the branch must be up to date with `main`, before merge. (`docs-links` also runs, but isn't required — see [CI gate](#ci-gate).)
- No force-pushes or deletions of `main`.
- The commit status **`owner-approval`** must be set on the PR's last commit. It is a required check like the two above, so GitHub refuses a merge the owner didn't approve. A new commit doesn't have it.
- **The protection applies to admins too**, so there is no bypass, also not for a hotfix.
- **0 required approvals** while this is a solo project: you can't approve your own PR, so `owner-approval` does that job. Raise this once there are collaborators.
- Conversation resolution is required before merge.

**A PR that changes anything in `packages/db/migrations/` first gets one extra look,** also when it skips UAT: run `pnpm uat check <branch>` in the main folder on the UAT host, just before step 1. It finds a changed [final migration](migrations.md#when-a-migration-is-final) and migrations that would merge in the wrong order. It only reads and needs no Allow. `pnpm land` doesn't do this for you.

- Solve every reason that is about a migration before you go on. Its warnings under "Look at this first" are about migrations too: tell the owner.
- For a PR that skips UAT, these reasons don't count: a missing setting, a change to another service, a network or a volume, `api`, `jobs` or `web` that isn't running, and everything about `UAT_BACKUP_DIR`, the backup's space and `DATABASE_URL`.
- When it stops without the list "can't go to UAT yet", such as when UAT's database isn't running, it hasn't looked at the migrations. Solve that and run it again.

Land a PR with two commands ([scripts/land.mjs](../../scripts/land.mjs)):

1. `pnpm land:check <pr>` only reads. It says why the PR can't land yet, or prints the exact command for step 2.
2. `pnpm land <pr> <full commit> '<PR title>'` sets `owner-approval` on that commit and merges it. **The owner's yes to this command is the acceptance of the change and covers this merge;** don't ask for it separately. In a Claude session that yes is the Allow on the permission request for the command. The message just before it says what changed, with screenshots and known limits; there is no separate card or typed yes. Offer UAT, with things to try, before that. After a new commit, ask again and say what changed.

- **Run both from an up-to-date checkout of `main`,** not from the PR's branch: a branch that changes the script would land itself by its own rules.
- `pnpm land` changes nothing unless the PR is open, not a draft, goes to `main`, and has exactly that last commit and title; the branch is up to date with `main`; every review conversation is resolved; and every check that ran on the commit is finished and green, so also `docs-links`. `build`, `licenses` and `e2e` must have run; only a PR that changes nothing but Markdown may lack `e2e`.
- It looks at the PR again just before it sets the mark. A gap of about a second stays, in which someone could change the title or the base branch; the command then reports that the PR isn't merged as approved. The commit can't change unnoticed: GitHub merges only the one given.
- **When the merge doesn't happen, it takes the mark back** (`owner-approval` becomes `failure`), also after Ctrl-C. Solve the reason it gives and run the command again. If it says the mark may still be there, stop and tell the owner: that commit could be merged without a new approval.
- **After a forced kill** (`SIGKILL`, a crash) or when it doesn't know the result, look at the PR. If it is still open, run the same line again.
- When the PR was already merged as given, it says so and changes nothing.
- Don't set `owner-approval` by hand and don't merge with `gh pr merge` or the button on GitHub.

Then:

- **Merge commit, never squash or rebase-merge** (`pnpm land` does this). The PR's commits stay in the history as they were tested, and the merge commit groups them: `git log --first-parent main` shows one entry per PR.
- **Bring the branch up to date with `main` first**, by merging `main` into it: that keeps the reviewed commits unchanged (see [Several PRs in flight](#several-prs-in-flight)).
- **Tidy the branch before the first push.** Each commit is one logical step with a Conventional Commit message. Fold fixups and WIP commits into the commit they belong to.
- **Undo a PR** by reverting its merge commit: `git revert -m 1 <merge-commit>`. To bring the change back later, revert that revert first; merging the same branch again doesn't restore it.
- After the first push, add commits instead of rewriting them. If a rewrite is needed, such as to remove a private word, use `--force-with-lease`. Never force-push to `main`.
- Never skip pre-commit hooks or sign-off (`--no-verify`, `--no-gpg-sign`) unless the user explicitly asks. If a hook fails, fix the cause, don't bypass.

### What to test after taking in `main`

- **`main` hasn't moved** since your checks: the tested code is unchanged, so nothing runs again.
- **`main` has moved:** GitHub's checks on the PR are the full run. Locally, run only the tests for the parts that both sides changed, or where you solved a conflict.
- **Database tests** (`pnpm verify integration`): also run them locally when either side changed something they use: the API, the database, `packages/shared`, dependencies, `infra/` or `scripts/`. That holds for as long as GitHub doesn't run them on PRs.
- **Two more checks that GitHub doesn't run,** also locally when either side changed that part: [`check:pwa-account`](testing.md#which-checks-a-change-needs) for accounts or the service worker, and [planning on real routes](testing.md#affected-browser-tests) for routing, tour planning or OSRM.
- **The [attack tests](security-testing.md#run-the-scripted-checks),** if the change needed them: again only when what came in from `main` touches the API, sign-in or the server setup.

### Several PRs in flight

Parallel sessions each work on their own branch in their own worktree (with its own dev slot, see [release-and-deploy.md](release-and-deploy.md#parallel-worktrees-dev-slots)). Branch protection requires a branch to be up to date with `main`, so merges land **one at a time, in an agreed order**:

1. Land the first PR on green CI.
2. Merge the new `main` into the next branch, [test what that asks for](#what-to-test-after-taking-in-main), and [push](#pushing).
3. Wait for its CI, then land it; repeat. The new commit needs its own `owner-approval`, so ask the owner only when the PR is next.

After a merge, delete the remote branch, then `pnpm dev:slot drop` and `git worktree remove` the worktree, then delete the local branch, which git refuses while a worktree has it checked out.

`gh pr edit` fails on this repository (a deprecated Projects API call); change a PR's body with `gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -F body=@<file>`.

## CI gate

Two CI checks **gate** every PR (both required by branch protection, next to [`owner-approval`](#merge-policy)):

- **`build`** — `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`. Note: `format:check` does **not** cover Markdown — that's hand-authored prose; see `docs-links` for the check that does apply to it.
- **`licenses`** — `pnpm licenses:check`. Every runtime dep must be GPLv3-compatible, but this check inspects only the root package, not the dependencies: check those by hand.

Two checks are **not required** by GitHub (deliberately **not** in branch protection's required list), but `pnpm land` looks at them:

- **`e2e`** — all browser tests, on every PR that changes more than Markdown ([testing.md](testing.md#the-full-set-runs-on-github), [ADR-0041](../adr/0041-e2e-in-ci-with-fake-osrm.md)). `pnpm land` refuses such a PR without a green run. GitHub itself can't require it: a PR with only Markdown would wait forever for a run that never starts.
- **`docs-links`**, on every PR — lychee, run **offline**: flags relative links and in-page `#anchor`s between Markdown files that don't resolve to a real path/heading. It goes red on a broken link as a visible signal, and `pnpm land` refuses while it is red: fix the link in the PR. External URLs are intentionally **not** checked (non-deterministic). This is the integrity check for our heavily cross-linked docs/ADRs now that Prettier no longer touches Markdown.

`pnpm land` refuses on any red or unfinished check, required or not. That goes for the `uat-command` workflow too, which runs when a PR changes [`pnpm uat` or what its test uses](testing.md#which-checks-a-change-needs).

> To make GitHub require `docs-links` too, add it to branch protection's required-status-checks list (a GitHub repo setting).
