# dotfiles

[![Quality gate](https://img.shields.io/sonar/alert_status/mzworthington_dotfiles?server=https%3A%2F%2Fsonarcloud.io&style=for-the-badge&logo=sonarqube)](https://sonarcloud.io/summary/new_code?id=mzworthington_dotfiles)

Personal macOS machine setup: shell, tooling, and bootstrap scripts.

## Quick start (fresh machine)

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/mzworthington/dotfiles/main/bootstrap.sh)"
```

Or, if you already have the repo:

```bash
git clone https://github.com/mzworthington/dotfiles.git ~/Documents/dev/dotfiles
cd ~/Documents/dev/dotfiles && ./bootstrap.sh
```

Override clone location or workspace directory:

```bash
DOTFILES_DIR=~/.dotfiles DEV_DIRECTORY=~/code ./bootstrap.sh
```

## What it does

1. Installs Xcode CLI tools and Homebrew (if missing)
2. Clones/updates this repo
3. Installs Oh My Zsh (if missing)
4. Links dotfiles into `~` via `install/link.sh`
5. Installs packages via Homebrew + mise via `install/software.sh`
6. Clones companion repos (e.g. [Waykit](https://github.com/mzworthington/waykit)), then composes kit `default` MCP and applies quality-loop DSL

## Structure

```text
dotfiles/
├── .github/actions/          # reusable GitHub Actions (detect-release-changes, python-mise-verify, python-semantic-release)
├── bootstrap.sh              # one-command fresh machine setup
├── install/
│   ├── link.sh               # symlink home → repo
│   ├── software.sh           # brew + mise + extras
│   ├── repos.conf            # companion repos to clone
│   ├── homebrew/             # Brewfile (core, apps, ai)
│   ├── mise/config.toml      # language/tool versions
│   └── setup_local_ai.sh     # optional local AI setup
├── bin/                      # PATH shims (docker → Apple container)
├── zsh/                      # .zshrc, .zprofile
├── completions/              # shell completions
├── config/                   # app config fragments
└── git/.gitignore_global
```

## Paths

| Variable | Default | Purpose |
|----------|---------|---------|
| `DOTFILES_DIR` | `~/Documents/dev/dotfiles` | Where this repo lives |
| `DEV_DIRECTORY` | `~/Documents/dev` | Your project workspace |

Shell config resolves `DOTFILES_DIR` from the `.zshrc` symlink location, so it works if you clone elsewhere (e.g. `~/.dotfiles`).

Never hardcode usernames like `/Users/you/…`. Use `$HOME`, `~`, or these variables.

| File | Purpose |
|------|---------|
| `~/.secrets` | API keys and tokens (from `secrets.example`) |
| `~/.local.zsh` | Machine-specific PATH and env (from `zsh/local.example.zsh`) |

### Install options

```bash
# CLI tools only, skip desktop apps and AI tooling
INSTALL_APPS=0 INSTALL_AI=0 ./bootstrap.sh

# Re-link after pulling changes
./install/link.sh

# Update software only
./install/software.sh

# Clone/update companion repos, then compose kit default MCP and apply loop DSL
./install/repos.sh

# Also delete merged pull-request head branches and protect each default branch
./install/repos.sh --init
```

Homebrew `container` is the Docker replacement. `bin/docker` and `bin/docker-compose` translate common Docker commands (`ps`, `images`, `pull`, `compose`, …) onto Apple’s CLI; native commands (`container ls`, `container run`) still work.

## Companion repos

Defined in `install/repos.conf`. Currently:

- **Waykit** → `$DEV_DIRECTORY/waykit` (symlinked to `~/.agents`; existing `$DEV_DIRECTORY/agent-lifecycle-kit` checkouts are reused)

After clone/update, `install/repos.sh` runs `wk mcp default --install`, then in each checkout `wk mcp default --project`, `wk loops setup --write`, `wk loops apply`, `wk loops sync`, and `wk loops status`. Pass `--init` to apply GitHub settings on each companion repo: delete the head branch when a pull request merges, and keep an active default-branch ruleset that blocks deletion and force-push. Direct pushes to `main` stay allowed. A daily `repos` run leaves those GitHub settings unchanged. If `gh` is missing, or one repo's GitHub update fails, `--init` warns and continues. Desired state is `.waykit/loops.yaml`; recorded IDs land in `.waykit/loops-state.yaml`. The script prints one fleet row for shared loops from the mzworthington checkout and one host row per repo (`mcp` and per-repo loop count). If any Automation is still missing, it prints the apply checklist once. If `wk` is not installed yet, the script warns and skips MCP and loop setup. A failed Waykit install on that first run also warns and continues. A failed `wk loops apply` (missing Pulumi token or stack) warns and continues so the fleet update still finishes. Named session profiles (`sonar`, `cloudflare-ops`) stay session-only; restore happens on the next `repos` run. Connect GitHub, Linear, PostHog, Cloudflare Observability, and SonarQube on [cursor.com/agents](https://cursor.com/agents).

## License

[Unlicense](./LICENSE) (public domain).
