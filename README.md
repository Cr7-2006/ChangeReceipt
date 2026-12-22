# ChangeReceipt

ChangeReceipt creates portable, evidence-backed receipts for GitHub changes. It
collects GitHub Actions check runs and classic commit statuses for the exact commit
and, on pull requests, separately records the PR head and tested merge commits.
It writes both `CHANGE-RECEIPT.md` and a versioned `CHANGE-RECEIPT.json`.

## Safe pull request integration

Use separate jobs: run untrusted pull request code with read-only permissions, then
run ChangeReceipt in a job that does not check out or execute that code. The receipt
job runs even when tests fail. The [complete example](examples/safe-pr-workflow.yml)
uploads both receipts as an artifact.
The example tracks `main`; production workflows should pin the action to a reviewed
commit SHA.

```yaml
permissions: {}

jobs:
  test:
    permissions:
      contents: read
    # Check out and test the pull request here.

  receipt:
    needs: test
    if: always()
    permissions:
      actions: read
      checks: read
      statuses: read
      issues: write
    # Do not check out or execute pull request code in this job.
```

GitHub downgrades token write permissions for fork and Dependabot pull requests.
If a comment cannot be written, the action warns and still produces receipt files.
The workflow only listens for `pull_request`, not `issue_comment`, so its own
comment does not recursively trigger another receipt run.

## Inputs and outputs

| Input | Default | Description |
| --- | --- | --- |
| `github-token` | required | Token used to read evidence and optionally write a PR comment. |
| `comment` | `true` | Create or update only a prior receipt by `github-actions[bot]`. |
| `required-checks` | empty | Optional comma-separated names of required checks. |
| `fail-on-policy` | `false` | Fail after writing receipts if configured policy is not passing. |
| `attestation-url` | empty | Optional external attestation link; ChangeReceipt does not verify it. |

Outputs include `receipt-path`, `json-path`, `receipt-status`, and `policy-status`.
Set `comment: "false"` to generate artifact files without a PR comment.

## Evidence and policy

Each evidence item records its source repository, exact commit SHA, identifier, URL,
timestamps, source type, and normalized result. Check runs are reduced to the latest
run for each check/app name; commit statuses are reduced to the latest status per
context. The current receipt job is excluded using the current run's job metadata.
Pagination, retries, and per-request timeouts are bounded.

Results distinguish `passed`, `failed`, `skipped`, `neutral`, `missing`, and
`pending`. A skipped-only or neutral-only result is **Inconclusive**, never
**Verified**. **Verified** means at least one item passed and none failed or remain
pending; it does not guarantee code correctness.

Policy checks match evidence names case-insensitively. A required check is passing
only when evidence with that name passed. Missing, pending, skipped, neutral, and
failed checks have separate diagnostics. Policy is report-only by default; opt into
failure with `fail-on-policy: "true"`.

When a fork head commit is not readable from the base repository token, the action
records the limitation and still collects evidence for the merge commit. Receipt
metadata lists available coverage and limitations. A supplied attestation URL is
only a link; it is not a signature and is not verified by ChangeReceipt.

Sample outputs are in [`examples/receipts`](examples/receipts/). See
[`CONTRIBUTING.md`](CONTRIBUTING.md) to run tests and contribute.

## Develop and test

Requires Node.js 20 or newer. No third-party dependencies are required.

```sh
node --test
```

## License

MIT
