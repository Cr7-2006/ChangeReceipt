# Changelog

## Unreleased

- Run the action and workflows on Node.js 24; assert smoke receipt files and schema.
- Align receipt examples with emitted coverage and required-policy target fields.
- Accept the GitHub runner's hyphenated `INPUT_GITHUB-TOKEN` input name.
- Read hyphenated action inputs first, with legacy underscore aliases.
- Record PR head and tested merge SHAs separately and scope required-check policy
  to the exact target repository and commit.
- Collect check runs and classic commit statuses, exclude the current receipt job,
  report incomplete coverage, and preserve receipt files when fork comment writes
  are denied.
- Add versioned JSON receipts, optional fail-on-policy behavior, and documentation
  for least-privilege integration, forks, and external attestation limitations.
