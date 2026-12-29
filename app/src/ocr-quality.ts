import type { Page } from "tesseract.js";

export type OcrDetails = {
  low: { start: number; end: number }[];
  tilt: number | null;
};

// Confidence is an OCR hint. Only highlight symbols if the entire symbol
// stream aligns with the returned text, allowing differences in whitespace.
export function describeOcr(text: string, blocks: Page["blocks"]): OcrDetails {
  const lines = (blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines));
  const low: OcrDetails["low"] = [];
  let offset = 0;
  let aligned = true;
  for (const line of lines) {
    for (const word of line.words) {
      for (const symbol of word.symbols) {
        const value = symbol.text.trim();
        if (!value || !aligned) continue;
        while (offset < text.length && /\s/u.test(text[offset])) offset++;
        if (!text.startsWith(value, offset)) {
          aligned = false;
          continue;
        }
        const end = offset + value.length;
        if (Number.isFinite(symbol.confidence) && symbol.confidence >= 0 && symbol.confidence < 75) {
          low.push({ start: offset, end });
        }
        offset = end;
      }
    }
  }
  const angles = lines.flatMap(({ baseline }) => {
    if (!baseline || baseline.x1 - baseline.x0 < 60) return [];
    const degrees = Math.atan2(baseline.y1 - baseline.y0, baseline.x1 - baseline.x0) * 180 / Math.PI;
    return Number.isFinite(degrees) && Math.abs(degrees) <= 15 ? [degrees] : [];
  }).sort((a, b) => a - b);
  const median = angles[Math.floor(angles.length / 2)];
  return {
    low: aligned && !text.slice(offset).trim() ? low : [],
    tilt: angles.length >= 2 && Math.abs(median) >= 2 &&
      angles.filter(angle => Math.abs(angle - median) <= 2).length > angles.length / 2
      ? Math.round(median) : null,
  };
}
