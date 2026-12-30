import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStore } from "@langchain/langgraph-checkpoint";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { afterEach, expect, it } from "vitest";
import {
  type CreativeRevision,
  activeCreativeTask,
  createCreativeLedgerStore,
  formatActiveCreativeTaskXml,
  reconcilePendingLedgerRevisions,
  recordCreativeRevision,
  requestedRollback,
  startCreativeTask,
  updateLockedConstraints,
} from "../../../apps/server/src/agent/creative-ledger.js";
import { FileStore } from "../../../apps/server/src/agent/persistence/file-store.js";
import { FileDatabase } from "../../../apps/server/src/database/file-store.js";
import { insertRecord } from "../../../apps/server/src/database/records.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { createTrashService } from "../../../apps/server/src/features/cleanup/trash-service.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";

const date = "2026-12-06T10:00:00.000Z";
const scope = {
  threadId: "thread-ledger",
  sessionId: "session-ledger",
  contextKey: "context-ledger",
};
const namespace = ["threads", scope.threadId, "creative-ledger"];
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zora-ledger-"));
  roots.push(root);
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 3001,
  });
  await client.operation("bootstrap_local_viewer");
  const { data } = await client.operation("create_project_with_canvas_local", {
    p_user_id: LOCAL_USER_ID,
    p_workspace_id: LOCAL_WORKSPACE_ID,
    p_name: "Ledger",
    p_slug: "ledger",
    p_description: "",
    p_canvas_name: "Canvas",
  });
  const { project, canvas } = data as {
    project: { id: string };
    canvas: { id: string };
  };
  const { assetId } = await client.database.transaction((state) => {
    insertRecord(state, "chat_sessions", {
      id: scope.sessionId,
      canvas_id: canvas.id,
      thread_id: scope.threadId,
    });
    const asset = insertRecord(state, "asset_objects", {
      workspace_id: LOCAL_WORKSPACE_ID,
      project_id: project.id,
      bucket: "project-assets",
      object_path: `${LOCAL_WORKSPACE_ID}/${project.id}/test.png`,
    });
    return { assetId: String(asset.id) };
  });
  return { root, client, project, canvas, assetId };
}

function revision(
  rev: number,
  status: CreativeRevision["status"],
  overrides: Partial<CreativeRevision> = {},
): CreativeRevision {
  return {
    rev,
    status,
    parentRev: rev > 1 ? rev - 1 : null,
    mode: "original_refs_retry",
    title: `Revision ${rev}`,
    fullPrompt: "Retain the warm light on the hands.",
    inputImages: [],
    changedDimensions: [],
    createdAt: date,
    ...overrides,
  };
}

it("persists full prompts across SQLite reopen, protects ledger assets and purges rows with the session", async () => {
  const { root, client, assetId } = await fixture();
  const ledgerStore = createCreativeLedgerStore(new FileStore(client.database));
  const fullPrompt = "Keep realistic product texture and composition. ".repeat(
    110,
  );
  expect(fullPrompt.length).toBeGreaterThan(4_000);
  await ledgerStore.update(scope, (ledger) => {
    const task = startCreativeTask(ledger, date);
    task.activeBaselineRev = 1;
    task.originalRefs.push({
      index: 1,
      imageRef: `asset:${assetId}`,
      assetId,
      addedAt: date,
    });
    task.revisions.push(revision(1, "completed", { fullPrompt }));
    return true;
  });
  const trash = createTrashService(client);
  await expect(trash.deleteAsset(assetId)).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(client.database.rows("asset_references")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        asset_id: assetId,
        reference_type: "agent_store",
      }),
    ]),
  );
  closeSqlite(root);
  const reopenedStore = new FileStore(new FileDatabase(root));
  const restored = await createCreativeLedgerStore(reopenedStore).update(
    scope,
    () => false,
  );
  expect(activeCreativeTask(restored)?.revisions[0]?.fullPrompt).toBe(
    fullPrompt,
  );
  const reopened = createLocalClient({
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 3001,
  });
  await createTrashService(reopened).delete(
    "chat_sessions",
    scope.sessionId,
    true,
  );
  expect(await reopenedStore.get(namespace, "v1")).toBeNull();
  expect(
    reopened.database
      .rows("asset_references")
      .filter((row) => row.reference_type === "agent_store"),
  ).toEqual([]);
});

