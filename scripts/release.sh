#!/usr/bin/env bash
#
# Cuts a release of RadioCrate: a git tag and a GitHub release that carries the release binary.
# RELEASING.md describes the whole process, of which this script is the mechanical part.
#
#   scripts/release.sh bump <version>     Set radiocrate's version, and commit it
#   scripts/release.sh build              Build dist/radiocrate from HEAD, which must be clean
#   scripts/release.sh tag [<commit>]     Tag the commit dist/radiocrate was built from as
#                                         v<version>, and stage the release in dist/release/<version>/
#   scripts/release.sh publish <version>  Push the tag, and create the GitHub release from what
#                                         `tag` staged
#
# Run `bump`, `build` and `tag` in the dev container (`./dc scripts/release.sh …`). Run `publish`
# wherever you can push to GitHub, which is usually the host: it needs git and, ideally, the GitHub
# CLI (`gh`), and nothing from the container.

set -euo pipefail

cd "$(dirname "$0")/.."

REPO=seancolsen/radiocrate
BINARY=dist/radiocrate
# The name the binary has on GitHub. The README's install command downloads it by this name from
# the latest release, so don't change it without changing the README.
ASSET=radiocrate-x86_64-linux
STAGE_ROOT=dist/release

# Output
# ------------------------------------------------------------------------------------------------

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok() { printf '\033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
fail() {
  printf '\033[31merror:\033[0m %s\n' "$*" >&2
  exit 1
}

# Helpers
# ------------------------------------------------------------------------------------------------

require_tools() {
  local tool
  for tool in "$@"; do
    command -v "$tool" >/dev/null || fail "\`$tool\` isn't installed."
  done
}

valid_version() { [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; }

is_prerelease() { [[ $1 == *-* ]]; }

# The version of the radiocrate crate at a commit (the working tree's, with no commit).
crate_version() {
  local manifest
  if [[ -n ${1:-} ]]; then
    manifest=$(git show "$1:radiocrate/Cargo.toml")
  else
    manifest=$(cat radiocrate/Cargo.toml)
  fi
  sed -n 's/^version = "\(.*\)"$/\1/p' <<<"$manifest" | head -n 1
}

# A version's tag: `v0.1.1` for 0.1.1.
tag_name() { echo "v$1"; }

# The commit a tag points at, or nothing if there's no such tag here.
tagged_commit() { git rev-parse -q --verify "refs/tags/$1^{commit}" 2>/dev/null || true; }

require_clean_tree() {
  [[ -z $(git status --porcelain) ]] ||
    fail "The working tree has changes. Commit or stash them first: $1"
}

sha256() {
  if command -v sha256sum >/dev/null; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}

# Whether a file is an x86-64 ELF executable: the ELF magic, then e_machine (bytes 18–19) is 0x3e.
is_x86_64_elf() {
  [[ $(head -c 4 "$1" | od -An -tx1 | tr -d ' \n') == 7f454c46 ]] &&
    [[ $(od -An -tx1 -j 18 -N 2 "$1" | tr -d ' \n') == 3e00 ]]
}

# Commands
# ------------------------------------------------------------------------------------------------

cmd_bump() {
  local v=${1:-}
  [[ -n $v ]] || fail "Usage: scripts/release.sh bump <version>"
  valid_version "$v" || fail "\"$v\" isn't a version like 1.2.3 or 1.2.3-beta.1."
  require_tools cargo
  require_clean_tree "the version bump is committed on its own."
  [[ -z $(tagged_commit "$(tag_name "$v")") ]] || fail "The tag $(tag_name "$v") already exists."
  local current
  current=$(crate_version)
  [[ $current != "$v" ]] || fail "radiocrate is already at version $v."

  step "Setting radiocrate's version from $current to $v"
  # Only the first `version =` line, the [package] one.
  sed -i.bak "0,/^version = \".*\"$/s//version = \"$v\"/" radiocrate/Cargo.toml
  rm radiocrate/Cargo.toml.bak
  [[ $(crate_version) == "$v" ]] || fail "Couldn't set the version in radiocrate/Cargo.toml."
  cargo update --workspace --offline --quiet
  git commit --quiet -m "Bump radiocrate version to $v" -- radiocrate/Cargo.toml Cargo.lock
  ok "Committed $(git rev-parse --short HEAD), \"Bump radiocrate version to $v\""
  echo "Next: scripts/release.sh build"
}

cmd_build() {
  require_tools cargo git
  require_clean_tree "the binary's version string names HEAD, so it has to be what's built."
  local v
  v=$(crate_version)
  [[ -z $(tagged_commit "$(tag_name "$v")") ]] ||
    fail "$v is already tagged. Run \`scripts/release.sh bump <version>\` first."

  step "Building $BINARY ($v) from $(git rev-parse --short HEAD)"
  cargo xtask build-release
  require_clean_tree "the build changed tracked files, so the binary may not match HEAD."
  ok "Built $("$BINARY" --version)"
  echo "Next: scripts/release.sh tag"
}

cmd_tag() {
  local requested=${1:-}
  require_tools git od
  [[ -x $BINARY ]] || fail "There's no $BINARY. Run \`scripts/release.sh build\`."
  is_x86_64_elf "$BINARY" || fail "$BINARY isn't an x86-64 Linux binary, so it can't be $ASSET."

  step "Checking $BINARY"
  # `radiocrate 0.1.1 (51b4116 2026-12-03)`, from radiocrate/build.rs.
  local version_line v short commit
  version_line=$("$BINARY" --version) || fail "\`$BINARY --version\` failed."
  [[ $version_line =~ ^radiocrate\ ([^ ]+)\ \(([0-9a-f]+)\  ]] ||
    fail "Can't tell which commit $BINARY was built from: \"$version_line\"."
  v=${BASH_REMATCH[1]}
  short=${BASH_REMATCH[2]}
  commit=$(git rev-parse -q --verify "$short^{commit}") ||
    fail "$BINARY was built from $short, which isn't a commit here."
  if [[ -n $requested ]]; then
    local wanted
    wanted=$(git rev-parse -q --verify "$requested^{commit}") ||
      fail "\"$requested\" isn't a commit."
    [[ $wanted == "$commit" ]] ||
      fail "$BINARY was built from $short, not $(git rev-parse --short "$wanted"). Build that commit first."
  fi
  [[ $(crate_version "$commit") == "$v" ]] ||
    fail "$BINARY says it's $v, but radiocrate/Cargo.toml at $short says $(crate_version "$commit")."
  ok "$version_line"

  local t
  t=$(tag_name "$v")
  step "Tagging $short as $t"
  local existing
  existing=$(tagged_commit "$t")
  if [[ -z $existing ]]; then
    git tag -a "$t" "$commit" -m "RadioCrate $v"
    ok "Tagged $short as $t"
  elif [[ $existing == "$commit" ]]; then
    ok "$t already tags $short"
  else
    fail "The tag $t already exists, on $(git rev-parse --short "$existing")."
  fi

  step "Staging the release in $STAGE_ROOT/$v/"
  local dir=$STAGE_ROOT/$v
  mkdir -p "$dir"
  # Unlink rather than overwrite, in case the old copy is running.
  rm -f "$dir/$ASSET" "$dir/$ASSET.sha256"
  cp "$BINARY" "$dir/$ASSET"
  (cd "$dir" && sha256 "$ASSET" >"$ASSET.sha256")
  if [[ -f $dir/notes.md ]]; then
    ok "Kept the release notes already in $dir/notes.md"
  else
    write_notes "$v" "$commit" >"$dir/notes.md"
    ok "Wrote release notes to $dir/notes.md"
  fi
  ok "Staged $dir/$ASSET and its checksum"
  cat <<EOF

Next:
  1. Write what changed at the top of $dir/notes.md, if you like.
  2. Where you can push to GitHub (the host): scripts/release.sh publish $v
EOF
}

write_notes() {
  local v=$1 commit=$2
  cat <<EOF
## Install

RadioCrate is one binary, for Linux on x86-64:

\`\`\`
curl -fLo radiocrate https://github.com/$REPO/releases/download/$(tag_name "$v")/$ASSET
chmod +x radiocrate
\`\`\`

The [README](https://github.com/$REPO#installation) has the rest.

Built from $(git rev-parse --short "$commit"), committed $(git log -1 --format=%cs "$commit").
EOF
}

cmd_publish() {
  local v=${1:-}
  [[ -n $v ]] || fail "Usage: scripts/release.sh publish <version>"
  require_tools git
  local dir=$STAGE_ROOT/$v
  [[ -f $dir/$ASSET && -f $dir/notes.md ]] ||
    fail "Nothing is staged in $dir/. Run \`scripts/release.sh tag\` in the dev container."

  step "Checking what's staged"
  local t commit
  t=$(tag_name "$v")
  commit=$(tagged_commit "$t")
  [[ -n $commit ]] || fail "There's no tag $t here. Run \`scripts/release.sh tag\` in the dev container."
  (cd "$dir" && sha256 -c --quiet "$ASSET.sha256") ||
    fail "$dir/$ASSET doesn't match its checksum. Run \`scripts/release.sh tag\` again."
  ok "$dir/$ASSET is intact, for $t on $(git rev-parse --short "$commit")"

  step "Pushing the tag $t"
  local remote_tag
  remote_tag=$(git ls-remote --tags origin "refs/tags/$t") ||
    fail "Can't reach origin. Run this where you can push to GitHub."
  if [[ -z $remote_tag ]]; then
    git push origin "refs/tags/$t"
    ok "Pushed $t"
  elif [[ ${remote_tag%%[[:space:]]*} == "$(git rev-parse "refs/tags/$t")" ]]; then
    ok "origin already has $t"
  else
    fail "origin has a different tag $t. Sort that out by hand."
  fi

  local title="RadioCrate $v"
  local prerelease=()
  is_prerelease "$v" && prerelease=(--prerelease)

  if ! command -v gh >/dev/null; then
    cat <<EOF

The GitHub CLI (\`gh\`) isn't installed, so create the release in your browser:

  1. Open https://github.com/$REPO/releases/new?tag=$t
  2. Set the title to "$title".
  3. Paste the notes from $dir/notes.md.
  4. Attach $dir/$ASSET and $dir/$ASSET.sha256.
EOF
    is_prerelease "$v" && echo "  5. Tick \"Set as a pre-release\"."
    echo "  Then publish the release."
    return
  fi

  if gh release view "$t" --repo "$REPO" >/dev/null 2>&1; then
    fail "GitHub already has a release $t: https://github.com/$REPO/releases/tag/$t"
  fi

  step "Creating the GitHub release"
  printf '%s, with these notes:\n\n' "$title"
  sed 's/^/    /' "$dir/notes.md"
  printf '\nand %s (%s bytes) and its checksum.\n' "$ASSET" "$(wc -c <"$dir/$ASSET" | tr -d ' ')"
  if [[ -t 0 ]]; then
    local answer
    read -r -p "Publish it? [y/N] " answer
    [[ $answer == y || $answer == Y ]] || fail "Not published. The tag is pushed; run this again to publish."
  fi
  gh release create "$t" --repo "$REPO" --verify-tag --title "$title" \
    --notes-file "$dir/notes.md" ${prerelease[@]+"${prerelease[@]}"} \
    "$dir/$ASSET" "$dir/$ASSET.sha256"
  ok "Published https://github.com/$REPO/releases/tag/$t"
}

case ${1:-} in
bump) cmd_bump "${2:-}" ;;
build) cmd_build ;;
tag) cmd_tag "${2:-}" ;;
publish) cmd_publish "${2:-}" ;;
*)
  sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
  ;;
esac
