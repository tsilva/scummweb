import { verify } from "node:crypto";
import * as Sentry from "@sentry/nextjs";

// Temporary production receipt check. Only the ephemeral operator key can
// authorize this fixed error. A signature is valid for one host and 45 seconds.
const host = "scummweb.tsilva.eu";
const expires = Date.parse("2026-12-21T14:30:00Z");
const publicKey = { kty: "OKP", crv: "Ed25519", x: "eSBaKhN6VzWGqMq1VbjEMMRXPgKXls41iTkbB-ybUz4" };

function authorized(headers, path) {
  const now = Date.now();
  if (process.env.VERCEL_ENV !== "production" || now >= expires ||
      headers.get("host") !== host || path !== "/runtime-receipt" ||
      headers.has("transfer-encoding") || (headers.get("content-length") ?? "0") !== "0") return false;
  const match = /^Receipt ([0-9]{13})\.([A-Za-z0-9_-]{86})$/.exec(headers.get("authorization") ?? "");
  if (!match || Math.abs(now - Number(match[1])) > 45_000) return false;
  const message = Buffer.from(`sentry-receipt-v1\n${host}\n${path}\n${match[1]}`);
  return verify(null, message, { key: publicKey, format: "jwk" }, Buffer.from(match[2], "base64url"));
}

export const runtime = "nodejs";

export async function POST(request) {
  const reply = (status, id = undefined) => Response.json(id ? { id } : {}, {
    status, headers: { "Cache-Control": "no-store" },
  });
  const url = new URL(request.url);
  if (url.search || !authorized(request.headers, url.pathname)) return reply(404);
  const client = Sentry.getClient();
  if (!client || client.getOptions().enabled === false) return reply(503);
  const id = Sentry.withScope((scope) => {
    scope.addEventProcessor((event) => ({
      event_id: event.event_id, timestamp: event.timestamp, platform: event.platform,
      environment: event.environment, release: event.release, sdk: event.sdk,
      exception: event.exception, level: "warning",
      tags: { diagnostic: "server-receipt-20261221", runtime_check: "node" },
      fingerprint: ["server-receipt-20261221", host],
    }));
    const error = new Error("Synthetic production server receipt check 20261221");
    error.name = "ServerReceiptCheck20261221";
    return Sentry.captureException(error);
  });
  const flushed = id && await Sentry.flush(5000);
  return reply(flushed ? 200 : 502, id);
}
