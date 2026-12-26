"use client";

import { getServerBaseUrl } from "@/lib/env";
import { useEffect, useRef, useState } from "react";
import {
  ProviderIcon,
  providerIconPath,
} from "../provider-accounts/provider-icon";

const iconCache = new Map<string, Promise<Blob | undefined>>();

export function AgentIcon({
  id,
  name,
  token,
}: { id: string; name: string; token: string }) {
  const [url, setUrl] = useState<string>();
  const [visible, setVisible] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setUrl(undefined);
    if (!visible || providerIconPath(id)) return;
    let active = true;
    let objectUrl: string | undefined;
    const key = `${token}:${id}`;
    let pending = iconCache.get(key);
    if (!pending) {
      pending = fetch(
        `${getServerBaseUrl()}/api/agent-registry/icons/${encodeURIComponent(id)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      )
        .then(async (response) => (response.ok ? response.blob() : undefined))
        .catch(() => undefined);
      iconCache.set(key, pending);
      const oldest = iconCache.keys().next().value;
      if (iconCache.size > 128 && oldest) iconCache.delete(oldest);
    }
    const request = pending;
    void request.then((blob) => {
      if (!blob && iconCache.get(key) === request) iconCache.delete(key);
      if (active && blob) {
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      }
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, token, visible]);
  return (
    <span
      ref={ref}
      className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-sm font-semibold"
      aria-hidden="true"
    >
      {providerIconPath(id) ? (
        <ProviderIcon id={id} />
      ) : url ? (
        <img
          src={url}
          alt=""
          className="size-6 object-contain"
          onError={() => setUrl(undefined)}
        />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}
