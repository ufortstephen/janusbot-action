# Janusbot scan

A GitHub Action that flags code that breaks when an API, SDK or framework changes: retired models and endpoints, SDK major versions, deprecated dependencies, and installed versions with security advisories.

It marks the affected lines on the pull request, writes a job summary, keeps one PR comment up to date, and fails the job on a finding at or above `fail-on`.

```yaml
on: pull_request
permissions:
  contents: read
  pull-requests: write   # for the PR comment; drop it and set comment: false to skip
jobs:
  janusbot:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ufortstephen/janusbot-action@v1
        with:
          fail-on: critical   # broken, critical, high, medium, low or none
```

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `path` | `.` | Directory to scan, relative to the repo root. |
| `fail-on` | `critical` | Fail the job on a finding at least this severe: `broken`, `critical`, `high`, `medium` or `low`. `none` only reports. |
| `registry` | `true` | Also ask each dependency's registry (npm, PyPI, Go, crates.io, RubyGems, Maven, NuGet) whether its publisher deprecated it. |
| `advisories` | `true` | Also check exact installed versions (from lockfiles and pins) against OSV security advisories. |
| `categories` | all | Only report these, comma-separated: `api`, `sdk_major`, `security`, `deprecation`, `framework`. |
| `comment` | `true` | Keep one PR comment up to date with the findings. Needs `pull-requests: write`. |
| `token` | `github.token` | Token used to comment on the PR. |

Outputs: `findings` (how many changes affect the code) and `worst` (the most severe finding's severity, empty when there are none). The action sets up Node 24 for the rest of the job.

## Leaving paths out

A `.janusbotignore` at the repo root leaves paths out of the scan, with the same patterns as `.gitignore`:

```
# Sample data that names old APIs on purpose
test/fixtures/
docs/**/*.md
```

## Fixes, not only findings

The [Janusbot GitHub App](https://janusbot.io) opens tested pull requests for what this action finds.

This repository is published from Janusbot's main repository, so pull requests here can't be merged. Report problems in [issues](https://github.com/ufortstephen/janusbot-action/issues).
