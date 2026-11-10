// A minimal WebSocket server (RFC 6455) on node:http's `upgrade`, for the fake Slack only: text
// frames, ping, close. No extensions, no dependency.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface ServerSocket {
  send(text: string): void;
  /** A clean close: a close frame, then the TCP end. */
  close(code?: number): void;
  /** An abrupt drop, as a network failure looks. */
  destroy(): void;
  readonly open: boolean;
}

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head =
    len < 126
      ? Buffer.from([0x80 | opcode, len])
      : len < 65_536
        ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff])
        : (() => {
            const b = Buffer.alloc(10);
            b[0] = 0x80 | opcode;
            b[1] = 127;
            b.writeBigUInt64BE(BigInt(len), 2);
            return b;
          })();
  return Buffer.concat([head, payload]);
}

/** Completes the handshake and wires frames to `onText`. Returns null for a bad request. */
export function acceptWebSocket(
  req: IncomingMessage,
  sock: Duplex,
  handlers: { onText(text: string): void; onClose(): void },
): ServerSocket | null {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string") {
    sock.destroy();
    return null;
  }
  const accept = createHash("sha1")
    .update(key + GUID)
    .digest("base64");
  sock.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );

  let open = true;
  let buf = Buffer.alloc(0);
  let fragments: Buffer[] = [];
  const end = () => {
    if (!open) return;
    open = false;
    handlers.onClose();
  };

  sock.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0]! & 0x80) !== 0;
      const opcode = buf[0]! & 0x0f;
      const masked = (buf[1]! & 0x80) !== 0;
      let len = buf[1]! & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskAt = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) payload[i]! ^= buf[maskAt + (i % 4)]!;
      buf = buf.subarray(off + len);

      if (opcode === 0x8) {
        if (open) sock.write(frame(0x8, payload.subarray(0, 2)));
        sock.end();
        end();
        return;
      }
      if (opcode === 0x9) {
        sock.write(frame(0xa, payload));
        continue;
      }
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(fragments).toString("utf8");
          fragments = [];
          handlers.onText(text);
        }
      }
    }
  });
  sock.on("close", end);
  sock.on("error", end);

  return {
    get open() {
      return open;
    },
    send(text) {
      if (open) sock.write(frame(0x1, Buffer.from(text, "utf8")));
    },
    close(code = 1000) {
      if (!open) return;
      const b = Buffer.alloc(2);
      b.writeUInt16BE(code, 0);
      sock.write(frame(0x8, b));
      sock.end();
      end();
    },
    destroy() {
      sock.destroy();
      end();
    },
  };
}
