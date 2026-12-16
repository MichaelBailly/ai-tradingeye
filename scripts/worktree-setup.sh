#!/usr/bin/env bash
set -euo pipefail

WORKTREE_ROOT="$(git rev-parse --show-toplevel)"

# Ensure the Node version pinned in .nvmrc is on PATH (handles shells with an unsupported default).
resolve_nvmrc_node() {
	local nvmrc_file="$WORKTREE_ROOT/.nvmrc"
	if [[ ! -f "$nvmrc_file" ]]; then
		return 0
	fi

	local requested
	requested="$(tr -d '[:space:]' < "$nvmrc_file")"
	requested="${requested#v}"
	if [[ -z "$requested" ]]; then
		return 0
	fi

	local current_version=""
	if command -v node >/dev/null 2>&1; then
		current_version="$(node -v 2>/dev/null || true)"
		current_version="${current_version#v}"
	fi

	if [[ "$current_version" == "$requested" || "$current_version" == "$requested."* ]]; then
		return 0
	fi

	local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
	local candidate=""
	if [[ -d "$nvm_dir/versions/node" ]]; then
		candidate="$(
			find "$nvm_dir/versions/node" -maxdepth 1 -mindepth 1 -type d \
				\( -name "v${requested}" -o -name "v${requested}.*" \) \
				| sort -V \
				| tail -n 1
		)"
	fi

	if [[ -n "$candidate" && -x "$candidate/bin/node" ]]; then
		export PATH="$candidate/bin:$PATH"
		echo "[worktree-setup] Using Node $(node -v) from $candidate"
		return 0
	fi

	if [[ -s "$nvm_dir/nvm.sh" ]]; then
		# shellcheck source=/dev/null
		. "$nvm_dir/nvm.sh" --no-use
		nvm use --silent "$requested" || true
		echo "[worktree-setup] Using Node $(node -v) via nvm"
	fi
}

resolve_nvmrc_node

exec node "$WORKTREE_ROOT/scripts/worktree-setup.mjs" "$@"