it("serializes updates across harness instances sharing a thread", async () => {
  const backing = new InMemoryStore();
  const updates = Array.from({ length: 12 }, (_, index) =>
    createCreativeLedgerStore(backing).update(scope, async (ledger) => {
      const task =
        activeCreativeTask(ledger) ?? startCreativeTask(ledger, date);
      const rev = (task.revisions.at(-1)?.rev ?? 0) + 1;
      await Promise.resolve();
      task.revisions.push(revision(rev, "completed", { title: String(index) }));
      return true;
    }),
  );
  await Promise.all(updates);
  const result = await createCreativeLedgerStore(backing).update(
    scope,
    () => false,
  );
  expect(activeCreativeTask(result)?.revisions.map(({ rev }) => rev)).toEqual(
    Array.from({ length: 12 }, (_, index) => index + 1),
  );
});

it("reconciles only matching session jobs and leaves newer baseline and running jobs intact", async () => {
  const { client, project, canvas, assetId } = await fixture();
  await client.database.transaction((state) => {
    insertRecord(state, "chat_sessions", {
      id: "foreign",
      canvas_id: canvas.id,
      thread_id: "foreign-thread",
    });
    for (const [id, status, sessionId, jobType] of [
      ["done", "succeeded", scope.sessionId, "image_generation"],
      ["newer", "succeeded", scope.sessionId, "image_generation"],
      ["failed", "failed", scope.sessionId, "image_generation"],
      ["canceled", "canceled", scope.sessionId, "image_generation"],
      ["running", "running", scope.sessionId, "image_generation"],
      ["foreign-job", "succeeded", "foreign", "image_generation"],
      ["video", "succeeded", scope.sessionId, "video_generation"],
    ]) {
      insertRecord(state, "background_jobs", {
        id,
        status,
        session_id: sessionId,
        job_type: jobType,
        queue_name: "media",
        workspace_id: LOCAL_WORKSPACE_ID,
        project_id: project.id,
        canvas_id: canvas.id,
        created_by: LOCAL_USER_ID,
        result: {
          asset_id: assetId,
          width: id === "newer" ? 0 : 860,
          height: 640,
        },
        error_message: "terminal",
        error_code: "test_error",
        completed_at: date,
        canceled_at: date,
        failed_at: date,
      });
    }
  });
  const store = createCreativeLedgerStore();
  const ledger = await store.update(scope, async (value) => {
    const task = startCreativeTask(value, date);
    const now = new Date().toISOString();
    const expired = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    task.revisions.push(
      revision(1, "pending", { jobId: "done" }),
      revision(2, "completed"),
      revision(3, "pending", { jobId: "newer" }),
      revision(4, "pending", { jobId: "failed" }),
      revision(5, "pending", { jobId: "canceled" }),
      revision(6, "pending", { jobId: "running" }),
      revision(7, "pending", { jobId: "foreign-job", createdAt: now }),
      revision(8, "pending", { jobId: "video", createdAt: now }),
      revision(9, "pending", { jobId: "expired", createdAt: expired }),
      revision(10, "pending", { jobId: "recent", createdAt: now }),
    );
    task.activeBaselineRev = 2;
    expect(
      await reconcilePendingLedgerRevisions(value, client, "foreign"),
    ).toBe(false);
    return reconcilePendingLedgerRevisions(value, client, scope.sessionId);
  });
  const task = activeCreativeTask(ledger);
  expect(task?.activeBaselineRev).toBe(3);
  expect(task?.revisions.map(({ status }) => status)).toEqual([
    "completed",
    "completed",
    "completed",
    "failed",
    "failed",
    "pending",
    "pending",
    "pending",
    "failed",
    "pending",
  ]);
  expect(task?.revisions[0]).toMatchObject({
    outputImageRef: `asset:${assetId}`,
    assetId,
    width: 860,
    height: 640,
    completedAt: date,
  });
  expect(task?.revisions[3]).toMatchObject({
    errorCode: "test_error",
    error: "terminal",
  });
  expect(task?.revisions[2]).toMatchObject({
    assetId,
    outputImageRef: `asset:${assetId}`,
    height: 640,
    width: undefined,
  });
  expect(task?.revisions[8]).toMatchObject({
    status: "failed",
    errorCode: "job_missing",
    completedAt: expect.any(String),
  });
});

