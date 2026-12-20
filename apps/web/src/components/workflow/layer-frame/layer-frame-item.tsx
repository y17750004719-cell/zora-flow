import { assetPreviewUrl } from "@/lib/local-media-url";
import type { LayerFrameItem } from "@zora/shared";

export function layerStyle(
  layer: LayerFrameItem,
  width: number,
  height: number,
) {
  return {
    left: `${(layer.x / width) * 100}%`,
    top: `${(layer.y / height) * 100}%`,
    width: `${(layer.width / width) * 100}%`,
    height: `${(layer.height / height) * 100}%`,
  };
}

export function LayerFrameItemImage({ layer }: { layer: LayerFrameItem }) {
  return (
    <img
      draggable={false}
      className="pointer-events-none h-full w-full"
      alt=""
      src={assetPreviewUrl(layer.assetId, 768)}
    />
  );
}
