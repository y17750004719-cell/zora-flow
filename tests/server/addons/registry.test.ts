import { defineProviderPlugins } from "@zora/addon-sdk";
import { expect, it } from "vitest";

function addon(id: string, protocol: string, nodeType: string) {
  return {
    manifest: {
      id,
      displayName: id,
      version: "1.0.0",
      apiVersion: 1 as const,
      extensions: ["provider"] as const,
    },
    connections: [
      {
        providerId: id,
        connectionId: `${id}-connection`,
        protocol,
        baseUrl: "https://example.test",
        capabilities: ["workflow"] as const,
      },
    ],
    protocols: [
      { protocol, requiresModels: false, capabilities: ["workflow"] as const },
    ],
    nodes: [{ type: nodeType }],
    ownsConnection: () => false,
  };
}

it("rejects provider protocol collisions", () => {
  expect(() =>
    defineProviderPlugins([
      addon("first", "shared-protocol", "first-node"),
      addon("second", "shared-protocol", "second-node"),
    ]),
  ).toThrow(/Duplicate provider protocol/);
});

it("rejects canvas node type collisions", () => {
  expect(() =>
    defineProviderPlugins([
      addon("first", "first-protocol", "shared-node"),
      addon("second", "second-protocol", "shared-node"),
    ]),
  ).toThrow(/Duplicate canvas node type/);
});
