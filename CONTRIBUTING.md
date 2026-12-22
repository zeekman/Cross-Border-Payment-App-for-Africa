# Contributing

## Before you open a pull request

Run the backend checks locally. They are the same checks CI runs, and CI will not
merge a PR that fails the blocking ones.

Requires Node 22 (see `.nvmrc`).

```bash
cd backend
npm ci
npm run lint   # see note below
npm test
```

From the repository root, you can also run the fast gate that CI runs first:

```bash
# Merge conflict markers anywhere in the repo (should print nothing)
git grep -nE '^(<<<<<<<|=======|>>>>>>>)( |$)'

# Every backend and migration file must parse
git ls-files 'backend/**/*.js' 'database/migrations/*.js' | xargs -n1 node --check
```

### What blocks a merge and what does not

| Check | Blocks merge? |
| --- | --- |
| Conflict markers, syntax check of backend and migration files | Yes |
| ESLint `no-redeclare`, `no-dupe-keys`, `no-dupe-class-members`, `no-unreachable` (`backend/.eslintrc.blocking.js`) | Yes |
| Duplicate route / migration-prefix checks, depcheck, smoke test | Yes |
| Backend and frontend tests | Yes |
| Full ESLint style run (`npm run lint`) | No, informational. The codebase has pre-existing style debt. |

`npm run lint` exits non-zero on the existing debt, so do not treat its overall
result as pass/fail for your PR. Instead, make sure you add no new violations in
the files you touched:

```bash
cd backend
npx eslint path/to/changed-file.js
```

## Keeping your branch clean

- Merge `main` into your branch only when you need its changes. Each merge commit
  must be followed by a fresh CI run before the PR can merge, because branch
  protection requires the branch to be up to date with `main`.
- Never commit conflict markers. The `backend-syntax` job fails within about a
  minute if you do.
- Do not merge a PR with a failing or skipped required check.

## Opening the PR

- Describe what changed and why, and link the issue.
- Include the test command output or the CI run that shows green.
