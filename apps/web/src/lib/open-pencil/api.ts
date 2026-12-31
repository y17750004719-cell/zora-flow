import { getServerBaseUrl } from "@/lib/env";
import { openPencilStatusResponseSchema } from "@zora/shared";

export async function fetchOpenPencilStatus(signal: AbortSignal) {
  const response = await fetch(
    `${getServerBaseUrl()}/api/editors/open-pencil/status`,
    {
      signal,
      cache: "no-store",
      credentials: "omit",
    },
  );
  if (!response.ok)
    throw new Error("无法查询 OpenPencil 状态，请检查 Zora 服务。");
  const status = openPencilStatusResponseSchema.parse(await response.json());
  if (status.available) {
    const url = status.url ? new URL(status.url) : null;
    if (
      !url ||
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      url.origin !== status.origin ||
      url.origin === window.location.origin ||
      url.username ||
      url.password
    ) {
      throw new Error("OpenPencil 未配置独立回环地址。");
    }
  }
  return status;
}
