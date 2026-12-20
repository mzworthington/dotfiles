#!/usr/bin/env bash
# Clone missing companion repositories and fast-forward existing checkouts.
# Local work is stashed first and restored after the pull.
# After the fleet is current, compose kit default MCP and write quality-loop packs.
set -euo pipefail

DOTFILES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEV_DIRECTORY="${DEV_DIRECTORY:-$HOME/Documents/dev}"
# shellcheck source=/dev/null
source "${DOTFILES_DIR}/install/repos.conf"

resolve_repo_path() {
  local name="$1"
  local path="$2"

  path="${path/#\~/$HOME}"

  if [[ "${name}" == "waykit" && ! -d "${path}/.git" && -d "${DEV_DIRECTORY}/agent-lifecycle-kit/.git" ]]; then
    path="${DEV_DIRECTORY}/agent-lifecycle-kit"
  fi

  printf '%s\n' "${path}"
}

clone_repo() {
  local name="$1"
  local url="$2"
  local path="$3"
  local install_script="${4:-}"
  local optional="${5:-0}"
  local stashed=0

  path="$(resolve_repo_path "${name}" "${path}")"

  if [[ -d "${path}/.git" ]]; then
    echo "==> Updating ${name}…"
    if [[ -n "$(git -C "${path}" status --porcelain)" ]]; then
      git -C "${path}" stash push --include-untracked -m "repos.sh: ${name}"
      stashed=1
    fi
    if ! git -C "${path}" pull --ff-only; then
      if [[ "${stashed}" == "1" ]]; then
        git -C "${path}" stash pop
      fi
      if [[ "${optional}" == "1" ]]; then
        echo "WARN: optional repo ${name} failed to update"
        return 0
      fi
      return 1
    fi
    if [[ "${stashed}" == "1" ]] && ! git -C "${path}" stash pop; then
      return 1
    fi
  else
    mkdir -p "$(dirname "${path}")"
    echo "==> Cloning ${name}…"
    if ! git clone "${url}" "${path}"; then
      if [[ "${optional}" == "1" ]]; then
        echo "WARN: optional repo ${name} failed to clone"
        return 0
      fi
      return 1
    fi
  fi

  if [[ -n "${install_script}" && -x "${path}/${install_script}" ]]; then
    echo "==> Running ${name} install script…"
    local install_failed=0
    if command -v mise >/dev/null 2>&1; then
      (cd "${path}" && mise exec -- "./${install_script}") || install_failed=1
    else
      (cd "${path}" && "./${install_script}") || install_failed=1
    fi
    if [[ "${install_failed}" == "1" ]]; then
      if ! PATH="${HOME}/.local/bin:${PATH}" command -v wk >/dev/null 2>&1; then
        echo "WARN: ${name} install failed and wk is not installed; continuing"
        return 0
      fi
      return 1
    fi
  fi
}

setup_repo_waykit() {
  local name="$1"
  local path="$2"

  if [[ ! -d "${path}/.git" ]]; then
    echo "WARN: skip MCP and loops for ${name}; checkout missing"
    return 0
  fi

  echo "==> Composing kit default MCP for ${name}…"
  (cd "${path}" && wk mcp default --project)
  echo "==> Writing quality-loop pack for ${name}…"
  (cd "${path}" && wk loops setup --write)
  echo "==> Quality-loop status for ${name}…"
  (cd "${path}" && wk loops status .)
}

setup_waykit_hosts() {
  export PATH="${HOME}/.local/bin:${PATH}"

  if ! command -v wk >/dev/null 2>&1; then
    echo "WARN: wk not on PATH; skip MCP and loops setup"
    return 0
  fi

  echo "==> Installing kit default MCP at user scope…"
  wk mcp default --install

  local entry name url path install_script optional
  for entry in "${REPOS[@]}"; do
    IFS='|' read -r name url path install_script optional <<< "${entry}"
    path="$(resolve_repo_path "${name}" "${path}")"
    setup_repo_waykit "${name}" "${path}"
  done
}

for entry in "${REPOS[@]}"; do
  IFS='|' read -r name url path install_script optional <<< "${entry}"
  clone_repo "${name}" "${url}" "${path}" "${install_script}" "${optional}"
done

setup_waykit_hosts
