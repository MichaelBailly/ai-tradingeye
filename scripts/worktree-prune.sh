#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=false
FORCE=false
NO_FETCH=false

usage() {
	cat <<'EOF'
Usage: worktree-prune.sh [--dry-run|-n] [--force|-f] [--no-fetch]

Removes stale linked git worktrees whose HEAD is already merged into origin/main
(or main) and deletes local branches already merged into that base ref.

Options:
  -n, --dry-run   Preview removals without modifying worktrees or branches.
  -f, --force     Also remove merged worktrees with uncommitted changes.
  --no-fetch      Skip `git fetch --prune` (useful offline or in tests).
  -h, --help      Show this help message.
EOF
}

while [[ $# -gt 0 ]]; do
	case "$1" in
		-n|--dry-run)
			DRY_RUN=true
			;;
		-f|--force)
			FORCE=true
			;;
		--no-fetch)
			NO_FETCH=true
			;;
		-h|--help)
			usage
			exit 0
			;;
		*)
			echo "[worktree-prune] Unknown option: $1" >&2
			usage >&2
			exit 1
			;;
	esac
	shift
done

WORKTREE_ROOT="$(git rev-parse --show-toplevel)"
MAIN_ROOT="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"

if [[ "$NO_FETCH" == false ]]; then
	if ! git fetch --prune --quiet; then
		echo "[worktree-prune] Warning: git fetch --prune failed; continuing with local refs" >&2
	fi
fi

if git rev-parse --verify --quiet refs/remotes/origin/main >/dev/null; then
	BASE_REF="origin/main"
elif git rev-parse --verify --quiet refs/heads/main >/dev/null; then
	BASE_REF="main"
else
	echo "[worktree-prune] Error: neither origin/main nor main exists" >&2
	exit 1
fi

if [[ "$DRY_RUN" == true ]]; then
	echo "[worktree-prune] Dry run against $BASE_REF"
	git worktree prune --dry-run --verbose
else
	git worktree prune
fi

# 1. Remove stale linked worktrees already merged into BASE_REF.
removed_worktrees=0
skipped_worktrees=0
declare -A dry_run_freed_branches=()

process_worktree() {
	local wt_path="$1"
	local wt_head="$2"
	local wt_branch="$3"
	local wt_label="$wt_path (${wt_branch:-detached})"

	if [[ -z "$wt_path" ]]; then
		return 0
	fi

	# Never remove the main checkout or the worktree we are running from.
	if [[ "$wt_path" == "$MAIN_ROOT" || "$wt_path" == "$WORKTREE_ROOT" ]]; then
		return 0
	fi

	if [[ ! -d "$wt_path" ]]; then
		return 0
	fi

	if [[ -z "$wt_head" ]] || ! git merge-base --is-ancestor "$wt_head" "$BASE_REF"; then
		echo "[worktree-prune] Skip unmerged worktree: $wt_label"
		skipped_worktrees=$((skipped_worktrees + 1))
		return 0
	fi

	local dirty
	dirty="$(git -C "$wt_path" status --porcelain)"
	if [[ -n "$dirty" && "$FORCE" == false ]]; then
		echo "[worktree-prune] Skip dirty merged worktree (re-run with --force): $wt_label"
		skipped_worktrees=$((skipped_worktrees + 1))
		return 0
	fi

	if [[ "$DRY_RUN" == true ]]; then
		echo "[worktree-prune] Would remove worktree: $wt_label"
		if [[ -n "$wt_branch" ]]; then
			dry_run_freed_branches["$wt_branch"]=1
		fi
	else
		if [[ "$FORCE" == true ]]; then
			git worktree remove --force "$wt_path"
		else
			git worktree remove "$wt_path"
		fi
		echo "[worktree-prune] Removed worktree: $wt_label"
	fi
	removed_worktrees=$((removed_worktrees + 1))
}

wt_path=""
wt_head=""
wt_branch=""
while IFS= read -r line || [[ -n "$line" ]]; do
	if [[ -z "$line" ]]; then
		process_worktree "$wt_path" "$wt_head" "$wt_branch"
		wt_path=""
		wt_head=""
		wt_branch=""
		continue
	fi
	case "$line" in
		"worktree "*)
			wt_path="${line#worktree }"
			;;
		"HEAD "*)
			wt_head="${line#HEAD }"
			;;
		"branch "*)
			wt_branch="${line#branch refs/heads/}"
			;;
	esac
done < <(git worktree list --porcelain)
process_worktree "$wt_path" "$wt_head" "$wt_branch"

# 2. Delete local branches already merged into BASE_REF (excluding main/master and checked-out branches).
deleted_branches=0
while IFS= read -r raw_line; do
	# Skip currently checked-out branch (*).
	if [[ "$raw_line" == "* "* ]]; then
		continue
	fi
	if [[ "$raw_line" == "+ "* ]]; then
		branch="${raw_line#+ }"
		# In dry-run mode, include branches whose worktrees would have been removed in step 1.
		if [[ "$DRY_RUN" != true || -z "${dry_run_freed_branches[$branch]+x}" ]]; then
			continue
		fi
	else
		branch="${raw_line#  }"
	fi
	if [[ -z "$branch" || "$branch" == "main" || "$branch" == "master" ]]; then
		continue
	fi

	if ! git merge-base --is-ancestor "refs/heads/$branch" "$BASE_REF"; then
		continue
	fi

	if [[ "$DRY_RUN" == true ]]; then
		echo "[worktree-prune] Would delete merged branch: $branch"
	else
		# Safe to use -D: we verified the branch tip is already an ancestor of BASE_REF,
		# whereas `git branch -d` fails if an old upstream tracking branch lags behind.
		git branch -D "$branch" >/dev/null
		echo "[worktree-prune] Deleted merged branch: $branch"
	fi
	deleted_branches=$((deleted_branches + 1))
done < <(git branch --merged "$BASE_REF")

if [[ "$DRY_RUN" == true ]]; then
	echo "[worktree-prune] Dry run complete: $removed_worktrees worktree(s) would be removed, $skipped_worktrees skipped, $deleted_branches branch(es) would be deleted."
else
	echo "[worktree-prune] Done: $removed_worktrees worktree(s) removed, $skipped_worktrees skipped, $deleted_branches branch(es) deleted."
fi
