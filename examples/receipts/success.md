<!-- changereceipt -->
## ChangeReceipt

**Status:** Verified
**Policy status:** passed

- **Repository:** `example/service`
- **Commit:** [abc123abc123](<https://github.com/contributor/service/commit/abc123abc123abc123abc123abc123abc123abcd>)
- **Workflow run:** [View run](<https://github.com/example/service/actions/runs/200>)
- **Run attempt:** 1
- **Generated:** 2026-01-15T12:30:00.000Z
- **Coverage complete:** yes
- **Evidence:** 2 passed, 0 failed, 0 skipped, 0 neutral, 0 missing, 0 pending
- **Pull request:** #42
- **PR head commit:** [abc123abc123](<https://github.com/contributor/service/commit/abc123abc123abc123abc123abc123abc123abcd>)
- **Tested merge commit:** [def456def456](<https://github.com/example/service/commit/def456def456def456def456def456def456def0>)

### Evidence

- **PASSED** - [test](<https://github.com/example/service/actions/runs/200/job/9001>) (check_run, pull_request_merge; success)
- **PASSED** - [external-ci](<https://ci.example.test/build/8001>) (commit_status, pull_request_merge; success)

### Required checks

Policy target: example/service @ `def456def456def456def456def456def456def0`

- **PASSED** - test
