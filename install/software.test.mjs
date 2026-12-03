import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const softwareSh = fileURLToPath(new URL("./software.sh", import.meta.url));

test("software setup handles a loaded container agent and installs Lighthouse", async () => {
  const root = await mkdtemp(join(tmpdir(), "software-sh-"));
  const bin = join(root, "bin");
  const brewLog = join(root, "brew.log");
  const miseLog = join(root, "mise.log");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "brew"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$BREW_LOG"
case "$*" in
  "services info container")
    printf 'Loaded: true\\n'
    ;;
  "services start container")
    echo "Bootstrap failed: 5: Input/output error" >&2
    exit 5
    ;;
esac
exit 0
`,
  );
  await writeFile(
    join(bin, "container"),
    `#!/bin/bash
exit 0
`,
  );
  await writeFile(
    join(bin, "mise"),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$MISE_LOG"
if [[ "$*" == "exec -- npm list --global lighthouse" ]]; then
  exit 1
fi
exit 0
`,
  );
  await chmod(join(bin, "brew"), 0o755);
  await chmod(join(bin, "container"), 0o755);
  await chmod(join(bin, "mise"), 0o755);

  const output = execFileSync("bash", [softwareSh], {
    env: {
      ...process.env,
      BREW_LOG: brewLog,
      MISE_LOG: miseLog,
      INSTALL_AI: "0",
      INSTALL_APPS: "0",
      PATH: `${bin}:/usr/bin:/bin`,
    },
    encoding: "utf8",
  });

  const recorded = await readFile(brewLog, "utf8");
  const miseCommands = await readFile(miseLog, "utf8");
  assert.match(output, /Software install complete/);
  assert.equal(recorded.includes("services start container"), false);
  assert.match(miseCommands, /exec -- npm install --global lighthouse/);
});
