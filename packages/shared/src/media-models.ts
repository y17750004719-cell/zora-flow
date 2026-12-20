import type { ModelInfo } from "@zora/addon-sdk";

export interface ImageModelInfo extends ModelInfo {
  provider: string;
}

export interface VideoPriceRate {
  /** Zora's resolution value sent through the public generation API. */
  resolution: "720p" | "1080p";
  /** Provider-native label shown to users, for example 768P or 2K. */
  displayResolution: string;
  providerPointsPerSecond: number;
  cnyPerSecond: {
    min: number;
    max: number;
  };
}

export interface VideoPricingInfo {
  currency: "CNY";
  billingUnit: "generated_second";
  providerPointsName: string;
  evidenceDate: string;
  rates: readonly VideoPriceRate[];
}

/** Extended model info with video-specific capabilities metadata. */
export interface VideoModelInfo
  extends Omit<ModelInfo, "imageCapabilities" | "capabilityModel"> {
  provider: string;
  addonId?: string;
  rules?: unknown;
  capabilities?: {
    textToVideo: boolean;
    imageToVideo: boolean;
    videoToVideo: boolean;
    audio: boolean;
    audioToggle?: boolean;
  };
  limits?: {
    maxDuration: number;
    allowedDurations?: number[];
    defaultDuration?: number;
    durationMode?: "auto";
    allowedResolutions?: string[];
    allowedAspectRatios?: string[];
    maxResolution: "480p" | "720p" | "1080p" | "2160p";
    maxInputImages: number;
  };
  /** Verified provider pricing, separate from Zora's own credit balance. */
  pricing?: VideoPricingInfo;
}
