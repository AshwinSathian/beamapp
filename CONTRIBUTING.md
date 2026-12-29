# Contributing

Bug reports, browser compatibility reports and questions are welcome as GitHub issues. For a transfer that
failed, say which browsers and devices were on each side, whether the connection was direct or relayed (the
screen shows "Relayed"), the size of what you sent, and the exact error text.

## How this codebase works

BeamApp was specified before it was built, and the specification is enforced:

- [docs/spec/](docs/spec/), [spec/params.json](spec/params.json), the test vectors in
  [testdata/vectors](testdata/vectors) and the contract tests listed in
  [.claude/contract-tests.txt](.claude/contract-tests.txt) define correct behaviour.
- `make gate` (part of `make verify`) fails when any of them differs from what
  [.claude/contract-changes.json](.claude/contract-changes.json) records.
- A change in behaviour therefore starts as a change to the spec or an ADR in [docs/adr/](docs/adr/), agreed in
  an issue first. Declare it with `python3 scripts/contract.py open --why "<reason>" <paths>`, edit, then
  `python3 scripts/contract.py close`; the reason shows in the diff and as a warning on the pull request. One
  that edits a contract test to make code pass will not be merged. The check catches slips and shortcuts, and
  does not compare the untracked `.claude/settings.local.json`; the reviewed diff is the real control.

Precedence when documents disagree is in [docs/README.md](docs/README.md). A disagreement is a bug; please
report it.

## Pull requests

1. Open an issue first for anything beyond a small fix, so we agree on the approach.
2. Run `make setup` once, then `make verify` and, for anything that touches the UI or the connection, `make e2e`.
3. Add new tests in new files. Match the surrounding code; comments explain why or point at the spec section.
4. Keep these rules, which review and lint enforce:
   - Nothing in `web/src/engine/` touches the DOM, WebRTC, `window` or `navigator`.
   - Numbers come from `spec/params.json`, never literals.
   - No new npm or Go dependencies without discussion.
   - No inline scripts, `style` attributes or `{@html}`: the CSP blocks them and the e2e suite fails.
   - Colours, spacing and motion only through the `var(--b-*)` design tokens; copy from
     [docs/design/copy.md](docs/design/copy.md).
   - Never log keys, nonces, tokens, file names or signalling payloads.

Commit messages follow `<area>: <what>`, for example `engine: seal and open data frames`.

## Licence

By contributing you agree that your contribution is licensed under the MIT licence of this repository.
