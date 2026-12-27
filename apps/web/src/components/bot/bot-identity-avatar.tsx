"use client";
import { AgentBotAvatar } from "@/components/agent-bot-avatar";
import { ZoraLogo } from "@/components/icons/zora-logo";
import { ZoraLogoAnimated } from "@/components/icons/zora-logo-animated";
import { useAuth } from "@/lib/auth-context";
import { type BotProfileResponse, botApi } from "@/lib/bot-api";
import { subscribeBotProfileChanges } from "@/lib/bot-profile-sync";
import { getServerBaseUrl } from "@/lib/env";
import {
  type AgentAvatarConfig,
  DEFAULT_AGENT_AVATAR_CONFIG,
} from "@zora/shared";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

export function BotIdentityAvatar({
  size,
  profile: supplied,
  working = false,
  ghostConfig,
  surfaceTheme,
  fallback = "logo",
  imageSize,
}: {
  size: number;
  fallback?: "logo" | "ghost";
  imageSize?: number;
  profile?: BotProfileResponse | null;
  working?: boolean;
  ghostConfig?: AgentAvatarConfig;
  surfaceTheme?: "light" | "dark";
}) {
  const { session } = useAuth();
  const token = session?.access_token;
  const [loaded, setLoaded] = useState<BotProfileResponse | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    if (!token || supplied) return;
    let active = true;
    const load = () => {
      void botApi
        .profile(token)
        .then((value) => {
          if (active) setLoaded(value);
        })
        .catch(() => {
          if (active) setLoaded(null);
        });
    };
    load();
    const unsubscribe = subscribeBotProfileChanges(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [token, supplied]);
  const profile = supplied ?? loaded;
  const avatarUrl =
    profile?.profile.avatarMode === "custom" ? profile.avatarUrl : null;
  useEffect(() => {
    setImage(null);
    if (!token || !avatarUrl) return;
    let active = true;
    let objectUrl: string | undefined;
    const controller = new AbortController();
    void fetch(`${getServerBaseUrl()}${avatarUrl}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error("头像读取失败");
        return response.blob();
      })
      .then((blob) => {
        if (active) {
          objectUrl = URL.createObjectURL(blob);
          setImage(objectUrl);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, avatarUrl]);
  if (image)
    return (
      <img
        src={image}
        alt=""
        width={imageSize ?? size}
        height={imageSize ?? size}
        className={
          imageSize ? "rounded-xl object-cover" : "rounded-full object-cover"
        }
        style={{ width: imageSize ?? size, height: imageSize ?? size }}
        onError={() => setImage(null)}
      />
    );
  if (fallback === "logo") {
    return (
      <span
        className="inline-flex text-foreground/75"
        style={{ width: size, height: size }}
      >
        {working ? (
          <ZoraLogoAnimated className="size-full" />
        ) : (
          <ZoraLogo className="size-full" />
        )}
      </span>
    );
  }
  return (
    <AgentBotAvatar
      config={
        ghostConfig ??
        profile?.profile.ghostAvatar ??
        DEFAULT_AGENT_AVATAR_CONFIG
      }
      size={size}
      state={working ? "working" : "default"}
      interactive={false}
      decorative
      surfaceTheme={
        surfaceTheme ?? (resolvedTheme === "dark" ? "dark" : "light")
      }
    />
  );
}
