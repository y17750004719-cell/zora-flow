import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const files = [
  "start.bat",
  "stop.bat",
  "health-check.bat",
  "scripts/win-run-dev.ps1",
];
const read = (file) => readFile(new URL(`../../${file}`, import.meta.url));

test("Windows scripts are ASCII with CRLF and no BOM", async () => {
  for (const file of files) {
    const bytes = await read(file);
    assert.ok(
      !bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      file,
    );
    assert.ok(
      bytes.every((byte) => byte < 128),
      file,
    );
    assert.doesNotMatch(bytes.toString("ascii"), /(?<!\r)\n|\r(?!\n)/, file);
  }
});

test("console mode disables QuickEdit and preserves foreground dev process", async () => {
  const script = (await read(files[3])).toString("ascii");
  assert.match(script, /GetStdHandle\(-10\)/);
  assert.match(script, /GetConsoleMode/);
  assert.match(script, /CreateFileW\('CONIN\$', \[uint32\]3221225472, 3/);
  assert.match(script, /finally\s*\{[\s\S]*CloseHandle/);
  assert.match(
    script,
    /-band \(-bnot \[uint32\]0x0040\)\) -bor \[uint32\]0x0080/,
  );
  assert.match(script, /SetConsoleMode\(\$handle, \$newMode\)/);
  assert.doesNotMatch(script, /HKCU|registry/i);
  assert.match(script, /& pnpm\.cmd dev\s+exit \$LASTEXITCODE/);
});

test("launcher invokes wrapper or falls back when PowerShell is absent", async () => {
  const script = (await read(files[0])).toString("ascii");
  assert.match(script, /where powershell >nul 2>&1/);
  assert.match(
    script,
    /start "Zora Dev Server" cmd \/k "chcp 65001 >nul && pnpm\.cmd dev"/,
  );
  assert.match(
    script,
    /start "Zora Dev Server" cmd \/k "chcp 65001 >nul && powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\win-run-dev\.ps1"/,
  );
});

test("launcher builds Shared before OpenPencil and stops on build failure", async () => {
  const script = (await read(files[0])).toString("ascii");
  assert.match(
    script,
    /call pnpm\.cmd --filter @zora\/shared build\s+if errorlevel 1 \([^)]*pause\s+exit \/b 1\s+\)[\s\S]*\[7\/8\][\s\S]*start "Zora Dev Server"/,
  );
});

test("launcher gates the OpenPencil download and continues on failure", async () => {
  const script = (await read(files[0])).toString("ascii");
  const stage = script.split("[7/8]")[1].split("[8/8]")[0];
  const installer =
    "node integrations\\open-pencil\\scripts\\install-bundle.mjs";
  assert.match(
    stage,
    /if not exist "integrations\\open-pencil\\dist\\index\.html"/,
  );
  assert.match(stage, /if not defined ZORA_OPEN_PENCIL_DIR/);
  assert.match(stage, /if not "!ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL!"=="1"/);
  assert.match(stage, /if exist "integrations\\open-pencil\\release\.json"/);
  assert.ok(stage.includes(`${installer} --check-auto`));
  assert.ok(stage.includes(`${installer} --auto`));
  assert.match(
    stage,
    /if not errorlevel 1 \(\s+echo[^\r\n]*\r\n\s+node[^\r\n]* --auto/,
  );
  assert.match(stage, /if errorlevel 1 \(\s+echo \[WARNING\]/);
  assert.match(stage, /Retry manually later with: pnpm open-pencil:install/);
  assert.doesNotMatch(stage, /pause|exit \/b/i);
});
