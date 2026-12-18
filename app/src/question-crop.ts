export type Crop = { left: number; top: number; right: number; bottom: number };
export type CropPoint = { x: number; y: number };
export type CropDrag = "new" | "move" | "nw" | "ne" | "sw" | "se";

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const MIN_CROP = .03;

export function adjustCrop(initial: Crop | null, start: CropPoint, end: CropPoint, drag: CropDrag): Crop | null {
  const x = clamp(end.x, 0, 1);
  const y = clamp(end.y, 0, 1);
  if (drag === "new" || !initial) {
    if (Math.abs(x - start.x) < MIN_CROP || Math.abs(y - start.y) < MIN_CROP) return initial;
    return { left: Math.min(start.x, x), top: Math.min(start.y, y), right: Math.max(start.x, x), bottom: Math.max(start.y, y) };
  }
  const { left, top, right, bottom } = initial;
  const dx = x - start.x;
  const dy = y - start.y;
  if (drag === "move") {
    const shiftX = clamp(dx, -left, 1 - right);
    const shiftY = clamp(dy, -top, 1 - bottom);
    return { left: left + shiftX, top: top + shiftY, right: right + shiftX, bottom: bottom + shiftY };
  }
  return {
    left: drag.endsWith("w") ? clamp(left + dx, 0, right - MIN_CROP) : left,
    top: drag.startsWith("n") ? clamp(top + dy, 0, bottom - MIN_CROP) : top,
    right: drag.endsWith("e") ? clamp(right + dx, left + MIN_CROP, 1) : right,
    bottom: drag.startsWith("s") ? clamp(bottom + dy, top + MIN_CROP, 1) : bottom,
  };
}

export function cropPixels(crop: Crop, width: number, height: number) {
  const x = Math.min(width - 1, Math.round(crop.left * width));
  const y = Math.min(height - 1, Math.round(crop.top * height));
  return { x, y, width: Math.max(1, Math.round(crop.right * width) - x), height: Math.max(1, Math.round(crop.bottom * height) - y) };
}

export async function cropQuestionImage(photo: HTMLImageElement, crop: Crop | null, original: File): Promise<File> {
  if (!crop) return original;
  if (!photo.complete || !photo.naturalWidth || !photo.naturalHeight) throw new Error("图片还未加载完成");
  const pixels = cropPixels(crop, photo.naturalWidth, photo.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const drawing = canvas.getContext("2d");
  if (!drawing) throw new Error("无法准备题目选区");
  // Preview and canvas share the same decoded image, including its camera orientation.
  drawing.drawImage(photo, pixels.x, pixels.y, pixels.width, pixels.height, 0, 0, pixels.width, pixels.height);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    (result) => result ? resolve(result) : reject(new Error("无法生成题目选区")), "image/png",
  ));
  return new File([blob], "question-selection.png", { type: "image/png" });
}
