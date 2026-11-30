#!/usr/bin/env bash
# Only an unmoved release/X.Y.Z branch with an unused tag may publish. A release
# PR merged before its run publishes deletes the branch; the run may still
# publish when that merged PR's head was the run's revision.
set -euo pipefail
fail() { printf 'release-source: %s\n' "$1" >&2; exit 1; }
[ "${GITHUB_REF_TYPE:-}" = branch ] || fail "expected a release branch"
[ "$GITHUB_REF_NAME" = "release/$VERSION" ] || fail "expected release/$VERSION, got $GITHUB_REF_NAME"
git check-ref-format "refs/heads/$GITHUB_REF_NAME"
remote="$(git ls-remote origin "refs/heads/$GITHUB_REF_NAME")" || fail "cannot query remote branches"
if [ -z "$remote" ]; then
  # Listing must succeed; a network or authentication failure never means merged.
  heads="$(gh pr list --repo "$GITHUB_REPOSITORY" --head "$GITHUB_REF_NAME" --base main --state merged \
    --json headRefOid --jq '.[].headRefOid')" || fail "cannot query merged pull requests"
  grep -Fxq "$GITHUB_SHA" <<<"$heads" \
    || fail "$GITHUB_REF_NAME was deleted without a merged PR at the run's revision; push it back at $GITHUB_SHA and re-run the failed jobs"
  printf 'release-source: %s was merged at the run'"'"'s revision\n' "$GITHUB_REF_NAME" >&2
else
  [ "$remote" = "$(printf '%s\trefs/heads/%s' "$GITHUB_SHA" "$GITHUB_REF_NAME")" ] \
    || fail "$GITHUB_REF_NAME is not at the run's revision"
fi
remote_tag="$(git ls-remote origin "refs/tags/v$VERSION")" || fail "cannot query remote tags"
[ -z "$remote_tag" ] \
  || fail "tag v$VERSION already exists; never overwrite a published version"
printf '%s\n' "$GITHUB_REF_NAME"
