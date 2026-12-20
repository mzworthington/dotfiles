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
    `expected loop pack write in ${realArchlens}, got:\n${recorded}`,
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
      `expected loop pack write for ${name} at ${realPath}, got:\n${recorded}`,
    );
  }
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