it("renders full baseline and rollback prompts, limits timeline and supports edited constraints", async () => {
  const ledger = await createCreativeLedgerStore().update(scope, (value) => {
    const task = startCreativeTask(value, date);
    for (let rev = 1; rev <= 10; rev++) {
      task.revisions.push(
        revision(rev, "completed", {
          fullPrompt: `START${rev} ${"a".repeat(2600)} END${rev}`,
        }),
      );
    }
    task.activeBaselineRev = 10;
    const last = task.revisions[9];
    if (!last) throw new Error("Missing test revision");
    updateLockedConstraints(task, last, "保留手部暖光。模特不戴眼镜。");
    expect(task.lockedConstraints.filter(({ active }) => active)).toHaveLength(
      2,
    );
    updateLockedConstraints(task, last, "取消手部暖光");
    expect(task.lockedConstraints.filter(({ active }) => active)).toHaveLength(
      1,
    );
    return true;
  });
  const task = activeCreativeTask(ledger);
  if (!task) throw new Error("Missing task");
  expect(requestedRollback("回到第 2 版", task)).toBe(2);
  expect(requestedRollback("use rev 3", task)).toBe(3);
  expect(requestedRollback("最初那版", task)).toBe(1);
  expect(requestedRollback("上一版", task)).toBe(10);
  expect(requestedRollback("基于上一版微调", task)).toBe(10);
  for (const instruction of ["回到上一版", "恢复到上一版", "撤回到上一版"])
    expect(requestedRollback(instruction, task)).toBe(9);
  const xml = formatActiveCreativeTaskXml(task, 2, 20_000);
  expect(xml).not.toContain("<avoid_regressions>");
  expect(xml).toContain('earlier_count="2"');
  expect(xml.match(/^- rev /gm)).toHaveLength(8);
  expect(xml).toContain(
    `<rollback_target_full_prompt rev="2">\n${task.revisions[1]?.fullPrompt}`,
  );
  expect(xml).toContain(task.revisions[9]?.fullPrompt);
  const tight = formatActiveCreativeTaskXml(task, 2, 1000);
  expect(tight).toContain("START2");
  expect(tight).toContain("END2");
  expect(tight).toContain("prompt shortened for context");
  const sameBaseline = formatActiveCreativeTaskXml(task, 10, 3200);
  expect(sameBaseline).toContain(task.revisions[9]?.fullPrompt);
  expect(sameBaseline).not.toContain("<rollback_target_full_prompt");
  expect(sameBaseline).not.toContain("prompt shortened for context");
});

