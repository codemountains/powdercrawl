# Contributing

Bug reports, data accuracy reports, and pull requests are welcome. Issues may be written in Japanese or English.

## Before you start

- **Report a bug or a wrong number** by [opening an issue](https://github.com/codemountains/powdercrawl/issues). For data problems, include the station, the observation time, the page URL or MCP tool call, and the value you expected with its source, such as the JMA page.
- **Propose larger changes in an issue first.** Powdercrawl intentionally stays small. Check the [out-of-scope list](docs/product.md#out-of-scope) and the [design principles](docs/product.md#design-principles) before proposing a feature.
- **Report vulnerabilities privately.** Follow the [security policy](SECURITY.md), not a public issue.

## Set up

Follow [Run locally](README.md#run-locally) in the README. The [Nix development shell](docs/operations.md#nix-development-shell) provides the Node.js and npm versions that CI uses.

## Make the change

- [Where things are defined](docs/architecture.md#where-things-are-defined) maps each behavior to the code that owns it.
- The code is the source of truth. When a change affects a goal, an upstream fact, or a manual procedure, update the matching document in `docs/` in the same pull request. Link to the defining code instead of restating it.
- Explain new metrics, quality codes, and observation times on the public Metrics and quality page in `apps/worker/src/web/pages/guide.ts`.
- If you add, remove, or change an MCP tool, follow [MCP tool changes](docs/operations.md#mcp-tool-changes) and update the tool table in the [README](README.md#tools).

## Check

Run these before you open a pull request:

```sh
npm run lint
npm run check
npm test
```

The [Check workflow](.github/workflows/check.yml) also runs the browser and end-to-end tests on every pull request. [Tests](docs/operations.md#tests) explains each command and what it needs, such as an installed Google Chrome for `npm run test:browser`.

## Open a pull request

- Write commit messages, the pull request title, and the description in English.
- Fill in every required section of the [pull request template](.github/pull_request_template.md). Add screenshots for user-visible web changes. CI checks the description, and you can run the same check locally:

  ```sh
  node scripts/pull-requests/check-body.mjs .tmp/pr-body.md
  ```

- Keep each pull request to one change, so it can be reviewed and reverted on its own.

## License

By contributing, you agree to license your contributions to the [ski resort data](data/ski-resorts/LICENSE) and [mountain data](data/mountains/LICENSE) under CC BY 4.0. Cite your sources and describe any changes to third-party data. All other contributions, including the tools that process the data, follow section 5 of the [Apache License 2.0](LICENSE).
