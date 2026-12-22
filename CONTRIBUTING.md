# Contributing

ChangeReceipt is a dependency-free Node.js GitHub Action. Node.js 20 or newer is
required.

## Local checks

Run the complete test suite:

```sh
node --test
```

The tests cover the action runner entry point, input environment names, event
payloads, check/status classification, fork-safe comment behavior, pagination,
policy diagnostics, and evidence serialization. The entry-point test uses a local
HTTP server and does not contact GitHub.

## Pull requests

- Keep changes focused and add regression tests for changed behavior.
- Do not add a token, secret, or live GitHub write to a test.
- Keep permissions in examples scoped to the job that needs them.
- Do not claim a receipt is a cryptographic signature or code-correctness guarantee.
- Update the README, examples, and changelog for user-visible changes.