it("recalls up to five distinct issues from the last three revisions with critic issues", async () => {
  const visibleStart = '边缘 <断裂> & 有"白边"';
  const longIssue = visibleStart + "😀".repeat(120 - visibleStart.length);
  const ledger = await createCreativeLedgerStore().update(scope, (value) => {
    const task = startCreativeTask(value, date);
    for (const [index, objectiveIssues] of [
      ["已超过最近三轮的旧问题"],
      ["主体比例变形", "背景纹理溢出", "阴影过重"],
      ["边缘有重影", "顶盖光斑"],
      [],
      ["顶盖光斑", `${longIssue}尾部应截断`],
      [],
    ].entries()) {
      task.revisions.push(
        revision(index + 1, "completed", {
          criticReport: {
            status: "completed",
            objectiveIssues,
            passedChecks: ["主体清晰"],
            suggestedTweaks: ["柔化阴影"],
            createdAt: date,
          },
        }),
      );
    }
    return true;
  });
  const task = activeCreativeTask(ledger);
  if (!task) throw new Error("Missing task");
  const xml = formatActiveCreativeTaskXml(task, undefined, 8000);
  const escapedIssue = `边缘 &lt;断裂&gt; &amp; 有&quot;白边&quot;${"😀".repeat(120 - visibleStart.length)}`;
  expect(xml).toContain(
    [
      "</revision_timeline>",
      "<avoid_regressions>",
      '<avoid source_rev="5">顶盖光斑</avoid>',
      `<avoid source_rev="5">${escapedIssue}</avoid>`,
      '<avoid source_rev="3">边缘有重影</avoid>',
      '<avoid source_rev="2">主体比例变形</avoid>',
      '<avoid source_rev="2">背景纹理溢出</avoid>',
      "</avoid_regressions>",
    ].join("\n"),
  );
  const cleared = task.revisions[1]?.criticReport;
  if (!cleared) throw new Error("Missing critic report");
  cleared.objectiveIssues = ["主体比例变形"];
  const underLimit = formatActiveCreativeTaskXml(task, undefined, 8000);
  expect(underLimit.match(/<avoid source_rev=/g)).toHaveLength(4);
  expect(underLimit).not.toContain("已超过最近三轮的旧问题");
});

it("keeps explicit user locks ahead of later prompt qualifiers", async () => {
  const ledger = await createCreativeLedgerStore().update(scope, (value) => {
    const task = startCreativeTask(value, date);
    const qualifiers = (prefix: string) =>
      Array.from(
        { length: 16 },
        (_, index) => `Keep ${prefix} detail ${index}.`,
      ).join(" ");
    recordCreativeRevision(
      task,
      revision(1, "completed", { fullPrompt: qualifiers("first") }),
      [],
      "保留手部暖光。模特不戴眼镜。",
    );
    recordCreativeRevision(
      task,
      revision(2, "completed", { fullPrompt: qualifiers("second") }),
      [],
      "换一下背景。",
    );
    return true;
  });
  const task = activeCreativeTask(ledger);
  if (!task) throw new Error("Missing creative task");
  const active = task.lockedConstraints.filter(({ active }) => active);
  expect(active).toHaveLength(12);
  expect(active.slice(-2)).toMatchObject([
    { label: "保留手部暖光", source: "user", sourceRev: 1 },
    { label: "模特不戴眼镜", source: "user", sourceRev: 1 },
  ]);
  const xml = formatActiveCreativeTaskXml(task, undefined, 8000);
  expect(xml).toContain("保留手部暖光</constraint>");
  expect(xml).toContain("模特不戴眼镜</constraint>");
});

it("replaces originalRefs, reindexes primary, preserves cached metadata, and deactivates stale prompt constraints", async () => {
  const ledger = await createCreativeLedgerStore().update(scope, (value) => {
    const task = startCreativeTask(value, date);
    task.originalRefs = [
      {
        imageRef: "asset:a",
        index: 1,
        role: "primary",
        name: "a.png",
        width: 1000,
        height: 1500,
        addedAt: date,
      },
      { imageRef: "asset:b", index: 2, role: "reference", addedAt: date },
      { imageRef: "asset:c", index: 3, role: "reference", addedAt: date },
    ];
    task.lockedConstraints = [
      {
        id: "user",
        label: "保留主体",
        keywords: ["主体"],
        sourceRev: 1,
        lockedAt: date,
        active: true,
        source: "user",
      },
      {
        id: "prompt",
        label: "Keep pop art",
        keywords: ["pop art"],
        sourceRev: 1,
        lockedAt: date,
        active: true,
        source: "prompt",
      },
    ];
    recordCreativeRevision(
      task,
      revision(2, "completed"),
      [
        { imageRef: "asset:c", addedAt: date },
        { imageRef: "asset:a", addedAt: date },
      ],
      "去掉图2",
      { replaceOriginalRefs: true },
    );
    return true;
  });
  const task = activeCreativeTask(ledger);
  expect(task?.originalRefs).toMatchObject([
    { imageRef: "asset:c", index: 1, role: "primary" },
    {
      imageRef: "asset:a",
      index: 2,
      role: "reference",
      name: "a.png",
      width: 1000,
      height: 1500,
      addedAt: date,
    },
  ]);
  expect(task?.lockedConstraints).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "user", active: true }),
      expect.objectContaining({ id: "prompt", active: false }),
    ]),
  );
});

