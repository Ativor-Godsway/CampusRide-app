import { useEffect, useState } from "react";
import { fetchFinanceFile, type FinanceFileMeta, friendlyError } from "../api";
import { useToken } from "../auth";

/** "312 KB". */
export function fileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * A receipt or screenshot, fetched through the API (never from a public
 * address): the server checks who is asking and logs every view. A photo
 * shows small and opens large; a PDF opens in a new tab. Download saves it.
 */
export function FileView({ file }: { file: FinanceFileMeta }) {
  const token = useToken();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const image = file.mimeType.startsWith("image/");

  useEffect(() => {
    if (!image) return;
    let gone = false;
    let made: string | null = null;
    fetchFinanceFile(token, file.id)
      .then((blob) => {
        if (gone) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch((err) => setError(friendlyError(err, "We couldn't open this file. Please try again.")));
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [token, file.id, image]);

  async function open(download: boolean) {
    try {
      const blob = await fetchFinanceFile(token, file.id, download);
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      if (download) a.download = file.fileName;
      else a.target = "_blank";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (err) {
      setError(friendlyError(err, "We couldn't open this file. Please try again."));
    }
  }

  return (
    <figure className="fin-file">
      {image ? (
        url ? (
          <button type="button" className="fin-thumb" onClick={() => setBig(true)} aria-label={`Show ${file.fileName} large`}>
            <img src={url} alt={file.purpose === "RECEIPT" ? "Receipt" : "Balance screenshot"} />
          </button>
        ) : (
          <div className="fin-thumb fin-thumb-empty">{error ?? "Loading…"}</div>
        )
      ) : (
        <button type="button" className="fin-thumb fin-thumb-empty" onClick={() => void open(false)}>
          PDF · open
        </button>
      )}
      <figcaption>
        <span className="small">{file.fileName}</span> <span className="muted small">{fileSize(file.sizeBytes)}</span>
        <button type="button" className="text-button small" onClick={() => void open(true)}>
          Download
        </button>
      </figcaption>
      {big && url ? (
        <div className="fin-lightbox" role="dialog" aria-label={file.fileName} onClick={() => setBig(false)}>
          <img src={url} alt="" />
          <button type="button" className="tonal-button" onClick={() => setBig(false)}>
            Close
          </button>
        </div>
      ) : null}
    </figure>
  );
}
