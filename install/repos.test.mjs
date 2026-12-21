import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const installDir = dirname(fileURLToPath(import.meta.url));
const reposConf = join(installDir, "repos.conf");

async function writeFakeWk(bin, logPath) {
  await writeFile(
    join(bin, "wk"),
    `#!/bin/bash
printf '%s\\t%s\\n' "$(pwd -P)" "$*" >> "$WK_LOG"
if [[ "$*" == mcp* ]]; then
  echo "Backed up existing $(pwd)/.cursor/mcp.json -> $(pwd)/.cursor/mcp.json.bak"
  echo "Installed profile 'default' to $(pwd)/.cursor/mcp.json"
  echo "Installed profile 'default' to $(pwd)/.mcp.json"
  echo "Installed profile 'default' to $(pwd)/.vscode/mcp.json"
  echo "Installed profile 'default' to $(pwd)/.agents/mcp_config.json"
  exit 0
fi
if [[ "$*" == loops* ]]; then
  if [[ "$*" == *--json* ]]; then
    cat <<'JSON'
{"ok":true,"command":"loops","findings":[{"id":"failed-check","status":"fail"},{"id":"scheduled-scout","status":"fail"},{"id":"lighthouse-drop","status":"fail"},{"id":"rum-break","status":"fail"},{"id":"sonar-finding","status":"fail"},{"id":"vendor-pr","status":"fail"},{"id":"hygiene","status":"fail"},{"id":"work-picker","status":"fail"}]}
JSON
    exit 0
  fi
  echo "Quality-loop Automations"
  if [[ "$(basename "$(pwd -P)")" == "mzworthington" ]]; then
    echo "0 of 8 recorded"
    echo "0 of 4 shared recorded"
  else
    echo "0 of 4 recorded"
    echo "0 of 0 shared recorded"
  fi
  echo "0 of 4 repo recorded"
  echo "  missing   failed-check     File from a failed required check"
  echo "Next"
  echo "  wk loops apply"
  echo "  wk loops sync"
  echo "warn  loops  4 Automation(s) have no recorded UUID; paste them into .waykit/loops-state.yaml"
  exit 0
fi
exit 0
`,
  );
  await chmod(join(bin, "wk"), 0o755);
  if (logPath) {
    await writeFile(logPath, "");
  }
}

function repoPaths(devDirectory) {
  const output = execFileSync(
    "bash",
    ["-c", 'source "$1"; printf "%s\\n" "${REPOS[@]}"', "bash", reposConf],
    {
      env: { ...process.env, DEV_DIRECTORY: devDirectory },
      encoding: "utf8",
    },
  );
  const paths = new Map();
  for (const line of output.trim().split("\n")) {
    const [name, , path] = line.split("|");
    paths.set(name, path);
  }
  return paths;
}

test("edge-dns is checked out in its own directory", () => {
  const dev = "/tmp/dev-directory";
  const paths = repoPaths(dev);
  assert.equal(paths.get("edge-dns"), `${dev}/edge-dns`);
});

test("mzworthington is checked out under the dev directory", () => {
  const dev = "/tmp/dev-directory";
  const paths = repoPaths(dev);
  assert.equal(paths.get("mzworthington"), `${dev}/mzworthington`);
});

test("an existing checkout is fast-forwarded", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-sh-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const log = join(root, "git.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);

  execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GIT_LOG: log,
      HOME: root,
      PATH: `${bin}:${process.env.PATH}`,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  const recorded = await readFile(log, "utf8");
  assert.ok(
    recorded.includes(`-C ${archlens} pull --ff-only`),
    `expected fast-forward of ${archlens}, got:\n${recorded}`,
  );
});

test("a dirty checkout is stashed, fast-forwarded, and restored", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-stash-"));
  const dev = join(root, "dev");
  const archlens = join(dev, "archlens");
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const bin = join(root, "bin");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (cwd, args) => execFileSync(realGit, args, { cwd, env: gitEnv });

  execFileSync(realGit, ["init", "--bare", "-b", "main", remote], { env: gitEnv });
  await mkdir(seed, { recursive: true });
  git(seed, ["init", "-b", "main"]);
  await writeFile(join(seed, "keep.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n");
  git(seed, ["add", "keep.txt"]);
  git(seed, ["commit", "-m", "seed"]);
  git(seed, ["remote", "add", "origin", remote]);
  git(seed, ["push", "-u", "origin", "HEAD"]);

  await mkdir(dev, { recursive: true });
  git(dev, ["clone", remote, archlens]);
  await writeFile(join(seed, "keep.txt"), "one-remote\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n");
  git(seed, ["commit", "-am", "upstream"]);
  git(seed, ["push"]);
  await writeFile(join(archlens, "keep.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten-local\n");

  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
if [[ "$1" == "-C" && "$2" == "$ARCHLENS" ]]; then
  exec "$REAL_GIT" "$@"
fi
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
  exit 0
fi
exec "$REAL_GIT" "$@"
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);

  execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...gitEnv,
      ARCHLENS: archlens,
      DEV_DIRECTORY: dev,
      HOME: root,
      PATH: `${bin}:${process.env.PATH}`,
      REAL_GIT: realGit,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  assert.equal(
    await readFile(join(archlens, "keep.txt"), "utf8"),
    "one-remote\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten-local\n",
  );
  assert.equal(execFileSync(realGit, ["-C", archlens, "stash", "list"], { encoding: "utf8" }), "");
});