it("suppresses baseline prompt, constraints and avoid_regressions in fork_new_direction mode while keeping original_refs for lookup", async () => {
  const ledger = await createCreativeLedgerStore().update(scope, (value) => {
    const task = startCreativeTask(value, date);
    task.originalRefs.push({
      imageRef: "asset:a",
      index: 1,
      role: "primary",
      addedAt: date,
    });
    task.revisions.push(
      revision(1, "completed", {
        criticReport: {
          status: "completed",
          passedChecks: [],
          objectiveIssues: ["旧问题"],
          suggestedTweaks: [],
          createdAt: date,
        },
      }),
    );
    task.activeBaselineRev = 1;
    task.lockedConstraints = [
      {
        id: "user",
        label: "保留主体",
        keywords: ["主体"],
        sourceRev: 1,
        lockedAt: date,
        active: true,
        source: "user",
      },
      {
        id: "prompt",
        label: "Keep pop art",
        keywords: ["pop art"],
        sourceRev: 1,
        lockedAt: date,
        active: true,
        source: "prompt",
      },
    ];
    return true;
  });
  const task = activeCreativeTask(ledger);
  if (!task) throw new Error("Missing task");
  const fork = formatActiveCreativeTaskXml(
    task,
    undefined,
    8000,
    "fork_new_direction",
  );
  expect(fork).toContain("<original_refs");
  expect(fork).not.toContain("<baseline_full_prompt");
  expect(fork).not.toContain("<avoid_regressions>");
  expect(fork).not.toContain("保留主体</constraint>");
  expect(fork).not.toContain("Keep pop art</constraint>");
  const continued = formatActiveCreativeTaskXml(task, undefined, 8000);
  expect(continued).toContain("保留主体</constraint>");
  expect(continued).not.toContain("Keep pop art</constraint>");
});

it("caps revisions while preserving the baseline and a pending job", async () => {
  const store = createCreativeLedgerStore();
  await store.update(scope, (ledger) => {
    const task = startCreativeTask(ledger, date);
    recordCreativeRevision(task, revision(1, "completed"), [], "");
    recordCreativeRevision(task, revision(2, "pending"), [], "");
    for (let rev = 3; rev <= 36; rev++) {
      recordCreativeRevision(task, revision(rev, "failed"), [], "");
    }
    return true;
  });
  const task = activeCreativeTask(await store.update(scope, () => false));
  expect(task?.activeBaselineRev).toBe(1);
  expect(task?.revisions.map(({ rev }) => rev)).toEqual([
    1,
    2,
    ...Array.from({ length: 28 }, (_, index) => index + 9),
  ]);
});

it("caps stored tasks by recency and keeps the newest active task", async () => {
  const store = createCreativeLedgerStore();
  await store.update(scope, (ledger) => {
    const first = startCreativeTask(ledger, new Date(1).toISOString());
    first.updatedAt = new Date(99).toISOString();
    for (let index = 2; index <= 6; index++) {
      startCreativeTask(ledger, new Date(index).toISOString());
    }
    return true;
  });
  const ledger = await store.update(scope, () => false);
  expect(ledger.tasks.map(({ createdAt }) => Date.parse(createdAt))).toEqual([
    1, 3, 4, 5, 6,
  ]);
  expect(ledger.activeTaskId).toBe(ledger.tasks.at(-1)?.taskId);
});
