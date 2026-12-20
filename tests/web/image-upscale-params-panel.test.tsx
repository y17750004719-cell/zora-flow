import { ImageUpscaleParamsPanel } from "@/components/workflow/nodes/image-upscale-params-panel";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ImageActionParamsFormProps } from "@zora/addon-sdk";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

function Form(_props: ImageActionParamsFormProps) {
  return <input aria-label="参数" />;
}

it("keeps rigid anchor styles and ignores Escape during IME composition", () => {
  const onClose = vi.fn();
  const view = render(
    <ImageUpscaleParamsPanel
      left={240}
      top={480}
      label="RunningHub"
      paramsPanel={{ initialValues: {}, Form, validate: () => undefined }}
      loading={false}
      settingsOpen={false}
      submitting={false}
      onSettings={vi.fn()}
      onClose={onClose}
      onSubmit={vi.fn()}
    />,
  );
  const panel = screen.getByLabelText("高清参数面板");
  expect(panel.style.left).toBe("240px");
  expect(panel.style.top).toBe("480px");
  expect(panel.style.transform).toBe("translateX(-50%)");
  expect(panel.style.maxHeight).toBe("");

  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(panel, { key: "Escape", isComposing: false });
  expect(onClose).toHaveBeenCalledOnce();
  view.unmount();
});
