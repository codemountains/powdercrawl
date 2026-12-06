# AGENTS.md

## Working style

- Think, answer, and write plans in Japanese. Technical terms, identifiers, and commands may be in English.
- Read [Product](docs/product.md) for goals and non-goals, and [Architecture](docs/architecture.md#where-things-are-defined) for where each behavior is defined in code.
- Save working files for skills and measurements in `.tmp/` at the repository root. It is not committed.
- Verify changes in proportion to their scope and report the results briefly. If you skip a check, say why.

## Finishing a change

Use the [github-pr-description skill](.agents/skills/github-pr-description/SKILL.md) when preparing a pull request for this repository.

1. Open a pull request from a working branch to `main`.
2. Wait for CI and check the result. If it fails, fix the cause and confirm the re-run. If no CI is configured, say so and report local results.
3. Report the results to the user and get approval before merging into `main`.
4. After merging, switch to `main` locally and run `git pull --ff-only origin main`.
5. Deploy only when the user asks, from `main` after merging.

## Documentation

The code is the source of truth. Documentation holds only what the code cannot express:

- **Why**: product goals, principles, non-goals, and the reasons behind decisions → [docs/product.md](docs/product.md), [docs/architecture.md](docs/architecture.md)
- **External facts**: JMA specifications, upstream behavior, and terms of use → [docs/data-sources.md](docs/data-sources.md)
- **Human procedures**: setup, deployment, recovery, publishing, and measurements → [docs/operations.md](docs/operations.md)

Rules:

- Write documentation in English.
- Do not restate what the code defines: tool parameters, URLs, constants, schedules, retention periods, or UI behavior. Link to the defining file instead. Put intent that applies to one piece of code in a comment next to it.
- Keep user-facing explanations of metrics, quality, and observation times on the public Metrics and quality page (`apps/worker/src/web/guide.ts`).
- Track planned features in GitHub Issues, not in documentation. Put measurement results and one-off verification records in the pull request or issue. Keep temporary results in `.tmp/`.
- [README](README.md) introduces the project and links to the documentation. When you add, move, or remove a document, update the README and any relative links.
