# ChangeReceipt

ChangeReceipt creates portable evidence receipts for GitHub changes. It collects
GitHub Actions check runs and classic commit statuses and writes both a Markdown
receipt (`CHANGE-RECEIPT.md`) and a versioned JSON record
(`CHANGE-RECEIPT.json`). On pull requests it records the head commit separately
from the tested merge commit when GitHub provides a verifiable merge ref.

## Quickstart: pull requests

Use separate jobs: run pull request code with read-only permissions, then run
ChangeReceipt in a job that does not check out or execute that code. This example
uses the immutable action commit `139ac676563165618dc247ba82afed4898f80e58`,
which includes the Node 24 runtime update. Review the action code and use a
reviewed full commit SHA when adopting it. Replace `node --test` with your
repository's test command.

```yaml
name: Test and receipt

on:
  pull_request:

concurrency:
  group: change-receipt-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true

permissions: {}

jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7.0.1
      - uses: actions/setup-node@v7.2.0
        with:
          node-version: 24
      - run: node --test

  receipt:
    needs: test
    if: always()
    runs-on: ubuntu-latest
    permissions:
      actions: read
      checks: read
      pull-requests: read
      statuses: read
      issues: write
    steps:
      - id: receipt
        uses: Cr7-2006/ChangeReceipt@139ac676563165618dc247ba82afed4898f80e58
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          required-checks: test
          fail-on-policy: "false"
      - uses: actions/upload-artifact@v7.0.2
        if: always()
        with:
          name: change-receipt
          path: |
            ${{ steps.receipt.outputs.receipt-path }}
            ${{ steps.receipt.outputs.json-path }}
```

The test job is read-only and is the only job that checks out pull request code.
The receipt job runs after the test job, including when tests fail. `pull-requests:
read` lets the action compare the current PR head with the event head before
commenting; `issues: write` allows it to create or update its own receipt comment.
`actions: read`, `checks: read`, and `statuses: read` allow collection of workflow
metadata, check runs, and classic commit statuses. The action does not need
`contents: read` in the receipt job.

The complete maintained workflow is in
[`examples/safe-pr-workflow.yml`](examples/safe-pr-workflow.yml). This repository
also has a [read-only local-action smoke workflow](.github/workflows/smoke.yml);
it checks out and tests this repository, then runs the action without comment
permissions.

## Inputs and outputs

GitHub Actions maps these input names to runner environment variables using the
actual input name, including hyphens (for example, `required-checks` is exposed as
`INPUT_REQUIRED-CHECKS`). ChangeReceipt reads these names first and accepts
underscore aliases for compatibility.

| Input | Default | Description |
| --- | --- | --- |
| `github-token` | required | Token used to read evidence and optionally write a PR comment. |
| `comment` | `true` | Create or update only a prior receipt authored by `github-actions[bot]`. |
| `required-checks` | empty | Optional comma-separated check/status names required by policy. |
| `fail-on-policy` | `false` | Fail after receipt files are written if configured policy is not passing. |
| `attestation-url` | empty | Optional external attestation URL. It is included as a link and is not verified. |

Outputs are `receipt-path`, `json-path`, `receipt-status`, and `policy-status`.
Set `comment: "false"` to produce receipt files without attempting a PR comment.
Upload both receipt files as artifacts if they need to be retained or downloaded.
The action and examples target Node.js 24; self-hosted runners must support the
Node 24 action runtime.

## Evidence, coverage, and required checks

Each evidence item records its repository, exact commit SHA, identifier, URL,
timestamps, source type, and normalized outcome. For a `pull_request` event whose
ref is exactly `refs/pull/<number>/merge`, ChangeReceipt records `GITHUB_SHA` as
the tested merge SHA and separately records the head SHA from the event payload.
Otherwise the merge SHA is marked unavailable; a `GITHUB_SHA` value alone is not
treated as proof of a tested merge commit. The JSON `change.commit_sha` identifies
the event's primary commit (the PR head on pull requests), while evidence entries
identify their own exact `sha` and `commit_role`.

Required checks target the merge SHA in the base repository when that merge SHA is
available. Otherwise, they target the head SHA in the PR head repository. Policy
matches check/status names case-insensitively, but only evidence from the exact
target repository and SHA counts. Matching is by name; ChangeReceipt does not
validate a trusted check-app identity or prove which actor produced a status.
Each required item is reported as `passed`, `failed`, `pending`,
`skipped`, `neutral`, or `missing`. Policy is informational by default;
`fail-on-policy: "true"` makes a non-passing or incomplete policy fail the action
after it has written the receipt files.

Check runs are reduced to the latest run for each check/app name; classic commit
statuses are reduced to the latest status per context. The current receipt job is
excluded when its check run can be identified. Collection is paginated with
bounded retries and request timeouts. Receipt coverage lists known limitations;
missing/incomplete coverage cannot be described as fully verified. A skipped-only
or neutral-only result is **Inconclusive**, not **Verified**. **Verified** indicates
passing collected evidence under the receipt's reported coverage; it does not prove
code correctness or that no other checks exist.

## Forks and attestations

GitHub may provide read-only `GITHUB_TOKEN` permissions for fork and Dependabot
pull requests. ChangeReceipt does not elevate those permissions or run untrusted
code in the comment-enabled receipt job. If it cannot read fork-head evidence or
write a comment, it records available limitations and still writes the receipt
files; the workflow can upload them as artifacts. The evidence available depends
on the event and the token's repository access.

`attestation-url` is only a user-supplied link to an external record. ChangeReceipt
does not validate the URL, verify the attestation, or claim that the receipt is
signed. No signed evidence is generated by this action.

Sample outputs, including a versioned JSON example, are in
[`examples/receipts`](examples/receipts/). See
[`CONTRIBUTING.md`](CONTRIBUTING.md) for development and documentation guidance.

## Develop and test

Requires Node.js 24 or newer. No third-party dependencies are required.

```sh
node --test
```

## License

MIT
