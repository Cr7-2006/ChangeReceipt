# ChangeReceipt

Portable, evidence-backed receipts for software changes in GitHub pull requests.

ChangeReceipt collects completed GitHub check runs for a commit, writes a Markdown
receipt into the workflow workspace, and (on pull request events) creates or updates
one receipt comment on the pull request. Each check links back to its GitHub run.

## Use it

Run this action after your test jobs have completed:

```yaml
name: Change receipt

on:
  pull_request:
  workflow_dispatch:

permissions:
  checks: read
  pull-requests: write

jobs:
  receipt:
    runs-on: ubuntu-latest
    steps:
      - id: receipt
        uses: Cr7-2006/ChangeReceipt@v1
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

The action creates `CHANGE-RECEIPT.md` in the workspace and exposes its path as
the `receipt-path` output. To upload it as a downloadable artifact, add:

```yaml
      - uses: actions/upload-artifact@v4
        with:
          name: change-receipt
          path: ${{ steps.receipt.outputs.receipt-path }}
```

Set `comment: "false"` to skip the pull request comment while still generating the
file. On non-PR events, the file is still generated but no comment is posted.

## Receipt status

- **Verified**: at least one check completed, and every completed check passed or
  was skipped.
- **Needs attention**: a completed check failed, was cancelled, or has another
  non-success conclusion.
- **In progress**: no completed check failed, but one or more checks are unfinished.
- **No evidence found**: GitHub returned no check runs for the commit.

Only completed checks count as evidence. The receipt includes the repository,
commit, workflow run, generation time, and links to individual check runs. It is
an evidence summary, not a cryptographic signature or a guarantee of correctness.

## Develop and test

Requires Node.js 20 or newer. No third-party packages are needed.

```sh
node --test
```

## License

MIT