test("companion checkouts get kit default MCP and quality-loop packs", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-wk-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const wkLog = join(root, "wk.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin, wkLog);

  execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: wkLog,
    },
    encoding: "utf8",
  });

  const recorded = await readFile(wkLog, "utf8");
  const lines = recorded.trim().split("\n");
  const realRoot = await realpath(root);
  const realArchlens = await realpath(archlens);
  assert.ok(
    lines.includes(`${realRoot}\tmcp default --install`),
    `expected user-scope kit default MCP, got:\n${recorded}`,
  );
  assert.ok(
    lines.includes(`${realArchlens}\tmcp default --project`),
    `expected project MCP compose in ${realArchlens}, got:\n${recorded}`,
  );
  assert.ok(
    lines.includes(`${realArchlens}\tloops setup --write`),
    `expected loop DSL write in ${realArchlens}, got:\n${recorded}`,
  );
  assert.ok(
    lines.includes(`${realArchlens}\tloops apply .`),
    `expected loop apply in ${realArchlens}, got:\n${recorded}`,
  );
  assert.ok(
    lines.includes(`${realArchlens}\tloops sync .`),
    `expected loop sync in ${realArchlens}, got:\n${recorded}`,
  );
  assert.ok(
    lines.includes(`${realArchlens}\tloops status .`),
    `expected loop status in ${realArchlens}, got:\n${recorded}`,
  );

  const paths = repoPaths(dev);
  for (const [name, path] of paths) {
    const realPath = await realpath(path);
    assert.ok(
      lines.includes(`${realPath}\tmcp default --project`),
      `expected project MCP compose for ${name} at ${realPath}, got:\n${recorded}`,
    );
    assert.ok(
      lines.includes(`${realPath}\tloops setup --write`),
      `expected loop DSL write for ${name} at ${realPath}, got:\n${recorded}`,
    );
    assert.ok(
      lines.includes(`${realPath}\tloops apply .`),
      `expected loop apply for ${name} at ${realPath}, got:\n${recorded}`,
    );
  }
});

test("fleet setup prints one summary line per repo", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-summary-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const wkLog = join(root, "wk.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin, wkLog);

  const output = execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: wkLog,
    },
    encoding: "utf8",
  });

  assert.match(
    output,
    /^\s*fleet\s+shared\s+0\/4/m,
    `expected one shared fleet summary line, got:\n${output}`,
  );

  const paths = repoPaths(dev);
  for (const name of paths.keys()) {
    assert.match(
      output,
      new RegExp(`^\\s*${name}\\s+.*0/4`, "m"),
      `expected one summary line for ${name}, got:\n${output}`,
    );
  }

  const loopDumps = output.match(/Quality-loop Automations/g) ?? [];
  assert.equal(
    loopDumps.length,
    0,
    `expected no per-repo quality-loop dumps, got ${loopDumps.length}:\n${output}`,
  );

  const nextLists = output.match(/^\s*wk loops apply$/gm) ?? [];
  assert.equal(
    nextLists.length,
    1,
    `expected the apply checklist once, got ${nextLists.length}:\n${output}`,
  );
  assert.doesNotMatch(output, /\.cursor\/waykit-loops/);
  assert.doesNotMatch(output, /AUTOMATE\.md/);

  assert.doesNotMatch(output, /Backed up existing/);
  assert.doesNotMatch(output, /Installed profile 'default'/);
});

