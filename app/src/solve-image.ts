export const jpegPrefix = "data:image/jpeg;base64,";
export const maxSide = 1280;
export const maxImageBytes = 512 * 1024;

// Accept the single-scan baseline JPEG emitted by canvas. Drop metadata
// (including EXIF/ICC/comments) and reject embedded files or trailing data.
export function cleanJpeg(url: string) {
  if (!url.startsWith(jpegPrefix)) throw new Error("仅支持 JPEG 选区");
  const bytes = atob(url.slice(jpegPrefix.length));
  const word = (i: number) => bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1);
  if (bytes.length > maxImageBytes || word(0) !== 0xffd8) throw new Error("选区过大或格式错误");
  let output = bytes.slice(0, 2);
  let frame = false;
  let i = 2;
  while (i + 4 <= bytes.length) {
    const marker = word(i);
    const length = word(i + 2);
    const end = i + 2 + length;
    if (length < 2 || end > bytes.length) break;
    if (marker === 0xffc0) {
      const height = word(i + 5), width = word(i + 7);
      if (frame || length !== 17 || !width || !height || Math.max(width, height) > maxSide) break;
      frame = true;
    } else if (marker === 0xffda && frame && length === 12) {
      let cursor = end;
      while (cursor < bytes.length - 2) {
        if (bytes.charCodeAt(cursor++) !== 255) continue;
        const code = bytes.charCodeAt(cursor++);
        if (code !== 0 && (code < 208 || code > 215)) throw new Error("选区编码无效");
      }
      if (cursor <= end || cursor !== bytes.length - 2 || word(cursor) !== 0xffd9) break;
      return jpegPrefix + btoa(output + bytes.slice(i));
    } else if ((marker >= 0xffe0 && marker <= 0xffef) || marker === 0xfffe) {
      i = end;
      continue;
    } else if (![0xffdb, 0xffc4, 0xffdd].includes(marker)) break;
    output += bytes.slice(i, end);
    i = end;
  }
  throw new Error("无法安全处理该选区，请仅发送文字");
}
