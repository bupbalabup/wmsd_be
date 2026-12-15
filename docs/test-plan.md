# Test Plan

**Status:** Approved project baseline — 2026-11-09. Repository CI enforces the changed-line coverage gate for pull requests.

## Test strategy

Use the team-wide test classification in [AGENTS.md](../AGENTS.md). Report 5.1 covers backend functions. Report 5.2 covers workflows across integrated components. Report 5.3 covers complete workflows through the running system. Start with the main successful workflow. Record frontend presentation checks separately.

Use synthetic fixtures only. Isolate integration data from shared or production databases. Record which checks ran, which could not run, why, and what the missing check leaves unverified. Link evidence to the UC in the repository's RTM.

## Changed-line coverage gate

- Require at least **80% line coverage of changed executable lines** in every pull request that changes application source under the repository's `src/**` tree.
- Ignore documentation, test files, configuration, scripts, lockfiles, and non-executable lines for this gate. PRs with no changed application-source lines have no coverage denominator.
- BE runs the Node test suite under `c8` and emits LCOV. FE runs Vitest with the V8 coverage provider and emits LCOV. `diff-cover` checks the LCOV report against `origin/main` with an 80% minimum.
- The CI checkout must include the PR base branch so the comparison is valid. Coverage output is generated under `coverage/` and is not committed.
- This is a changed-line threshold; there is no repository-wide percentage target. The required CI job blocks a PR below threshold; only a manual gate can be waived by the project owner, not the coverage check.

## Current repository test setup

- **BE:** Run `npm run test:unit` for the workflow suites under `test/unit/`. Both `npm test` and `npm run test:coverage` discover `test/**/*.test.js`. CI runs documentation and coverage checks against a disposable MongoDB 8.0 replica set using isolated test databases. See the [CI guide](../git_doc/docs/09_phat_trien/GITHUB_ACTIONS_CI.md) for local and CI commands.
- **FE:** CI runs `pnpm build` and Vitest tests. Tests use Vitest, React Testing Library, and MSW. ESLint remains advisory.
- **Cross-repository:** For API/permission changes, verify the BE contract and FE consumer in their respective repositories; keep the two RTM evidence records separate.

## Evidence expectations

The CI result is the evidence for the automated gate. The author records relevant integration/manual scenarios in the PR or task and links them from the local RTM. Do not claim a test passed unless it ran and passed.
