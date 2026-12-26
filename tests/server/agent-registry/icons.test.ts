import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentIcons } from "../../../apps/server/src/agent-registry/icons.js";
const roots: string[] = [];
async function root() {
  const dir = await mkdtemp(join(tmpdir(), "zora-icons-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
const item = {
  id: "test-agent",
  name: "Test",
  version: "1",
  distribution: {},
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/test-agent.svg",
};
it("sanitizes scripts and external references and serves sanitized cache", async () => {
  const dir = await root();
  const fetcher = vi.fn(
    async () =>
      new Response(
        '<svg xmlns="http://www.w3.org/2000/svg" onload="evil()"><script>alert(1)</script><path d="M0 0" fill="url(https://bad.test/x)"/></svg>',
      ),
  );
  const icons = createAgentIcons(dir, { fetcher: fetcher as typeof fetch });
  const first = (await icons.getIcon(item.id, [item]))?.toString();
  expect(first).toContain("<svg");
  expect(first).not.toMatch(/script|onload|bad\.test/);
  expect((await icons.getIcon(item.id, [item]))?.toString()).toBe(first);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("rejects unsafe URLs, ids, oversize content and a symlinked cache directory", async () => {
  const dir = await root();
  const fetcher = vi.fn(
    async () => new Response("x", { headers: { "content-length": "262145" } }),
  );
  const icons = createAgentIcons(dir, { fetcher: fetcher as typeof fetch });
  expect(await icons.getIcon("../bad", [item])).toBeNull();
  expect(
    await icons.getIcon(item.id, [
      {
        ...item,
        icon: "https://cdn.agentclientprotocol.com.evil.test/registry/v1/latest/x.svg",
      },
    ]),
  ).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  expect(await icons.getIcon(item.id, [item])).toBeNull();
  const other = await root();
  const target = await root();
  await symlink(target, join(other, "agent-registry-icons"));
  expect(
    await createAgentIcons(other, { fetcher: fetcher as typeof fetch }).getIcon(
      item.id,
      [item],
    ),
  ).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
