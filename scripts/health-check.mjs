import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

const root = fileURLToPath(new URL("../", import.meta.url));
const envValue = (key) => env[key.replace(/^LOOMIC_/, "ZORA_")] ?? env[key];
let env = { ...process.env };
try {
  env = {
    ...parse(await readFile(resolve(root, ".env.local"), "utf8")),
    ...env,
  };
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const dataRoot = resolve(
  root,
  (envValue("LOOMIC_DATA_ROOT") || "data").replace(/^~\//, `${homedir()}/`),
);
console.log(`Node.js: ${process.version}`);
console.log(`项目数据：${dataRoot}`);
for (const path of ["node_modules", ".env.local"]) {
  try {
    await access(resolve(root, path));
    console.log(`✓ ${path}`);
  } catch {
    console.log(`✗ 缺少 ${path}`);
    process.exitCode = 1;
  }
}
try {
  const require = createRequire(
    new URL("../apps/server/package.json", import.meta.url),
  );
  const Database = require("better-sqlite3");
  const smoke = new Database(":memory:");
  try {
    smoke.exec("CREATE TABLE native_smoke (value INTEGER)");
    smoke.prepare("INSERT INTO native_smoke VALUES (?)").run(42);
    if (smoke.prepare("SELECT value FROM native_smoke").get()?.value !== 42)
      throw new Error("SQLite native smoke check failed");
    console.log("✓ SQLite 原生模块可建表、写入和查询");
  } finally {
    smoke.close();
  }
  const dbName = await access(resolve(dataRoot, "zora.db"))
    .then(() => "zora.db")
    .catch(async () => {
      await access(resolve(dataRoot, "loomic.db"));
      console.log(
        "提示：检测到旧库 loomic.db，首次启动服务时将自动无损迁移至 zora.db",
      );
      return "loomic.db";
    });
  const db = new Database(resolve(dataRoot, dbName), { readonly: true });
  try {
    const status = db.pragma("quick_check", { simple: true });
    console.log(
      status === "ok" ? "✓ SQLite 可读，完整性正常" : "✗ SQLite 需要检查",
    );
    if (status !== "ok") process.exitCode = 1;
  } finally {
    db.close();
  }
} catch (error) {
  if (error.code === "ENOENT")
    console.log("尚无 SQLite 数据库，服务首次启动时会初始化。");
  else {
    console.log("✗ SQLite 检查失败：", error.message);
    process.exitCode = 1;
  }
}

for (const [label, url] of [
  [
    "API",
    `http://127.0.0.1:${envValue("LOOMIC_SERVER_PORT") || "3001"}/api/health`,
  ],
  ["Web", "http://127.0.0.1:3000"],
]) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    console.log(`${response.ok ? "✓" : "✗"} ${label}: HTTP ${response.status}`);
    if (!response.ok) process.exitCode = 1;
  } catch {
    console.log(`○ ${label} 未运行；可通过启动脚本启动。`);
  }
}
