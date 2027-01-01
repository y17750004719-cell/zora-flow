import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID } from "@zora/shared";
import sharp from "sharp";
import { expect, it } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { writePhotoCraftFillResult } from "../../../apps/server/src/features/editors/photocraft-fill-service.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";

it("authenticates, enqueues one exact-model job, rejects unsupported options, and serves only owned results", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "photocraft-fill-route-"));
  const env = loadServerEnv(
    {
      dataRoot,
      providerConnections: [
        {
          providerId: "change2pro",
          connectionId: "image-openai",
          protocol: "openai-image",
          models: ["gpt-image-2"],
          baseUrl: "http://127.0.0.1:9",
          apiKey: "synthetic",
          enabled: true,
          capabilities: ["image"],
        },
      ],
    },
    {},
  );
  const app = buildApp({
    env,
    auth: {
      authenticate: async ({ headers }) => {
        const accessToken = headers.authorization;
        if (
          accessToken !== "Bearer synthetic" &&
          accessToken !== "Bearer different"
        )
          return null;
        return {
          id: accessToken === "Bearer synthetic" ? LOCAL_USER_ID : randomUUID(),
          accessToken,
          email: "test@example.test",
          userMetadata: {},
        };
      },
    },
  });
  const path = "/api/editors/photocraft/fill";
  const png = await sharp({
    create: { width: 64, height: 32, channels: 4, background: "#fff" },
  })
    .png()
    .toBuffer();
  const input = {
    requestId: randomUUID(),
    prompt: "",
    binding: {
      connectionId: "change2pro/image-openai",
      modelId: "gpt-image-2",
    },
    snapshot: {
      fillToken: 7,
      hasDocument: true,
      documentId: "DocId(1)",
      revision: 2,
      crop: { x: 0, y: 0, width: 64, height: 32 },
    },
  };
  const submit = async (
    meta: unknown,
    bearer = "synthetic",
    references = 0,
  ) => {
    const form = new FormData();
    form.set("meta", JSON.stringify(meta));
    for (const key of ["image", "mask"])
      form.set(
        key,
        new Blob([new Uint8Array(png)], { type: "image/png" }),
        `${key}.png`,
      );
    for (let index = 0; index < references; index++)
      form.append(
        "reference",
        new Blob([new Uint8Array(png)], { type: "image/png" }),
        `ref-${index}.png`,
      );
    return app.inject({
      method: "POST",
      url: path,
      headers: { authorization: `Bearer ${bearer}` },
      payload: form,
    });
  };
  const db = createLocalClient(env);
  const getResult = (id: string, bearer = "synthetic") =>
    app.inject({
      method: "GET",
      url: `${path}/${id}/result`,
      headers: { authorization: `Bearer ${bearer}` },
    });
  try {
    expect((await submit(input, "unauthorized")).statusCode).toBe(401);
    const rejected = await submit({
      ...input,
      binding: { ...input.binding, modelId: "missing" },
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error.code).toBe("unsupported_option");
    const invalid = await submit({ ...input, resolution: "99k" });
    expect(invalid.json().error.code).toBe("unsupported_option");
    const tooManyReferences = await submit(input, "synthetic", 15);
    expect(tooManyReferences.statusCode).toBe(413);
    const response = await submit(input);
    expect(response.statusCode, response.body).toBe(201);
    const { jobId } = response.json();
    expect((await submit(input)).json()).toEqual({ jobId });
    expect((await submit({ ...input, prompt: "different" })).statusCode).toBe(
      409,
    );
    const { data: job } = await db
      .from("background_jobs")
      .select("*")
      .eq("id", jobId)
      .single();
    expect(job).toMatchObject({
      canvas_id: null,
      max_attempts: 1,
      status: "queued",
      payload: { model: "change2pro/image-openai:gpt-image-2" },
    });
    expect(await readdir(join(dataRoot, "photocraft-fill"))).toHaveLength(1);
    expect((await getResult(jobId)).statusCode).toBe(409);
    await writePhotoCraftFillResult(env, jobId, png);
    const { error } = await db
      .from("background_jobs")
      .update({ status: "succeeded" })
      .eq("id", jobId);
    expect(error).toBeNull();
    expect((await getResult(jobId, "different")).statusCode).toBe(404);
    const result = await getResult(jobId);
    expect(result.statusCode).toBe(200);
    expect(result.headers).toMatchObject({
      "cache-control": "no-store",
      "content-type": "image/png",
      "x-zora-fill-width": "64",
      "x-zora-fill-height": "32",
    });
    expect(result.rawPayload).toEqual(png);
  } finally {
    await app.close();
    closeSqlite(dataRoot);
    await rm(dataRoot, { recursive: true, force: true });
  }
});

it("creates a missing private result directory before writing", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "photocraft-fill-result-"));
  try {
    const env = loadServerEnv({ dataRoot }, {});
    const folder = join(dataRoot, "photocraft-fill");
    const jobId = randomUUID();
    const png = await sharp({
      create: { width: 2, height: 2, channels: 4, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    await expect(stat(folder)).rejects.toMatchObject({ code: "ENOENT" });
    await writePhotoCraftFillResult(env, jobId, png);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    expect(await readdir(folder)).toEqual([`result-${jobId}.png`]);
    expect(await readFile(join(folder, `result-${jobId}.png`))).toEqual(png);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});
