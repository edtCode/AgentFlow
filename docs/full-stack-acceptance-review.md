# Full-stack acceptance review

## Support approval

PASS: The support template previously passed only the agent output to the human approval gate, while the mock email node used a hard-coded recipient. The submitted `customerEmail` was not used. The approval API persists the gate's input as its action, and the frontend renders that action directly; neither the API nor renderer dropped a recipient. The original approval therefore authorized the reply text but did not include or bind the recipient.

The template now prepares the recipient, sender, subject and agent-generated text before approval. The email node takes its recipient and text from the approved gate output; sender, subject and mock mode are fixed in the immutable published workflow. The gate recomputes its approval digest on resumption. A browser regression checks the persisted approval-detail API action and rendered recipient using a non-default address, the approved output, and successful mock send. The CLI and integration fixtures now supply the required customer email.

PASS: The targeted invoice/support scenario and all six Playwright scenarios passed, including the GitHub exact-action approval scenario, using isolated infrastructure and mock providers. The first post-fix run reached successful support completion but exposed an incorrect test expectation: mock email output contains an ID and outcome, not the recipient. A subsequent run exposed an ambiguous locator; the test now checks the approved output explicitly and checks the mock outcome separately.

## Other evidence

- PASS: Browser knowledge ingestion publication, base creation, document indexing and retrieval with citations in the targeted and full suite.
- PARTIALLY VERIFIED: Earlier handoffs reported 98 backend tests, 11 frontend tests, synthetic flagship CLI workflows and frontend checks passing. Those historical reports were not independently repeated except as listed here.
- PARTIALLY VERIFIED: The ingestion selector cache invalidation change from the previous checkpoint is supported by passing browser scenarios; its original API response was not captured.
- NOT TESTED: Real providers and external integrations in this session, intentionally deferred.
- The previous checkpoint observed two Prisma request errors in an earlier run; their cause was not captured and they did not recur in the passing runs' output.

## Modified files and remaining verification

This checkpoint changed `examples/part2/customer-support.json`, `scripts/demo-part2.ts`, `tests/integration/knowledge-agents.test.ts` and `apps/web/tests/e2e/full-stack.spec.ts`. Previous checkpoint changes to `apps/web/src/features/editor.tsx` and `apps/web/src/features/templates.tsx` invalidate workflow options. The review documents both checkpoints.

- PASS: `pnpm test:web` (11 tests), `pnpm typecheck:web`, `pnpm lint:web`, and `pnpm build:web`. The build emitted Rollup warnings about dependency annotations.
- PASS: After the browser runs, Docker's container inventory matched the two-container pre-test baseline. An independent process inspection found none of the recorded runner, API, worker, browser-test or preview process IDs still running. Existing containers and services were preserved.
- PASS: `pnpm format:check`.
- PASS: `pnpm exec vitest run tests/integration/knowledge-agents.test.ts -t 'runs all three published examples'` passed one targeted test (nine skipped) against a Testcontainers PostgreSQL database, with inherited database URLs cleared. Docker's container inventory returned to its pre-test baseline, and no matching integration-test or migration processes remained.
- PASS: `git diff --check` found no whitespace errors. This check covers tracked changes; untracked files are listed by `git status`.
- The build warnings identify explanatory comments in Zod 4.6.7 containing the text `@__PURE__`, rather than valid annotations at those comment locations. Rollup removes those comments; the separate annotations on the affected expressions remain. This is a dependency build warning with no demonstrated runtime impact or required dependency change.
- NOT TESTED: Real-provider, production configuration, and deployment-specific checks remain outside this session; a passing mock acceptance suite alone does not establish production readiness.
