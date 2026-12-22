<!-- changereceipt -->
## ChangeReceipt

**Status:** Failed
**Policy status:** failed

- **Repository:** `example/service`
- **Commit:** [abc123abc123](<https://github.com/contributor/service/commit/abc123abc123abc123abc123abc123abc123abcd>)
- **Workflow run:** [View run](<https://github.com/example/service/actions/runs/201>)
- **Run attempt:** 1
- **Generated:** 2026-01-15T13:30:00.000Z
- **Coverage complete:** yes
- **Evidence:** 1 passed, 1 failed, 0 skipped, 0 neutral, 0 missing, 0 pending
- **Pull request:** #43
- **PR head commit:** [abc123abc123](<https://github.com/contributor/service/commit/abc123abc123abc123abc123abc123abc123abcd>)
- **Tested merge commit:** [def456def456](<https://github.com/example/service/commit/def456def456def456def456def456def456def0>)

### Evidence

- **FAILED** - [test](<https://github.com/example/service/actions/runs/201/job/9011>) (check_run, pull_request_merge; failure)
- **PASSED** - [external-ci](<https://ci.example.test/build/8011>) (commit_status, pull_request_merge; success)

### Required checks

Policy target: example/service @ `def456def456def456def456def456def456def0`

- **FAILED** - test
