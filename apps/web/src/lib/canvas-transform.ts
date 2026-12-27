export type CanvasImageItem = {
  kind: "canvas-image";
  id: string;
  nodeId?: string;
  name: string;
  thumbnailUrl: string;
  assetId: string;
  url: string;
  mimeType: string;
};

export type CanvasSelectedElement = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  fileId?: string;
  dataUrl?: string;
  name?: string;
  mimeType?: string;
  storageUrl?: string;
};
