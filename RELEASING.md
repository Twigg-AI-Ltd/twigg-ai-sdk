# Releasing

`.github/workflows/release.yml` publishes `@twigg/ai-sdk` when a `v<version>` tag is pushed. No
token is stored: npm trusts this repository's workflow directly (trusted publishing), and each
release carries provenance.

## Every release

1. Bump `version` in `packages/ai-sdk/package.json`, and the `@twigg/sdk` peer range if the
   release needs a newer SDK.
2. Commit, then tag and push:

   ```bash
   git tag v0.1.1 && git push origin v0.1.1
   ```

The workflow builds, runs every check, refuses a tag that does not match the version, and skips a
version already on npm, so re-running a failed release is safe.

## Once, before the first release

- **The repository must be public.** npm only records provenance for public repositories.
- **The first version is published by hand**, because npm offers a trusted publisher only for a
  package that exists:

  ```bash
  pnpm install && pnpm build && pnpm -r check
  cd packages/ai-sdk && pnpm pack          # check the tarball: dist, README, LICENSE, llms.txt
  npm publish twigg-ai-sdk-0.1.0.tgz --access public
  ```

- Then, on npmjs.com, add a trusted publisher to `@twigg/ai-sdk` (package settings, "Trusted
  publisher"): GitHub Actions, organisation `Twigg-AI-Ltd`, repository `twigg-ai-sdk`, workflow
  `release.yml`. Every later version goes out through a tag.
