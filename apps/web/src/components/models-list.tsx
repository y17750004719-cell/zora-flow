"use client";

import { type ModelRules, classifyConnectionModel } from "@zora/shared";
import { Image as ImageIcon, MessageSquare, Video } from "lucide-react";

const categories = ["chat", "image", "video"] as const;
const labels = {
  chat: "对话模型",
  image: "图像模型",
  video: "视频模型",
};
const icons = { chat: MessageSquare, image: ImageIcon, video: Video };

export function ModelsList({
  models,
  modelRules,
  classify,
}: {
  models: string[];
  modelRules?: ModelRules | undefined;
  classify?: (model: string) => "chat" | "image" | "video";
}) {
  const grouped = {
    chat: [] as string[],
    image: [] as string[],
    video: [] as string[],
  };
  for (const model of new Set(models))
    grouped[
      classify ? classify(model) : classifyConnectionModel(model, modelRules)
    ].push(model);

  if (models.length === 0) {
    return (
      <p className="py-2 text-sm text-muted-foreground">
        尚未配置模型。请拉取模型或在下方手动编辑。
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {categories.map((category) => {
        if (grouped[category].length === 0) return null;
        const Icon = icons[category];
        return (
          <div key={category} className="space-y-1.5">
            <h4 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              {labels[category]} ({grouped[category].length})
            </h4>
            <ul
              aria-label={labels[category]}
              className="list-disc space-y-1 pl-5"
            >
              {grouped[category].map((model) => (
                <li key={model} className="break-all text-sm text-foreground">
                  {model}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
