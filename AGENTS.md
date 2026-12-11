# Platform Monorepo

`pnpm` workspace (`packages/*`, `images/*`) for `@sprqvntrs/*` packages and container images consumed by external repos.

## Architecture & Registry Quirks

- **Raw TypeScript packages**: `main`/`types` point to `./index.ts` (no build step); Vite/bundler consumers must transpile `@sprqvntrs/*` (e.g. `ssr.noExternal`).
- **Dual-registry publishing**: `npmjs.com` is primary; GitHub Packages (`npm.pkg.github.com`) is mirrored. Root `.npmrc` scopes `@sprqvntrs` to GitHub Packages (`${NODE_AUTH_TOKEN}`).
- Root `version:bump` scripts in `package.json` target non-existent `./apps/*` (unused legacy).

## Versioning & Releases

- **Packages (`packages/*`)**: **Never manually bump `version` in `package.json`.** Write `.changeset/<name>.md` directly (avoid interactive `pnpm changeset`).
- Push to `main` triggers `.github/workflows/release.yml`: versions pending changesets (`chore: version packages [skip ci]`), publishes to GitHub Packages (`pnpm release`), then publishes to `npmjs.com` via OIDC (`--provenance --access public`) over a **hardcoded** package list (`llm`, `workflows`, `helpers`, `logger`, `bot-verify`).
- **New packages**: Copy root `LICENSE`, set `"publishConfig": { "access": "public" }`, add the directory to `.github/workflows/release.yml`'s npmjs loop, and configure OIDC Trusted Publishing on npmjs.com (see `README.md`).
- **Docker (`images/postgres`)**: Not changeset-managed. `release.yml` builds/pushes `ghcr.io/sprqvntrs/postgres:<version>` and `:latest` only when `HEAD~1..HEAD` touches `images/postgres/` — bump `images/postgres/package.json` `version` and `images/postgres/CHANGELOG.md` in that same commit.
- Re-trigger CI: `gh workflow run release.yml`. Verify public installs: `bash scripts/verify-public-install.sh`.

## Commands & Testing

```sh
pnpm -r test                               # Vitest unit tests (all packages)
pnpm -r typecheck                          # tsc --noEmit (bot-verify, helpers, logger, workflows)
pnpm --filter @sprqvntrs/llm exec tsc --noEmit
pnpm format                                # Prettier write
pnpm --filter @sprqvntrs/llm test:live     # Paid live API scripts (needs packages/llm/.env)
pnpm --filter @sprqvntrs/llm sync-pricing  # Regenerates packages/llm/src/pricing-data.json
```

- **`@sprqvntrs/llm` Vitest allowlist**: `packages/llm/vitest.config.ts` uses an explicit `include` list because `tests/` mixes Vitest specs with `tsx` `test:live` scripts that call `process.exit`. **Never widen `include` to `tests/**/*.test.ts`**; add new Vitest unit tests to `include`.
- **LLM pricing**: `sync-pricing` fetches OpenRouter `/api/v1/models`; manual overrides live in `packages/llm/scripts/sync-pricing.ts`.

## Guardrails

- Never commit access tokens, `.env` files, or `.npmrc` with hardcoded credentials.
- Tracking lives in the workspace **darius** store (`darius root`); do **not** create a `.tracker/` directory.
