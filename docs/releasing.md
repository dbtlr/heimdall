---
description: Prepare a coordinated Heimdall release, tag the merged change, and check the published binaries.
---

# Releasing

A [GitHub release](https://github.com/dbtlr/heimdall/releases) publishes the Hub, dashboard, and Collector together. Each release includes binaries for macOS on ARM64 and Linux on x64 and ARM64, plus `SHA256SUMS` and release notes.

To run Heimdall, [install the released binaries](getting-started/install.md).

## Changelog fragments

For a change that ships, add a [changelog fragment](../.changes/README.md) to the pull request. Use the `skip-changelog` label for a change that needs no entry, such as a documentation cleanup, test, or internal refactor. Release cuts have their own exemption. Dependabot applies the label for dependency updates.

From the repository root, check the pending fragments.

```sh
bun run --cwd packages/collector loom changelog check
```

The guard checks the number of fragments, configuration warnings, control characters, invisible marks, carriage returns, and invalid UTF-8. The [Loom configuration](../packages/collector/loom.config.json) points to the shared changelog and versioned packages.

## Cut a release

Use a current branch based on `main` with full Git history. Loom uses the commits that added the fragments to order the entries.

1. Preview the next version and release notes.

   ```sh
   bun run release:cut --dry-run
   ```

   Below 1.0, a feature or breaking change raises the minor version. Fixes alone raise the patch. To select a higher compatible version, pass `--target` with the version number. Use `--date YYYY-MM-DD` to override today’s UTC date.

2. Check the preview. If the release is correct, write the changes.

   ```sh
   bun run release:cut
   ```

3. Inspect [CHANGELOG.md](../CHANGELOG.md), the three package versions, and `bun.lock`. Check that the cut consumed the fragments. Invalid fragments, an empty set, or an existing version heading prevent a normal cut.
4. Read the whole new changelog section once. Correct any entry that a later change in the same release made untrue.
5. Open a pull request for the cut. Wait for CI to pass and merge the release change.

   If a `build darwin-arm64` job is cancelled after about 15 minutes and shows no steps, GitHub found no macOS runner for it. Once the run ends, queue the job again with `gh run rerun <run> --failed`.

6. **Pushing a version tag publishes a release.** Check that the tag matches the merged package version. Set `tag` to the release tag and `pr` to the merged cut’s PR number. The values below illustrate the format.

   ```sh
   tag=v0.11.0
   pr=123
   git fetch origin
   commit=$(gh pr view "$pr" --json mergeCommit --jq .mergeCommit.oid)
   git show --no-patch "$commit"
   ```

7. After confirming the merge commit, tag that exact commit.

   ```sh
   git tag "$tag" "$commit"
   git push origin "$tag"
   ```

### Check publication

The [release workflow](../.github/workflows/release.yml) compares the tag with the package version. It builds and tests all three binaries on each platform, then uploads and verifies the assets on a draft release. If publishing stops at the draft, rerun the workflow to resume it.

After publication, the workflow installs each binary on each platform. A failed install check means the release is already public. Check the workflow logs and the affected download before using it.

## Cut a prerelease

A tag such as `v0.11.0-rc.1` produces a prerelease. Fleet’s stable channel skips these tags.

1. Set a target above the current version, for example `bun run release:cut --target 0.11.0-rc.1`.
2. Check the version changes. The cut leaves fragments pending and adds no changelog section. The workflow uses `loom changelog notes` for the prerelease notes.
3. Follow the same PR and tagging procedure. Each subsequent prerelease must have a higher version.
4. To finalize the release, use the normal cut. It writes the stable version and consumes the pending fragments. If a new fragment requires a higher version, the command asks for a new target.

## Install a binary

See [Install the binaries](getting-started/install.md) for platform support, directories, release pins, and checksum verification.

## Fleet's declarations

[Running Heimdall with Fleet](fleet.md) covers Application declarations, configuration templates, and native Services.
