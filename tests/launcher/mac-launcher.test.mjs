import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(
  new URL("../../scripts/mac-launcher-processes.sh", import.meta.url),
);

function roots(t) {
  const temp = mkdtempSync(join(tmpdir(), "zora-mac-launcher-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "zora");
  const peer = `${root}-peer`;
  for (const path of [root, peer]) {
    for (const directory of ["apps/web", "apps/server", "data"])
      mkdirSync(join(path, directory), { recursive: true });
  }
  return { root, peer };
}

const fixture = String.raw`
ROOT_DIR="$(cd -P "$2" && pwd -P)"
PEER="$3"
scenario="$4"
PORT_CLEANUP_POLLS=3 PORT_CLEANUP_INTERVAL=0
web=71 api=72 birth=100
source "$1"
ps() {
  local pid='' fields=''
  while (( $# )); do
    case "$1" in
      -p) pid="$2"; shift ;;
      -o) fields="$fields $2"; shift ;;
    esac
    shift
  done
  case "$pid" in
    "$web") cmd='next dev' ;;
    "$api") cmd='node --import tsx src/server.ts' ;;
    900) cmd='node unrelated.mjs' ;;
    *) return 1 ;;
  esac
  case "$fields" in
    *lstart*) printf '%s %s\n' "$birth" "$cmd" ;;
    *command*) printf '%s\n' "$cmd" ;;
    *ppid*) printf '1\n' ;;
  esac
}
lsof() {
  case "$*" in
    *iTCP:40000*) [[ "$web" ]] && printf '%s\n' "$web" ;;
    *iTCP:40001*) [[ "$api" ]] && printf '%s\n' "$api" ;;
    *"-p $web -d cwd"*)
      path="$ROOT_DIR"
      [[ "$scenario" != peer ]] || path="$PEER"
      [[ "$scenario" != unknown ]] || return 1
      printf 'p%s\nn%s/apps/web\n' "$web" "$path" ;;
    *"-p $api -d cwd"*)
      path="$ROOT_DIR"
      [[ "$scenario" != mixed ]] || path="$PEER"
      printf 'p%s\nn%s/apps/server\n' "$api" "$path" ;;
    *'-p 900 -d cwd'*) printf 'p900\nn%s\n' "$ROOT_DIR" ;;
    *) return 1 ;;
  esac
}
kill() {
  local sig="$1" pid="$2"
  if [[ "$sig" == -0 ]]; then ps -p "$pid" -o command= >/dev/null; return; fi
  printf 'SIGNAL %s %s\n' "$sig" "$pid"
  if [[ "$pid" == "$web" ]]; then
    case "$scenario:$sig" in
      replacement:-TERM) web=73 ;;
      reuse:-TERM) birth=101 ;;
      stubborn:-TERM) : ;;
      *) web='' ;;
    esac
  else
    api=''
  fi
}
zora_stop_ports 40000 40001
`;

for (const [scenario, status, signals, conflict] of [
  ["peer", 1, [], 71],
  ["mixed", 1, [], 72],
  ["unknown", 1, [], 71],
  ["legitimate", 0, ["-TERM 71", "-TERM 72"]],
  ["stale", 0, ["-TERM 71", "-TERM 72"]],
  ["replacement", 1, ["-TERM 71"], 73],
  ["reuse", 1, ["-TERM 71"], 71],
  ["stubborn", 0, ["-TERM 71", "-TERM 72", "-KILL 71"]],
]) {
  test(`launcher process table: ${scenario}`, (t) => {
    const { root, peer } = roots(t);
    if (scenario === "stale")
      writeFileSync(join(root, "data/.dev-server.pid"), "900");
    const result = spawnSync(
      "bash",
      ["-uc", fixture, "fixture", helper, root, peer, scenario],
      { encoding: "utf8" },
    );
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.deepEqual(
      [...result.stdout.matchAll(/^SIGNAL (.*)$/gm)].map(
        ([, signal]) => signal,
      ),
      signals,
    );
    if (conflict) assert.match(result.stderr, new RegExp(`PID ${conflict} `));
  });
}

for (const scenario of [
  "own",
  "peer",
  "changes-during-cleanup",
  "build-failure",
  "open-pencil-ready",
  "open-pencil-opt-out",
  "open-pencil-placeholder",
  "open-pencil-offline",
]) {
  test(`launcher exit checks child cwd: ${scenario}`, (t) => {
    const { root, peer } = roots(t);
    for (const dir of ["node_modules", "scripts", "packages/shared/dist"])
      mkdirSync(join(root, dir), { recursive: true });
    for (const file of [
      "package.json",
      ".env.local",
      "packages/shared/dist/index.js",
    ])
      writeFileSync(join(root, file), "");
    if (scenario.startsWith("open-pencil-")) {
      const integration = join(root, "integrations/open-pencil");
      mkdirSync(join(integration, "scripts"), { recursive: true });
      for (const file of [
        "scripts/install-bundle.mjs",
        "scripts/zip-utils.mjs",
        "version.json",
        "release.json",
      ]) {
        copyFileSync(
          new URL(`../../integrations/open-pencil/${file}`, import.meta.url),
          join(integration, file),
        );
      }
      if (scenario === "open-pencil-ready") {
        mkdirSync(join(integration, "dist"));
        writeFileSync(join(integration, "dist/index.html"), "");
      }
      if (scenario === "open-pencil-opt-out") {
        writeFileSync(
          join(root, ".env.local"),
          'export ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL = "1"\n',
        );
      }
      if (scenario === "open-pencil-placeholder") {
        const releasePath = join(integration, "release.json");
        const release = JSON.parse(readFileSync(releasePath, "utf8"));
        release.archiveSha256 = "0".repeat(64);
        writeFileSync(releasePath, JSON.stringify(release));
      }
    }
    const launcher = join(root, "start.command");
    copyFileSync(new URL("../../start.command", import.meta.url), launcher);
    writeFileSync(
      join(root, "scripts/mac-launcher-processes.sh"),
      `${readFileSync(helper, "utf8")}\n${String.raw`
zora_stop_ports() {
  if [[ -n "$ZORA_LAUNCHER_PARENT" ]]; then
    printf 'CLEANUP_PORTS %s\n' "$ZORA_LAUNCHER_PARENT"
    [[ "$SCENARIO" != changes-during-cleanup ]] || child_cwd="$PEER"
  fi
}
`}`,
    );
    const mocks = join(root, "mocks.sh");
    writeFileSync(
      mocks,
      String.raw`
ZORA_LAUNCHER_PARENT=""
child_cwd="$ROOT_FIXTURE"
[[ "$SCENARIO" != peer ]] || child_cwd="$PEER"
corepack() {
  case "$*" in
    "pnpm --filter @zora/shared build")
      printf 'BUILD\n'
      [[ "$SCENARIO" != build-failure ]] || return 1
      printf 'fresh\n' > "$ROOT_FIXTURE/packages/shared/dist/index.js" ;;
    "pnpm dev") printf 'DEV\n' ;;
  esac
}
node() {
  if [[ "$1" == */install-bundle.mjs ]]; then
    [[ "$2" != --check-auto ]] || printf 'CHECK_AUTO\n'
    [[ "$2" != --auto ]] || printf 'AUTO\n'
    "$REAL_NODE" "$@"
    return
  fi
  [[ "$*" == *scripts/check-agent-provider.ts &&
    "$(cat "$ROOT_FIXTURE/packages/shared/dist/index.js")" == fresh ]] || return 1
  printf 'PREFLIGHT\n'
}
curl() { :; }
open() { :; }
ps() {
  [[ "$2" == "$DEV_PID" ]] || return 1
  case "$4" in
    lstart=) printf 'Wed Dec  9 22:00:00 2026\n' ;;
    ppid=) printf '  %s\n' "$$" ;;
    *) return 1 ;;
  esac
}
lsof() {
  [[ "$*" == "-a -p $DEV_PID -d cwd -Fn" ]] || return 1
  printf 'p%s\nn%s\n' "$DEV_PID" "$child_cwd"
}
kill() {
  [[ "$2" == "$DEV_PID" ]] || return 1
  [[ "$1" == -0 ]] || printf 'SIGNAL %s %s\n' "$1" "$2"
}
`,
    );
    const result = spawnSync("bash", [launcher], {
      encoding: "utf8",
      env: {
        ...process.env,
        BASH_ENV: mocks,
        TMPDIR: root,
        ROOT_FIXTURE: root,
        PEER: peer,
        SCENARIO: scenario,
        REAL_NODE: process.execPath,
        HTTPS_PROXY: "http://127.0.0.1:1",
        NO_PROXY: "",
        ZORA_OPEN_PENCIL_DIR: "",
        ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL: "",
      },
      timeout: 5000,
    });
    assert.equal(
      result.status,
      scenario === "build-failure" ? 1 : 0,
      result.stdout + result.stderr,
    );
    const phases = result.stdout.match(
      /^(BUILD|PREFLIGHT|CHECK_AUTO|AUTO|DEV)$/gm,
    );
    if (scenario === "build-failure") {
      assert.deepEqual(phases, ["BUILD"]);
      assert.match(result.stdout, /无法构建启动检查所需的共享模块/);
      return;
    }
    if (scenario === "open-pencil-offline") {
      assert.deepEqual(phases, [
        "BUILD",
        "PREFLIGHT",
        "CHECK_AUTO",
        "AUTO",
        "DEV",
      ]);
      assert.match(
        result.stderr,
        /OpenPencil installation failed: .*ECONNREFUSED/,
      );
      assert.match(result.stdout, /pnpm open-pencil:install/);
    } else if (
      ["open-pencil-opt-out", "open-pencil-placeholder"].includes(scenario)
    ) {
      assert.deepEqual(phases, ["BUILD", "PREFLIGHT", "CHECK_AUTO", "DEV"]);
    } else {
      assert.deepEqual(phases, ["BUILD", "PREFLIGHT", "DEV"]);
    }
    const cleanup = result.stdout.match(/^CLEANUP_PORTS (\d+)$/m);
    assert.equal(Boolean(cleanup), scenario !== "peer");
    assert.equal(
      result.stdout.match(/^SIGNAL -TERM (\d+)$/m)?.[1],
      scenario === "peer" || scenario === "changes-during-cleanup"
        ? undefined
        : cleanup?.[1],
    );
  });
}

if (process.platform === "darwin") {
  test(
    "real macOS listeners on isolated ports",
    { timeout: 15_000 },
    async (t) => {
      const { root, peer } = roots(t);
      const start = async (checkout) => {
        const child = spawn(
          process.execPath,
          [
            "-e",
            `
        process.title = 'next dev';
        require('node:net').createServer().listen(0, '127.0.0.1', function () {
          console.log(this.address().port);
        });
      `,
          ],
          {
            cwd: join(checkout, "apps/web"),
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        t.after(() => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill();
        });
        const [port] = await once(child.stdout, "data");
        return { child, port: String(port).trim() };
      };
      const own = await start(root);
      const other = await start(peer);
      const script =
        'ROOT_DIR="$(cd -P "$2" && pwd -P)"; PORT_CLEANUP_POLLS=25; PORT_CLEANUP_INTERVAL=0.1; source "$1"; shift 2; zora_stop_ports "$@"';
      const mixed = spawnSync(
        "bash",
        ["-uc", script, "real", helper, root, own.port, other.port],
        { encoding: "utf8", timeout: 8_000 },
      );
      assert.equal(mixed.status, 1, mixed.stderr);
      assert.match(mixed.stderr, new RegExp(`PID ${other.child.pid} `));
      process.kill(own.child.pid, 0);
      const exit = once(own.child, "exit");
      execFileSync("bash", ["-uc", script, "real", helper, root, own.port], {
        timeout: 8_000,
      });
      assert.deepEqual(await exit, [null, "SIGTERM"]);
      process.kill(other.child.pid, 0);
    },
  );
}

test("stop launcher calls the current scoped cleanup helper", (t) => {
  const { root } = roots(t);
  mkdirSync(join(root, "scripts"), { recursive: true });
  copyFileSync(
    new URL("../../stop.command", import.meta.url),
    join(root, "stop.command"),
  );
  writeFileSync(
    join(root, "scripts/mac-launcher-processes.sh"),
    'zora_stop_ports() { printf "STOP_PORTS %s %s\\n" "$1" "$2"; }\n',
  );
  const result = spawnSync("bash", [join(root, "stop.command")], {
    encoding: "utf8",
    input: "\n",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /STOP_PORTS 3000 3001/);
});
