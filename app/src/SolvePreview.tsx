import { useEffect, useState } from "react";
import { cropPixels, type Crop } from "./question-crop";
import { cleanJpeg, jpegPrefix, maxImageBytes, maxSide } from "./solve-image";
import type { StoredQuestion } from "./wrongbook-model";

async function prepareSelection(image: Blob, crop: Crop) {
  const header = new Uint8Array(await image.slice(0, 12).arrayBuffer());
  const magic = Array.from(header, byte => byte.toString(16).padStart(2, "0")).join("");
  const supported = (image.type === "image/jpeg" && magic.startsWith("ffd8ff")) ||
    (image.type === "image/png" && magic.startsWith("89504e470d0a1a0a")) ||
    (image.type === "image/webp" && /^52494646.{8}57454250/.test(magic));
  if (!supported || image.size > 20 * 1024 * 1024) throw new Error("原图格式不符或超过 20 MiB");
  const photo = await createImageBitmap(image);
  try {
    const area = cropPixels(crop, photo.width, photo.height);
    if (area.width === photo.width && area.height === photo.height) throw new Error("请缩小选区，避免发送整张原图");
    const scale = Math.min(1, maxSide / Math.max(area.width, area.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(area.width * scale));
    canvas.height = Math.max(1, Math.round(area.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法生成选区");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Crop before scaling so interpolation cannot sample outside the approved pixels.
    const selected = await createImageBitmap(photo, area.x, area.y, area.width, area.height);
    try {
      ctx.drawImage(selected, 0, 0, canvas.width, canvas.height);
    } finally {
      selected.close();
    }
    for (const quality of [0.85, 0.65, 0.45]) {
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= jpegPrefix.length + Math.ceil(maxImageBytes / 3) * 4) return cleanJpeg(url);
    }
    throw new Error("选区超过 512 KiB，请缩小范围");
  } finally {
    photo.close();
  }
}

const edges = { left: "左边界", top: "上边界", right: "右边界", bottom: "下边界" } as const;
const inset = { left: .05, top: .05, right: .95, bottom: .95 };

export function SolvePreview({ question, send }: {
  question: StoredQuestion; send: (image?: string) => void;
}) {
  const [include, setInclude] = useState(false);
  const [crop, setCrop] = useState(question.crop ?? inset);
  const [preview, setPreview] = useState("");
  const [loaded, setLoaded] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!include) return;
    let active = true;
    const timer = setTimeout(() => {
      prepareSelection(question.image, crop).then(url => {
        if (active) setPreview(url);
      }).catch(reason => {
        if (active) setError(reason instanceof Error ? reason.message : "选区处理失败");
      });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [include, question.image, crop]);

  function reset() {
    setPreview("");
    setLoaded("");
    setError("");
  }

  return <section className="form-section">
    <h3>DeepSeek · 本次发送预览</h3>
    <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{question.prompt.trim()}</p>
    <p>请先遮挡姓名、学校等个人信息，检查题干和选区。个人笔记与其他题目留在本机。发送前需通过 Cloudflare Turnstile 人机校验。</p>
    {question.image.size > 0 && <label className="choice-chip">
      <input type="checkbox" checked={include} onChange={event => {
        reset();
        setInclude(event.target.checked);
      }} />附上本题裁剪选区
    </label>}
    {include && <>
      {(Object.keys(edges) as (keyof Crop)[]).map(edge => <label key={edge} className="ocr-angle">
        {edges[edge]} {Math.round(crop[edge] * 100)}%
        <input type="range" data-scroll-drag="ignore" min={0} max={100} value={Math.round(crop[edge] * 100)}
          onChange={event => {
            const next = { ...crop, [edge]: Number(event.target.value) / 100 };
            if (next.right - next.left < .02 || next.bottom - next.top < .02) return;
            reset();
            setCrop(next);
          }} />
      </label>)}
      {preview ? <img key={preview} src={preview} alt="本次发送的选区" style={{ width: "100%" }}
        onLoad={() => setLoaded(preview)} onError={() => { setPreview(""); setError("无法预览，请仅发送文字"); }} />
        : <p>{error || "正在本机压缩选区…"}</p>}
    </>}
    <button type="button" className="secondary-button" disabled={include && (!preview || loaded !== preview)}
      onClick={() => send(include ? preview : undefined)}>
      {include ? "同意发送题干和预览选区" : "同意仅发送题干"}
    </button>
  </section>;
}
