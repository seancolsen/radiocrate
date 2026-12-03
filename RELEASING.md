# Releasing RadioCrate

A release is a git tag named for the version with a `v` (`v0.1.1`) and a GitHub
release on that tag that carries the binary as `radiocrate-x86_64-linux`. The
README's install command downloads that file from the latest release, so the
name has to stay the same.

[`scripts/release.sh`](scripts/release.sh) does the mechanical steps. Its
commands take the bare version (`0.1.2`) and add the `v` themselves. Run it
with no arguments to see them.

## Steps

1. **Bump the version** (dev container), unless `radiocrate/Cargo.toml`
   already has the new one:

   ```sh
   ./dc scripts/release.sh bump 0.1.2
   ```

   This sets `version` in `radiocrate/Cargo.toml`, updates `Cargo.lock`, and
   commits both. `radiocrate`'s version is the release's version. The other
   crates aren't published and keep their own.

2. **Build the binary** (dev container):

   ```sh
   ./dc scripts/release.sh build
   ```

   This runs `cargo xtask build-release` and leaves the binary at
   `dist/radiocrate`. It refuses to build from a working tree with changes. The
   binary records the commit it was built from (`radiocrate --version` shows
   `radiocrate 0.1.2 (abc1234 2026-12-03)`), but not whether the tree was dirty,
   so a clean tree is what makes that commit true.

   If `dist/radiocrate` is already a build of the commit you want to release,
   skip this step.

3. **Tag and stage the release** (dev container):

   ```sh
   ./dc scripts/release.sh tag
   ```

   This reads the version and commit from `dist/radiocrate --version`, checks
   them against `radiocrate/Cargo.toml` at that commit, and makes an annotated
   tag, `v<version>`, for that commit. You can name a commit (`tag 51b4116`)
   to have it check that the binary was built from that one. It then copies the
   binary into
   `dist/release/<version>/` with a SHA-256 checksum and a starter
   `notes.md`.

   The staged copy is what gets published, so a later `build-release`
   (which overwrites `dist/radiocrate`) doesn't matter. You can run `tag` again:
   it keeps an existing tag on the same commit and keeps your `notes.md`.

4. **Write the release notes**, if you like, at the top of
   `dist/release/<version>/notes.md`. The starter has install instructions
   and the commit it was built from.

5. **Publish** (on the host, or anywhere you can push to GitHub):

   ```sh
   scripts/release.sh publish 0.1.2
   ```

   This checks the staged binary against its checksum, pushes the tag, shows
   the notes and asks before it creates the GitHub release with the binary and
   its checksum attached. It needs only git and the
   [GitHub CLI](https://cli.github.com/) (`gh auth login` once). Without `gh`
   it still pushes the tag, then tells you how to finish the release in the
   browser. A version with a hyphen (`0.2.0-beta.1`) is marked a pre-release,
   which `releases/latest` skips.

The dev container can't push (it has no SSH keys), which is why `publish`
runs on the host.

## If something goes wrong

- **The wrong commit is tagged, and it isn't pushed:** `git tag -d v<version>`
  and run `tag` again.
- **The tag is pushed, but the release isn't created:** run `publish` again.
  It sees that GitHub already has the tag.
- **The release is published with a mistake:** edit its notes or replace its
  files on GitHub. To withdraw it, delete the release there and then the tag
  (`git push origin :refs/tags/v<version>`). People may already have
  downloaded it, so prefer a new release.
