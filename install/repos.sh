#!/usr/bin/env bash
# Clone missing companion repositories and fast-forward existing checkouts.
# Local work is stashed first and restored after the pull.
# After the fleet is current, compose kit default MCP and apply quality-loop DSL.
set -euo pipefail

DOTFILES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEV_DIRECTORY="${DEV_DIRECTORY:-$HOME/Documents/dev}"
INIT_GITHUB=0
# shellcheck source=/dev/null
source "${DOTFILES_DIR}/install/repos.conf"

for arg in "$@"; do
  case "${arg}" in
    --init) INIT_GITHUB=1 ;;
    *)
      echo "ERROR: unknown argument ${arg}" >&2
      exit 1
      ;;
  esac
done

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

loops_incomplete() {
  local ratio="$1"
  local recorded=""
  local total=""

  if [[ "${ratio}" == "?" || "${ratio}" == "-" || "${ratio}" != */* ]]; then
    return 1
  fi

  recorded="${ratio%/*}"
  total="${ratio#*/}"
  if [[ "${total}" == "0" ]]; then
    return 1
  fi
  [[ "${recorded}" != "${total}" ]]
}

print_loops_next() {
  echo "Next"
  echo "  wk loops apply"
  echo "  wk loops sync"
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
    HOST_ROWS+=("${name}|skipped|-")
    return 0
  fi

  run_quiet bash -c 'cd "$1" && wk mcp default --project' bash "${path}"
  run_quiet bash -c 'cd "$1" && wk loops setup --write' bash "${path}"
  if ! run_quiet bash -c 'cd "$1" && wk loops apply .' bash "${path}"; then
    echo "WARN: ${name} loops apply failed; continuing"
  fi
  run_quiet bash -c 'cd "$1" && wk loops sync .' bash "${path}"
  status_out="$(cd "${path}" && wk loops status . 2>&1)"
  if [[ "${name}" == "mzworthington" ]]; then
    FLEET_SHARED_RATIO="$(loops_ratio "${status_out}" "shared")"
    if loops_incomplete "${FLEET_SHARED_RATIO}"; then
      FLEET_LOOPS_PENDING=1
    fi
  fi
  loops="$(loops_ratio "${status_out}" "repo")"
  HOST_ROWS+=("${name}|default|${loops}")

  if loops_incomplete "${loops}"; then
    FLEET_LOOPS_PENDING=1
  fi
}

github_slug() {
  local url="$1"

  url="${url%.git}"
  url="${url#https://github.com/}"
  url="${url#git@github.com:}"
  printf '%s\n' "${url}"
}

default_branch_ruleset_id() {
  python3 -c '
import json, sys
for ruleset in json.load(sys.stdin):
    if ruleset.get("target") in (None, "branch"):
        print(ruleset["id"])
        break
'
}

protected_ruleset_payload() {
  local mode="$1"

  python3 -c '
import json, sys

mode = sys.argv[1]
required = [{"type": "deletion"}, {"type": "non_fast_forward"}]
if mode == "create":
    payload = {
        "name": "main",
        "target": "branch",
        "enforcement": "active",
        "conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
        "rules": required,
    }
else:
    current = json.load(sys.stdin)
    rules = list(current.get("rules") or [])
    present = {rule.get("type") for rule in rules}
    for rule in required:
        if rule["type"] not in present:
            rules.append(rule)
    payload = {
        "name": current.get("name") or "main",
        "target": current.get("target") or "branch",
        "enforcement": "active",
        "bypass_actors": current.get("bypass_actors") or [],
        "conditions": current.get("conditions")
        or {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
        "rules": rules,
    }
json.dump(payload, sys.stdout)
' "${mode}"
}

protect_default_branch() {
  local slug="$1"
  local listed=""
  local ruleset_id=""
  local current=""

  listed="$(gh api "repos/${slug}/rulesets")" || return 1
  ruleset_id="$(printf "%s" "${listed}" | default_branch_ruleset_id)" || return 1
  if [[ -z "${ruleset_id}" ]]; then
    protected_ruleset_payload create | gh api -X POST "repos/${slug}/rulesets" --input - || return 1
    return 0
  fi

  current="$(gh api "repos/${slug}/rulesets/${ruleset_id}")" || return 1
  printf "%s" "${current}" | protected_ruleset_payload update | gh api -X PUT "repos/${slug}/rulesets/${ruleset_id}" --input - || return 1
}

init_github_repo() {
  local name="$1"
  local url="$2"
  local slug=""

  slug="$(github_slug "${url}")"
  echo "==> Initializing GitHub settings for ${name}…"
  gh repo edit "${slug}" --delete-branch-on-merge || return 1
  protect_default_branch "${slug}" || return 1
}

init_github_repos() {
  local entry name url path install_script optional

  if [[ "${INIT_GITHUB}" != "1" ]]; then
    return 0
  fi

  if ! command -v gh >/dev/null 2>&1; then
    echo "WARN: gh not on PATH; skip GitHub repository init"
    return 0
  fi

  for entry in "${REPOS[@]}"; do
    IFS='|' read -r name url path install_script optional <<< "${entry}"
    if ! init_github_repo "${name}" "${url}"; then
      echo "WARN: GitHub init failed for ${name}; continuing"
    fi
  done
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
  HOST_ROWS=()
  local entry name url path install_script optional row host_name host_mcp host_loops
  for entry in "${REPOS[@]}"; do
    IFS='|' read -r name url path install_script optional <<< "${entry}"
    path="$(resolve_repo_path "${name}" "${path}")"
    setup_repo_waykit "${name}" "${path}"
  done

  if [[ -n "${FLEET_SHARED_RATIO}" ]]; then
    print_host_row "fleet" "shared" "${FLEET_SHARED_RATIO}"
  else
    print_host_row "fleet" "shared" "-"
  fi
  for row in "${HOST_ROWS[@]}"; do
    IFS='|' read -r host_name host_mcp host_loops <<< "${row}"
    print_host_row "${host_name}" "${host_mcp}" "${host_loops}"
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

init_github_repos

setup_waykit_hosts
