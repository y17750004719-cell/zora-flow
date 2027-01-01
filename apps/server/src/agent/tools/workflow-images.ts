import {
  isLayerFrameCompositeFresh,
  workflowCanvasContentSchema,
} from "@zora/shared";
import type { CatalogImage } from "./image-catalog.js";

export function workflowImages(
  content: unknown,
  updatedAt: string,
): CatalogImage[] {
  const parsed = workflowCanvasContentSchema.safeParse(content);
  if (!parsed.success) throw new Error("Workflow canvas content is invalid.");
  const images: CatalogImage[] = [];
  for (const node of parsed.data.nodes) {
    const source = node.data.outputs?.find(
      (output) => output.assetId === node.data.assetId,
    );
    const candidates =
      (node.type === "image-input" ||
        (node.type === "layer-frame" &&
          isLayerFrameCompositeFresh(node.data))) &&
      node.data.assetId
        ? [
            {
              assetId: node.data.assetId,
              createdAt: source?.createdAt ?? updatedAt,
              width: source?.width ?? node.data.canvasWidth ?? node.width,
              height: source?.height ?? node.data.canvasHeight ?? node.height,
            },
          ]
        : node.type === "open-pencil" && node.data.previewAssetId
          ? [
              {
                assetId: node.data.previewAssetId,
                createdAt: updatedAt,
                width: node.width,
                height: node.height,
              },
            ]
          : node.type === "image-generator"
            ? [...(node.data.outputs ?? [])].sort(
                (a, b) =>
                  Number(b.id === node.data.currentOutputId) -
                  Number(a.id === node.data.currentOutputId),
              )
            : [];
    for (const output of candidates)
      images.push({
        imageRef: `asset:${output.assetId}`,
        assetId: output.assetId,
        source: "canvas",
        name: node.data.fileName ?? node.data.label,
        description: node.data.prompt ?? "",
        createdAt: output.createdAt,
        ...(output.width ? { width: output.width } : {}),
        ...(output.height ? { height: output.height } : {}),
      });
  }
  return [
    ...new Map(
      images.reverse().map((image) => [image.assetId, image]),
    ).values(),
  ];
}
