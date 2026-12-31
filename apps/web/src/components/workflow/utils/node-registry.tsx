"use client";

import type { NodeTypes } from "@xyflow/react";
import { LayerFrameNode } from "../layer-frame/layer-frame-node";
import { MidjourneyNode } from "../midjourney/midjourney-node";
import { GenerationNode } from "../nodes/generation-node";
import { ImageInputNode } from "../nodes/image-input-node";
import { ImagePreviewNode } from "../nodes/image-preview-node";
import { PhotoCraftNode } from "../nodes/photocraft-node";
import { SelectedGenerationComposer } from "../nodes/selected-generation-composer";
import { TextNode } from "../nodes/text-node";
import { UnknownWorkflowNode, addonNodeTypes } from "./addon-node-adapters";

import { OpenPencilNode } from "../nodes/open-pencil-node";

const knownNodeTypes: NodeTypes = {
  ...addonNodeTypes,
  "open-pencil": OpenPencilNode,
  photocraft: PhotoCraftNode,
  "midjourney-generator": MidjourneyNode,
  "midjourney-result": MidjourneyNode,
  "image-input": ImageInputNode,
  "layer-frame": LayerFrameNode,
  "image-generator": GenerationNode,
  "video-generator": GenerationNode,
  "image-preview": ImagePreviewNode,
  text: TextNode,
};

export const nodeTypes: NodeTypes = new Proxy(knownNodeTypes, {
  get(target, property, receiver) {
    if (typeof property !== "string")
      return Reflect.get(target, property, receiver);
    return Reflect.get(target, property, receiver) ?? UnknownWorkflowNode;
  },
});

export { SelectedGenerationComposer };
