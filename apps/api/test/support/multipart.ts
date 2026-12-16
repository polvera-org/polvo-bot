// A multipart/form-data body with one file part, as a browser's FormData sends a chat upload.
import { randomBytes } from "node:crypto";

/**
 * One `file` part named `filename`, with `type` as its declared Content-Type (none when omitted,
 * as a browser sends for a file it cannot type).
 */
export function multipartFile(
  filename: string,
  data: Buffer,
  type?: string,
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----polvo${randomBytes(8).toString("hex")}`;
  const head =
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    (type !== undefined ? `Content-Type: ${type}\r\n` : "") +
    "\r\n";
  return {
    payload: Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}
