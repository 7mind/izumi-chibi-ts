# Contributing to izumi-chibi-ts

## Development Setup

Node 22 or later is all that is needed; `nix develop` provides it.

```bash
npm ci
npm run check          # type check, tests, build: what CI runs
npm test               # the tests alone
npm run test:watch
npm run test:coverage
npm run mutants        # the tests must notice a fixed list of deliberate defects
npm run check:package  # the packed package, compiled by a user's project with TypeScript 5.4
```

## What a change needs

- A test that fails without the change. For a defect, write the test first and see it fail for the
  expected reason.
- A behaviour that the documents promise has a mutant in `tools/mutants.ts`: a single change of
  the sources that breaks it, which the tests must notice.
- The rule that selects a binding lives in `src/distage/solver` and nowhere else. A change to it
  must keep both replays of the recorded answers of Scala distage passing
  (`tests/conformance/corpus/README.md` says how they were recorded).
- The programs under `examples/` are compiled, run and compared with their recorded output, and the
  documents show them character for character: after changing one, record its output and run
  `npm run docs:embed`.
- No `any`, no `@ts-ignore`, no module-level mutable state, no Node API outside `src/roles`.
- The test runner transforms decorators the legacy way, because `tsconfig.json` has
  `experimentalDecorators` for the tests of `@Id`; without that option it does not transform
  decorators at all, and a test file with one fails to load with `SyntaxError: Invalid or
  unexpected token`. Standard decorators are therefore tested through a program that `tsc`
  compiles (`tests/fixtures/standard-decorators`).
- The test runner keeps transformed files under `node_modules/.vitest-cache` and does not notice a
  change of that option: delete the directory and `node_modules/.vite` after changing a compiler
  option that affects how the tests are transformed.

[docs/architecture.md](docs/architecture.md) describes the layout of the sources and of the tests;
[docs/design-decisions.md](docs/design-decisions.md) gives the reasons behind the design.

## Submitting Changes

1. Fork the repository
2. Create a feature branch: `git checkout -b my-feature`
3. Make your changes and add tests
4. Ensure everything passes: `npm run check`
5. Commit your changes with descriptive messages
6. Push to your fork: `git push origin my-feature`
7. Open a Pull Request

## Release Process

Releases are automated through GitHub Actions. To create a new release:

1. **Update version** in `package.json`:
   ```bash
   npm version patch  # for bug fixes (0.1.0 -> 0.1.1)
   npm version minor  # for new features (0.1.0 -> 0.2.0)
   npm version major  # for breaking changes (0.1.0 -> 1.0.0)
   ```

2. **Push the tag**:
   ```bash
   git push origin main --tags
   ```

3. **Automated workflow**:
   - GitHub Actions will automatically:
     - Run all tests
     - Build the package
     - Publish to npm
     - Create a GitHub release

### Prerequisites for Releases

To publish releases, repository maintainers need to set up:

1. **NPM_TOKEN**: npm authentication token
   - Create at https://www.npmjs.com/settings/YOUR_USERNAME/tokens
   - Add as repository secret at: Settings → Secrets → Actions → New repository secret
   - Name: `NPM_TOKEN`

2. **CODECOV_TOKEN** (optional for coverage reports):
   - Create at https://codecov.io
   - Add as repository secret
   - Name: `CODECOV_TOKEN`

## CI/CD

The project uses GitHub Actions for continuous integration:

- **CI Workflow** (`.github/workflows/ci.yml`):
  - Runs on every push and pull request
  - Type check, tests and build in the Nix environment, with a coverage report
  - The same on Node 22, 24 and 26
  - The packed package compiled by a user's project with TypeScript 5.4

- **Release Workflow** (`.github/workflows/release.yml`):
  - Triggered on version tags (v*.*.*)
  - Publishes to npm
  - Creates GitHub releases
