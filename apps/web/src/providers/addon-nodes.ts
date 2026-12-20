import type { NodeDescriptor } from "@zora/addon-sdk";
import {
  discoveredNodes,
  discoveredProviderAddons,
  useDiscoveredCanvasContexts,
} from "./generated-addons";

const types = new Set([
  "midjourney-generator",
  "midjourney-result",
  "image-input",
  "image-generator",
  "video-generator",
  "image-preview",
  "layer-frame",
  "text",
]);
for (const node of discoveredNodes) {
  if (types.has(node.type))
    throw new Error(`Duplicate canvas node type: ${node.type}`);
  types.add(node.type);
  if (node.descriptor && node.descriptor.type !== node.type)
    throw new Error(`Mismatched canvas node descriptor: ${node.type}`);
  const provider = discoveredProviderAddons.find(
    (item) => item.manifest.id === node.manifest.id,
  );
  const providerNodes = (
    provider as { nodes?: readonly NodeDescriptor[] } | undefined
  )?.nodes;
  if (
    node.descriptor &&
    !providerNodes?.some((descriptor) => descriptor.type === node.type)
  )
    throw new Error(`Missing provider node descriptor: ${node.type}`);
}
for (const provider of discoveredProviderAddons) {
  const declaresNode = (
    provider.manifest.extensions as readonly string[]
  ).includes("node");
  if (
    declaresNode !==
    discoveredNodes.some((node) => node.manifest.id === provider.manifest.id)
  )
    throw new Error(`Invalid node export: ${provider.manifest.id}`);
}
export const addonNodes = discoveredNodes;
export { useDiscoveredCanvasContexts };
export const nodeDescriptors: readonly NodeDescriptor[] = [
  { type: "image-input", produces: "image", maxInputs: 0 },
  {
    type: "image-generator",
    jobType: "image_generation",
    produces: "image",
    maxInputs: 14,
  },
  {
    type: "video-generator",
    jobType: "video_generation",
    produces: "video",
    maxInputs: 2,
  },
  ...["midjourney-generator", "midjourney-result"].map(
    (type): NodeDescriptor => ({
      type,
      produces: "image",
      jobType: "midjourney_generation",
      pendingField: "mjRunKey",
      idempotencyField: "mjRunKey",
      maxInputs: type === "midjourney-generator" ? 5 : 1,
    }),
  ),
  { type: "layer-frame", produces: "image", maxInputs: 0 },
  { type: "image-preview", produces: "none", maxInputs: 1 },
  ...addonNodes.flatMap((node) => (node.descriptor ? [node.descriptor] : [])),
];
export const getNodeDescriptor = (type: string) =>
  nodeDescriptors.find((descriptor) => descriptor.type === type);
export const getAddonNode = (type: string) =>
  addonNodes.find((node) => node.type === type);
export const getAddonNodeByJobType = (jobType: string) =>
  addonNodes.find((node) => node.descriptor?.jobType === jobType);
