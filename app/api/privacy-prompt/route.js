import { privacyPrompt } from "../../../cloudflare/privacy-prompt.mjs";

export function GET(request) {
  return privacyPrompt(request.headers.get("cf-ipcountry"));
}
