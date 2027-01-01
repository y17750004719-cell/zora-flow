import { apiResponse, authHeaders } from "@/lib/server-api/client";
import {
  isValidSfntOrTtcHeader,
  systemFontsListResponseSchema,
} from "@zora/shared";

const recentKey = "zora:photocraft:recent-local-fonts:v1";
const autoKey = "zora:photocraft:auto-restore-fonts:v1";

export async function listLocalFonts(
  token: string,
  query = "",
  refresh = false,
) {
  const params = new URLSearchParams({ limit: "500", cjkOnly: "false" });
  if (query) params.set("q", query);
  if (refresh) params.set("refresh", "true");
  const response = await apiResponse(`/api/system-fonts?${params}`, {
    headers: authHeaders(token),
    cache: "no-store",
  });
  return systemFontsListResponseSchema.parse(await response.json()).families;
}

export async function readLocalFont(token: string, id: string) {
  const response = await apiResponse(
    `/api/system-fonts/${encodeURIComponent(id)}/file?mode=raw`,
    { headers: authHeaders(token), cache: "no-store" },
  );
  const bytes = await response.arrayBuffer();
  if (!isValidSfntOrTtcHeader(new Uint8Array(bytes)))
    throw new Error("字体文件格式无效，未发送给 PhotoCraft。");
  return bytes;
}

export function recentLocalFontIds() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    return Array.isArray(value)
      ? value
          .filter(
            (id): id is string =>
              typeof id === "string" && /^[a-f0-9]{20}$/.test(id),
          )
          .slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

export function rememberLocalFont(id: string) {
  try {
    localStorage.setItem(
      recentKey,
      JSON.stringify(
        [id, ...recentLocalFontIds().filter((item) => item !== id)].slice(0, 8),
      ),
    );
  } catch (error) {
    console.warn("本机字体已载入，但常用列表无法保存。", error);
  }
}

export function autoRestoreLocalFonts() {
  try {
    return localStorage.getItem(autoKey) === "true";
  } catch {
    return false;
  }
}

export function setAutoRestoreLocalFonts(enabled: boolean) {
  try {
    localStorage.setItem(autoKey, String(enabled));
  } catch (error) {
    console.warn("自动载入设置无法保存。", error);
  }
}
