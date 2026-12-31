import type { Page } from "tesseract.js";

export type OcrDetails = {
  low: { start: number; end: number }[];
  transcript: string;
  tilt: number | null;
};

export function describeOcr(blocks: Page["blocks"]): OcrDetails {
  const lines = (blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines));
  const low: OcrDetails["low"] = [];
  let transcript = "";
  // Use the symbols' own transcription for highlighting. Tesseract's
  // plain text can normalize punctuation/spacing differently from its blocks.
  for (const line of lines) {
    if (transcript) transcript += "\n";
    for (const word of line.words) {
      if (transcript && !transcript.endsWith("\n")) transcript += " ";
      for (const symbol of word.symbols) {
        const start = transcript.length;
        transcript += symbol.text;
        if ((symbol.confidence >= 0 && symbol.confidence < 90) || (word.confidence >= 0 && word.confidence < 75)) {
          low.push({ start, end: transcript.length });
        }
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
    low, transcript,
    tilt: angles.length >= 2 && Math.abs(median) >= 2 &&
      angles.filter(angle => Math.abs(angle - median) <= 2).length > angles.length / 2
      ? Math.round(median) : null,
  };
}
