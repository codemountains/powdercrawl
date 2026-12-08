# AGENTS.md

- Think, answer, and write plans in Japanese. Technical terms, identifiers, and commands may be in English.
- Write commit messages, pull request titles, and pull request descriptions in English. Use the [pull request template](.github/pull_request_template.md) for the description.
- Open pull requests that pass CI. Before opening one, save the description as `.tmp/pr-body.md` and fix what [`node scripts/check-pr-body.mjs .tmp/pr-body.md`](scripts/check-pr-body.mjs) reports.
- Report results and get the user's approval before merging a pull request. Deploy only when the user asks. After merging, run `git pull --ff-only origin main` on `main`.
- Read [Product](docs/product.md) for goals and non-goals, and [Architecture](docs/architecture.md#where-things-are-defined) for where each behavior is defined in code.

## Documentation

The code is the source of truth. Documents hold only the why ([product](docs/product.md), [architecture](docs/architecture.md)), external facts ([data sources](docs/data-sources.md)), and human procedures ([operations](docs/operations.md)). Link to the defining code instead of restating it; `npm test` checks the links, the language, and the facts that Markdown already restates. Explain metrics, quality, and observation times on the public Metrics and quality page (`apps/worker/src/web/pages/guide.ts`). Track planned features in GitHub Issues, and put measurement results in the pull request or issue.
