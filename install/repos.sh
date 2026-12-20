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

run_quiet() {
  local output=""
  local status=0

  output="$("$@" 2>&1)" || status=$?
  if [[ "${status}" -ne 0 ]]; then
    printf '%s\n' "${output}"
    return "${status}"
  fi
}

loops_ratio() {
  local text="$1"
  local kind="${2:-}"

  if [[ -n "${kind}" && "${text}" =~ ([0-9]+)\ of\ ([0-9]+)\ ${kind}\ recorded ]]; then
    printf '%s/%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
    return 0
  fi

  if [[ "${text}" =~ ([0-9]+)\ of\ ([0-9]+)\ recorded ]]; then
    printf '%s/%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
    return 0
  fi

  printf '?\n'
}

print_host_row() {
  local name="$1"
  local mcp="$2"
  local loops="$3"

  printf '  %-26s  %-8s  %s\n' "${name}" "${mcp}" "${loops}"
}

print_loops_next() {
  echo "Next"
  echo "  wk loops sync"
  echo "  Create each Automation at https://cursor.com/automations"
  echo "  Paste prompts from .cursor/waykit-loops/AUTOMATE.md"
  echo "  Record each UUID in .cursor/waykit-loops/overlay.yaml"
  echo "  Connect dashboard MCP at https://cursor.com/agents"
  echo "    GitHub, Linear, PostHog, Cloudflare Observability, SonarQube"
}

setup_repo_waykit() {
  local name="$1"
  local path="$2"
  local status_out=""
  local loops="?"

  if [[ ! -d "${path}/.git" ]]; then
    echo "WARN: skip MCP and loops for ${name}; checkout missing"
    print_host_row "${name}" "skipped" "-"
    return 0
  fi

  run_quiet bash -c 'cd "$1" && wk mcp default --project' bash "${path}"
  run_quiet bash -c 'cd "$1" && wk loops setup --write' bash "${path}"
  run_quiet bash -c 'cd "$1" && wk loops sync .' bash "${path}"
  status_out="$(cd "${path}" && wk loops status . 2>&1)"
  if [[ -z "${FLEET_SHARED_RATIO}" ]]; then
    FLEET_SHARED_RATIO="$(loops_ratio "${status_out}" "shared")"
    print_host_row "fleet" "shared" "${FLEET_SHARED_RATIO}"
    if [[ "${FLEET_SHARED_RATIO}" != "4/4" && "${FLEET_SHARED_RATIO}" != "?" ]]; then
      FLEET_LOOPS_PENDING=1
    fi
  fi
  loops="$(loops_ratio "${status_out}" "repo")"
  print_host_row "${name}" "default" "${loops}"

  if [[ "${loops}" != "4/4" && "${loops}" != "?" ]]; then
    FLEET_LOOPS_PENDING=1
  fi
}

setup_waykit_hosts() {
  export PATH="${HOME}/.local/bin:${PATH}"

  if ! command -v wk >/dev/null 2>&1; then
    echo "WARN: wk not on PATH; skip MCP and loops setup"
    return 0
  fi

  echo "==> Installing kit default MCP at user scope…"
  run_quiet wk mcp default --install

  echo "==> Companion hosts"
  print_host_row "repo" "mcp" "loops"

  FLEET_LOOPS_PENDING=0
  FLEET_SHARED_RATIO=""
  local entry name url path install_script optional
  for entry in "${REPOS[@]}"; do
    IFS='|' read -r name url path install_script optional <<< "${entry}"
    path="$(resolve_repo_path "${name}" "${path}")"
    setup_repo_waykit "${name}" "${path}"
  done

  if [[ "${FLEET_LOOPS_PENDING}" == "1" ]]; then
    echo
    print_loops_next
  fi
}

for entry in "${REPOS[@]}"; do
  IFS='|' read -r name url path install_script optional <<< "${entry}"
  clone_repo "${name}" "${url}" "${path}" "${install_script}" "${optional}"
done

setup_waykit_hosts
