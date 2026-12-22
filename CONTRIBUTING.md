# Contributing

ChangeReceipt is a dependency-free Node.js 24 GitHub Action.

## Local development

Run the complete test suite and syntax check:

```sh
node --test
node --check src/index.js
```

The tests cover the real GitHub runner input environment names (including hyphenated
inputs), event payloads, check/status classification, fork-safe comment behavior,
pagination, policy diagnostics, and receipt serialization. The entry-point test
uses a local HTTP server; it does not contact GitHub or perform live comment writes.

## Behavior and documentation

When changing action behavior, preserve the distinction between the PR head SHA
and a merge SHA verified from the `pull_request` event/ref. Required-check policy
must remain scoped to evidence for its exact repository and SHA. Document
limitations explicitly: receipt coverage is not a code-correctness guarantee, and
an `attestation-url` is a link that this action does not verify.

Update the README, changelog, and relevant workflow/receipt examples when user-visible
behavior changes. Keep workflow examples aligned with `action.yml`; GitHub runner
input environment names use the hyphenated input name, such as
`INPUT_REQUIRED-CHECKS`. Keep receipt jobs separate from jobs that check out or
execute untrusted pull request code. The comment-enabled job needs `pull-requests:
read` for freshness checks and `issues: write` for comments, alongside only the
read scopes required to collect workflow metadata, checks, and commit statuses.
Keep tokens out of tests and examples.

The JSON examples under `examples/receipts/` are versioned records. If the receipt
schema changes, update the samples to match the emitted shape and identify the
schema version; do not present sample data as live or signed evidence.

## Pull requests

- Keep changes focused and add regression tests for changed behavior.
- Do not add a token, secret, or live GitHub write to a test.
- Keep permissions scoped to the job that needs them and do not run untrusted PR
  code in a job with comment-write permissions.
- Do not claim a receipt is a cryptographic signature or code-correctness guarantee.
- Report hosted checks, live comment behavior, and other unverified integration
  behavior accurately.
