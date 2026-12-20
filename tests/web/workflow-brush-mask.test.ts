import { paintMask } from "@zora/addon-runninghub/brush-mask";
import { expect, it, vi } from "vitest";

it.each(["transparent-brush", "white-brush"] as const)(
  "paints the %s preset at the original size",
  (format) => {
    const brush = { width: 20, height: 30 } as HTMLCanvasElement;
    const commands: unknown[][] = [];
    const ctx = {
      canvas: { ...brush },
      fillStyle: "",
      getImageData: () => ({
        data: new Uint8ClampedArray([
          255,
          255,
          255,
          format === "transparent-brush" ? 0 : 255,
        ]),
      }),
      globalCompositeOperation: "source-over",
      fillRect(...args: number[]) {
        commands.push([this.globalCompositeOperation, this.fillStyle, ...args]);
      },
      drawImage(...args: unknown[]) {
        commands.push([this.globalCompositeOperation, ...args]);
      },
    };
    paintMask(ctx as unknown as CanvasRenderingContext2D, brush, format);
    expect(commands).toEqual(
      format === "transparent-brush"
        ? [
            ["source-over", "white", 0, 0, 20, 30],
            ["destination-out", brush, 0, 0],
          ]
        : [
            ["source-over", brush, 0, 0],
            ["source-in", "white", 0, 0, 20, 30],
            ["destination-over", "black", 0, 0, 20, 30],
          ],
    );
    expect(() =>
      paintMask(
        ctx as unknown as CanvasRenderingContext2D,
        { ...brush, height: 20 } as HTMLCanvasElement,
        format,
      ),
    ).toThrow("尺寸");
  },
);

it("converts RunningHub repaint selections to opaque white on opaque black", () => {
  const brush = { width: 3, height: 1 } as HTMLCanvasElement;
  const data = new Uint8ClampedArray([
    255, 0, 255, 255, 255, 0, 255, 127, 0, 0, 0, 0,
  ]);
  const imageData = { data };
  const context = {
    canvas: brush,
    drawImage: vi.fn(),
    getImageData: vi.fn(() => imageData),
    putImageData: vi.fn(),
  };
  paintMask(
    context as unknown as CanvasRenderingContext2D,
    brush,
    "binary-white-brush",
  );
  expect([...data]).toEqual([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
  expect(context.putImageData).toHaveBeenCalledWith(imageData, 0, 0);
});
