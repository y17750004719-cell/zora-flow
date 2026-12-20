import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { prepareVideoRequest } from "@zora/addon-zhenzhen/web/video-options";
import {
  type VideoSettingsValue,
  ZhenzhenVideoSettings,
} from "@zora/addon-zhenzhen/web/video-settings";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

afterEach(cleanup);
const model = "ZHENZHEN/z-video:MiniMax-H3";
function Editor() {
  const [value, setValue] = useState<VideoSettingsValue>({
    providerOptions: {
      zhenzhen: { content: [{ type: "text", text: "scene" }] },
    },
  });
  const [valid, setValid] = useState(true);
  return (
    <>
      <ZhenzhenVideoSettings
        model={model}
        value={value}
        onChange={(patch) =>
          setValue((previous) => ({ ...previous, ...patch }))
        }
        onValidityChange={setValid}
      />
      <button type="button" disabled={!valid}>
        Generate
      </button>
      <output>{JSON.stringify(value)}</output>
    </>
  );
}
describe("provider video editor", () => {
  it("aggregates invalid JSON fields and replaces previous valid options", () => {
    render(<Editor />);
    const content = screen.getByLabelText(/多模态内容/);
    const audio = screen.getByLabelText(/声音控制/);
    fireEvent.change(content, { target: { value: "[" } });
    fireEvent.change(audio, { target: { value: "{" } });
    expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
    expect(screen.getByRole("status").textContent).toContain('"content":null');
    fireEvent.change(content, {
      target: { value: '[{"type":"text","text":"fixed"}]' },
    });
    expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
    fireEvent.change(audio, { target: { value: '{"mode":"native"}' } });
    expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
  });
  it("blocks an invalid stored editor value at the execution boundary", () => {
    expect(() =>
      prepareVideoRequest({
        model,
        prompt: "scene",
        providerOptions: { zhenzhen: { content: null } },
      }),
    ).toThrow();
  });
  it("marks H3 Max required output fields", () => {
    render(
      <ZhenzhenVideoSettings
        model="ZHENZHEN/z-video:hailuo-h3-max-t2v"
        value={{}}
        onChange={() => {}}
      />,
    );
    for (const label of [/时长（秒）/, /分辨率/, /宽高比/])
      expect(
        screen.getByLabelText(label).closest("label")?.textContent,
      ).toContain("*");
  });
});

describe("prepared follow-up workflows", () => {
  it("preserves draft region and requires an enabled final model", async () => {
    const { videoFollowUps } = await import(
      "@zora/addon-zhenzhen/web/video-options"
    );
    const final =
      "ZHENZHEN/z-video:seedance-2.5-global-standard-draft-to-video";
    const output = {
      sourceModel: "ZHENZHEN/z-video:seedance-2.5-global-standard-multi",
      providerOptions: { zhenzhen: { metadata: { draft: true } } },
      providerMetadata: { taskId: "draft-task" },
    };
    expect(videoFollowUps(output, [final])[0]?.params).toEqual({
      model: final,
      prompt: "",
      providerOptions: {
        zhenzhen: { metadata: { draft_task_id: "draft-task" } },
      },
    });
    expect(videoFollowUps(output, [])).toEqual([]);
    expect(videoFollowUps({ ...output, providerOptions: {} }, [final])).toEqual(
      [],
    );
  });
});
