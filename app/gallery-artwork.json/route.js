import { getGalleryArtworkSnapshot } from "../shared-catalog-data";

export const dynamic = "force-static";

export function GET() {
  return new Response(getGalleryArtworkSnapshot().body, {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
