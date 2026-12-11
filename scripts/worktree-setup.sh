#!/usr/bin/env bash
set -euo pipefail

WORKTREE_ROOT="$(git rev-parse --show-toplevel)"
MAIN_ROOT="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"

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

# 1. Bootstrap .env from .env.example (or main repo .env) if missing.
if [[ ! -f "$WORKTREE_ROOT/.env" ]]; then
	if [[ -f "$WORKTREE_ROOT/.env.example" ]]; then
		cp "$WORKTREE_ROOT/.env.example" "$WORKTREE_ROOT/.env"
		echo "[worktree-setup] Created .env from .env.example"
	elif [[ -f "$MAIN_ROOT/.env" ]]; then
		cp "$MAIN_ROOT/.env" "$WORKTREE_ROOT/.env"
		echo "[worktree-setup] Created .env from main repo"
	fi
fi

# 2. Bootstrap node_modules (symlink from main repo when lockfiles match, else npm ci).
if [[ -L "$WORKTREE_ROOT/node_modules" && ! -e "$WORKTREE_ROOT/node_modules" ]]; then
	rm -f "$WORKTREE_ROOT/node_modules"
fi

if [[ ! -e "$WORKTREE_ROOT/node_modules" ]]; then
	if [[ "$WORKTREE_ROOT" != "$MAIN_ROOT" ]] \
		&& [[ -d "$MAIN_ROOT/node_modules" ]] \
		&& [[ -f "$WORKTREE_ROOT/package-lock.json" ]] \
		&& [[ -f "$MAIN_ROOT/package-lock.json" ]] \
		&& cmp -s "$WORKTREE_ROOT/package-lock.json" "$MAIN_ROOT/package-lock.json"; then
		ln -s "$MAIN_ROOT/node_modules" "$WORKTREE_ROOT/node_modules"
		echo "[worktree-setup] Symlinked node_modules from $MAIN_ROOT/node_modules"
	else
		echo "[worktree-setup] Installing dependencies with npm ci --prefer-offline (Node $(node -v))..."
		(cd "$WORKTREE_ROOT" && npm ci --prefer-offline)
	fi
fi

# 3. Sync SvelteKit generated files so TypeScript, Vite, and Vitest work immediately.
# Run sync directly: prepare also installs Husky, which may be absent from shared dependencies.
if [[ -x "$WORKTREE_ROOT/node_modules/.bin/svelte-kit" ]]; then
	(cd "$WORKTREE_ROOT" && ./node_modules/.bin/svelte-kit sync)
	echo "[worktree-setup] Synced .svelte-kit"
fi
