import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ImageAttachment, LOCAL_WORKSPACE_ID } from "@zora/shared";
import type { ServerEnv } from "../../config/env.js";
import type { LocalClient } from "../../database/user.js";
import { readImageToolAsset } from "../../features/jobs/image-erase.js";
import { downloadImageBuffer } from "../../generation/utils.js";
import { detectImageMimeType } from "../../lib/file-validation.js";

export async function prepareRunnerAttachments(
  attachments: readonly ImageAttachment[],
  env: ServerEnv,
  signal: AbortSignal,
  owner?: { client: LocalClient; userId: string },
) {
  const directory = attachments.length
    ? await mkdtemp(join(tmpdir(), "zora-agent-"))
    : undefined;
  const cleanup = async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  };
  try {
    const files = [];
    if (directory) {
      for (const [index, attachment] of attachments.entries()) {
        signal.throwIfAborted();
        const maxBytes = 25 * 1024 * 1024;
        if (
          attachment.url.startsWith("data:") &&
          attachment.url.length > Math.ceil(maxBytes / 3) * 4 + 64
        ) {
          throw new Error("Agent image attachment exceeds the size limit.");
        }
        const bytes = attachment.url.startsWith("data:")
          ? await downloadImageBuffer(
              attachment.url,
              "Invalid image attachment",
              signal,
            )
          : owner
            ? await readImageToolAsset(owner.client, env, attachment.assetId, {
                userId: owner.userId,
                workspaceId: LOCAL_WORKSPACE_ID,
              })
            : undefined;
        if (!bytes || bytes.length > maxBytes)
          throw new Error(
            "Agent image attachment is unavailable or too large.",
          );
        const mimeType = await detectImageMimeType(bytes);
        if (!mimeType) throw new Error("Invalid agent image attachment.");
        const path = join(directory, `${index}.${mimeType.split("/")[1]}`);
        await writeFile(path, bytes, { mode: 0o600, flag: "wx", signal });
        files.push({
          assetId: attachment.assetId,
          path,
          mimeType,
          ...(attachment.name ? { name: attachment.name } : {}),
        });
      }
    }
    return { files, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