test("a failed loops apply warns and still finishes fleet setup", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-apply-fail-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const wkLog = join(root, "wk.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin, wkLog);
  await writeFile(
    join(bin, "wk"),
    `#!/bin/bash
printf '%s\\t%s\\n' "$(pwd -P)" "$*" >> "$WK_LOG"
if [[ "$*" == mcp* ]]; then
  exit 0
fi
if [[ "$*" == "loops apply ." ]]; then
  echo "cursor:token is missing" >&2
  exit 1
fi
if [[ "$*" == loops* ]]; then
  echo "Quality-loop Automations"
  if [[ "$(basename "$(pwd -P)")" == "mzworthington" ]]; then
    echo "0 of 8 recorded"
    echo "0 of 4 shared recorded"
  else
    echo "0 of 4 recorded"
    echo "0 of 0 shared recorded"
  fi
  echo "0 of 4 repo recorded"
  exit 0
fi
exit 0
`,
  );
  await chmod(join(bin, "wk"), 0o755);

  const output = execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: wkLog,
    },
    encoding: "utf8",
  });

  assert.match(output, /WARN: archlens loops apply failed; continuing/);
  assert.match(output, /^\s*fleet\s+shared\s+0\/4/m);
  assert.match(output, /^\s*archlens\s+default\s+0\/4/m);
});

test("missing wk warns and still finishes the fleet update", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-no-wk-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const log = join(root, "git.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);

  const output = execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GIT_LOG: log,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
    },
    encoding: "utf8",
  });

  assert.match(output, /WARN: wk not on PATH/);
  const recorded = await readFile(log, "utf8");
  assert.ok(
    recorded.includes(`-C ${archlens} pull --ff-only`),
    `expected fast-forward of ${archlens}, got:\n${recorded}`,
  );
});

test("a failed Waykit install warns and continues when wk is missing", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-wk-install-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const log = join(root, "git.log");
  const waykit = join(dev, "waykit");
  const archlens = join(dev, "archlens");
  await mkdir(join(waykit, ".git"), { recursive: true });
  await mkdir(join(archlens, ".git"), { recursive: true });
  await writeFile(join(waykit, "install.sh"), "#!/bin/sh\necho 'error: pnpm missing' >&2\nexit 1\n");
  await chmod(join(waykit, "install.sh"), 0o755);
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);

  const output = execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GIT_LOG: log,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
    },
    encoding: "utf8",
  });

  assert.match(output, /WARN: .*install/);
  assert.match(output, /WARN: wk not on PATH/);
  const recorded = await readFile(log, "utf8");
  assert.ok(
    recorded.includes(`-C ${archlens} pull --ff-only`),
    `expected fleet update to continue to ${archlens}, got:\n${recorded}`,
  );
});

test("a default run does not change GitHub repository settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-no-init-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const ghLog = join(root, "gh.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);
  await writeFile(
    join(bin, "gh"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GH_LOG"
exit 0
`,
  );
  await chmod(join(bin, "gh"), 0o755);
  await writeFile(ghLog, "");

  execFileSync("bash", [join(installDir, "repos.sh")], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GH_LOG: ghLog,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  const recorded = await readFile(ghLog, "utf8");
  assert.equal(
    recorded,
    "",
    `expected a default run to leave GitHub settings alone, got:\n${recorded}`,
  );
});

test("--init deletes head branches when pull requests merge", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-init-merge-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const ghLog = join(root, "gh.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);
  await writeFile(
    join(bin, "gh"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GH_LOG"
if [[ ! -t 0 ]]; then
  cat >/dev/null
fi
if [[ "$1" == "api" && "$*" == *"/rulesets" && "$*" != *"-X"* ]]; then
  echo "[]"
fi
exit 0
`,
  );
  await chmod(join(bin, "gh"), 0o755);

  execFileSync("bash", [join(installDir, "repos.sh"), "--init"], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GH_LOG: ghLog,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  const recorded = await readFile(ghLog, "utf8");
  assert.ok(
    recorded.includes("repo edit mzworthington/archlens --delete-branch-on-merge"),
    `expected --init to delete merged head branches for archlens, got:\n${recorded}`,
  );
});

