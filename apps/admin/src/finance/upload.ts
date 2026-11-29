import { uploadFinanceFile, type FinanceFileMeta, type FinanceFilePurpose } from "../api";

/** Photos are shrunk to this many pixels on the long side before sending: a readable receipt, a small file. */
export const MAX_SIDE = 1600;
/** The server's limit (6 MB); PDFs are sent as they are. */
export const MAX_BYTES = 6 * 1024 * 1024;

/** The bytes of a Blob as base64 (no "data:" prefix). */
export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

/** Width and height that fit `max` on the long side, never enlarged. */
export function fitWithin(width: number, height: number, max: number = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** A photo (any type the browser can show, iPhone HEIC included in Safari) as a JPEG no bigger than MAX_SIDE. */
async function shrinkImage(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("We couldn't read this photo. Please try a screenshot or a JPEG."));
      i.src = url;
    });
    const size = fitWithin(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser couldn't prepare the photo. Please try another browser.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(img, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("We couldn't prepare the photo. Please try again."))), "image/jpeg", 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Uploads one chosen file (photo or PDF) for a purpose; throws an Error with words for the person. */
export async function uploadChosenFile(token: string, file: File, purpose: FinanceFilePurpose): Promise<FinanceFileMeta> {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf && !file.type.startsWith("image/") && !/\.(heic|heif|jpe?g|png|webp)$/i.test(file.name)) throw new Error("Please choose a photo or a PDF.");
  const blob = isPdf ? file : await shrinkImage(file);
  if (blob.size > MAX_BYTES) throw new Error("This file is too big. Please choose one under 6 MB.");
  const name = isPdf ? file.name : file.name.replace(/\.[^.]+$/, "") + ".jpg";
  const { file: meta } = await uploadFinanceFile(token, { purpose, fileName: name.slice(0, 200) || "file", dataBase64: await toBase64(blob) });
  return meta;
}
