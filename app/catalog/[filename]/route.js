import { getSharedCatalogData } from "../../shared-catalog-data";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return [{ filename: getSharedCatalogData().filename }];
}

export async function GET(_request, { params }) {
  const { filename, body } = getSharedCatalogData();
  if ((await params).filename !== filename) return new Response(null, { status: 404 });

  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
