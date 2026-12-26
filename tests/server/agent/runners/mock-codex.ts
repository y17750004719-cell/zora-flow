import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function writeMockCodex(root: string, handler: string) {
  const binary = join(root, "mock-codex");
  await writeFile(
    binary,
    `#!${process.execPath}
const readline = require("node:readline");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const notify = (method, params) => send({ method, params });
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const request = JSON.parse(line);
  const reply = (result) => send({ id: request.id, result });
  ${handler}
});
`,
    { mode: 0o700 },
  );
  return binary;
}