test("--init protects the default branch from deletion and force-push", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-init-protect-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const ghLog = join(root, "gh.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);
  await writeFile(
    join(bin, "gh"),
    `#!/bin/bash
{
  printf '%s\\n' "$*"
  if [[ ! -t 0 ]]; then
    cat
  fi
} >> "$GH_LOG"
if [[ "$1" == "api" && "$*" == *"/rulesets" && "$*" != *"-X"* && "$*" != *"--method"* ]]; then
  echo "[]"
fi
exit 0
`,
  );
  await chmod(join(bin, "gh"), 0o755);

  execFileSync("bash", [join(installDir, "repos.sh"), "--init"], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GH_LOG: ghLog,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  const recorded = await readFile(ghLog, "utf8");
  assert.match(
    recorded,
    /api(?: .*)?(?:-X|--method) POST repos\/mzworthington\/archlens\/rulesets/,
    `expected --init to create a default-branch ruleset for archlens, got:\n${recorded}`,
  );
  assert.match(
    recorded,
    /"type":\s*"deletion"/,
    `expected the default-branch ruleset to block deletion, got:\n${recorded}`,
  );
  assert.match(
    recorded,
    /"type":\s*"non_fast_forward"/,
    `expected the default-branch ruleset to block force-push, got:\n${recorded}`,
  );
});

test("--init updates an existing default-branch ruleset to block deletion and force-push", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-init-update-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const ghLog = join(root, "gh.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);
  await writeFile(
    join(bin, "gh"),
    `#!/bin/bash
{
  printf '%s\\n' "$*"
  if [[ ! -t 0 ]]; then
    cat
  fi
} >> "$GH_LOG"
if [[ "$1" == "api" && "$*" == *"/rulesets/7" && "$*" != *"-X"* && "$*" != *"--method"* ]]; then
  cat <<'JSON'
{"id":7,"name":"main","target":"branch","enforcement":"disabled","bypass_actors":[],"conditions":{"ref_name":{"include":["~DEFAULT_BRANCH"],"exclude":[]}},"rules":[{"type":"deletion"}]}
JSON
elif [[ "$1" == "api" && "$*" == *"/rulesets" && "$*" != *"/rulesets/"* && "$*" != *"-X"* && "$*" != *"--method"* ]]; then
  echo '[{"id":7,"name":"main","target":"branch","enforcement":"disabled"}]'
fi
exit 0
`,
  );
  await chmod(join(bin, "gh"), 0o755);

  execFileSync("bash", [join(installDir, "repos.sh"), "--init"], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GH_LOG: ghLog,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  const recorded = await readFile(ghLog, "utf8");
  assert.match(
    recorded,
    /api(?: .*)?(?:-X|--method) PUT repos\/mzworthington\/archlens\/rulesets\/7/,
    `expected --init to update the existing default-branch ruleset, got:\n${recorded}`,
  );
  assert.match(
    recorded,
    /"enforcement":\s*"active"/,
    `expected the updated ruleset to be active, got:\n${recorded}`,
  );
  assert.match(
    recorded,
    /"type":\s*"non_fast_forward"/,
    `expected the updated ruleset to block force-push, got:\n${recorded}`,
  );
});

test("--init continues to later repos when one GitHub update fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-init-partial-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const ghLog = join(root, "gh.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);
  await writeFile(
    join(bin, "gh"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GH_LOG"
if [[ ! -t 0 ]]; then
  cat >/dev/null
fi
if [[ "$*" == *"mzworthington/waykit"* ]]; then
  echo "HTTP 403" >&2
  exit 1
fi
if [[ "$1" == "api" && "$*" == *"/rulesets" && "$*" != *"-X"* ]]; then
  echo "[]"
fi
exit 0
`,
  );
  await chmod(join(bin, "gh"), 0o755);

  const output = execFileSync("bash", [join(installDir, "repos.sh"), "--init"], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GH_LOG: ghLog,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  assert.match(output, /WARN: .*waykit/);
  const recorded = await readFile(ghLog, "utf8");
  assert.ok(
    recorded.includes("repo edit mzworthington/archlens --delete-branch-on-merge"),
    `expected --init to keep applying GitHub settings after waykit failed, got:\n${recorded}`,
  );
});

test("--init warns and continues when gh is missing", async () => {
  const root = await mkdtemp(join(tmpdir(), "repos-init-no-gh-"));
  const dev = join(root, "dev");
  const bin = join(root, "bin");
  const gitLog = join(root, "git.log");
  const archlens = join(dev, "archlens");
  await mkdir(join(archlens, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "git"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$GIT_LOG"
if [[ "$1" == "clone" ]]; then
  mkdir -p "$3/.git"
fi
exit 0
`,
  );
  await chmod(join(bin, "git"), 0o755);
  await writeFakeWk(bin);

  const output = execFileSync("bash", [join(installDir, "repos.sh"), "--init"], {
    cwd: root,
    env: {
      ...process.env,
      DEV_DIRECTORY: dev,
      GIT_LOG: gitLog,
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      WK_LOG: join(root, "wk.log"),
    },
    encoding: "utf8",
  });

  assert.match(output, /WARN: gh not on PATH/);
  const recorded = await readFile(gitLog, "utf8");
  assert.ok(
    recorded.includes(`-C ${archlens} pull --ff-only`),
    `expected --init to keep updating the fleet when gh is missing, got:\n${recorded}`,
  );
});
