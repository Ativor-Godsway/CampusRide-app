import { createHash } from "node:crypto";
import type { FinanceFilePurpose, PrismaClient } from "@prisma/client";

/**
 * Receipts and balance screenshots for the finance pages.
 *
 * Stored in the database (FinanceFile.data), not Cloudinary like driver
 * photos: a Cloudinary address works for whoever has it, so a receipt could
 * be opened without the API knowing. Here every view goes through
 * GET /finance/files/:id, which checks the role and writes the activity log.
 * The site shrinks photos before sending them (about 1600 px, JPEG), so a
 * file is usually a few hundred KB.
 *
 * What a file IS comes from its first bytes, never from the name or the
 * type the browser claims.
 */

/** The largest file accepted (after base64 decoding). */
export const MAX_FILE_BYTES = 6 * 1024 * 1024;
/** Base64 is 4/3 the size, plus a little slack. */
export const MAX_BASE64_LENGTH = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 16;

export type FinanceMime = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";

/** The file's real type from its first bytes, or null when it isn't an image or PDF we accept. */
export function sniffMime(data: Buffer): FinanceMime | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length >= 12 && data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (data.length >= 5 && data.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

/** A name safe to store and to put in a download header: no folders, no control characters. */
export function cleanFileName(name: string, mime: FinanceMime): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[^\p{L}\p{N} ._()-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 100);
  const ext = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "application/pdf": ".pdf" }[mime];
  const stem = cleaned.replace(/\.[A-Za-z0-9]{1,5}$/, "") || "file";
  return `${stem}${ext}`;
}

export class FinanceFileError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Decodes and checks an upload; throws FinanceFileError with words for the person. */
export function decodeUpload(dataBase64: string): { data: Buffer; mime: FinanceMime } {
  const clean = dataBase64.replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length === 0) throw new FinanceFileError("The file didn't arrive in one piece. Try again.");
  const data = Buffer.from(clean, "base64");
  if (data.length === 0) throw new FinanceFileError("The file is empty.");
  if (data.length > MAX_FILE_BYTES) throw new FinanceFileError(`The file is too big (at most ${MAX_FILE_BYTES / 1024 / 1024} MB).`, 413);
  const mime = sniffMime(data);
  if (!mime) throw new FinanceFileError("Only photos (JPEG, PNG, WebP) and PDFs can be uploaded.", 415);
  return { data, mime };
}

export async function storeUpload(
  prisma: PrismaClient,
  input: { purpose: FinanceFilePurpose; fileName: string; dataBase64: string; uploadedById: string },
) {
  const { data, mime } = decodeUpload(input.dataBase64);
  const file = await prisma.financeFile.create({
    data: {
      purpose: input.purpose,
      fileName: cleanFileName(input.fileName, mime),
      mimeType: mime,
      sizeBytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
      data,
      uploadedById: input.uploadedById,
    },
    select: FILE_META_SELECT,
  });
  return file;
}

/** A file as lists show it: never its bytes. */
export const FILE_META_SELECT = {
  id: true,
  purpose: true,
  fileName: true,
  mimeType: true,
  sizeBytes: true,
  createdAt: true,
} as const;

export function fileMeta(f: { id: string; purpose: FinanceFilePurpose; fileName: string; mimeType: string; sizeBytes: number; createdAt: Date }) {
  return { id: f.id, purpose: f.purpose, fileName: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, createdAt: f.createdAt.toISOString() };
}
