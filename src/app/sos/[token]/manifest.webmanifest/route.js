// Per-worker manifest for the SOS page.
//
// The home-screen icon must open the worker's PRIVATE SOS link, so start_url and scope carry their token.
// The site-wide /manifest.json (start_url "/dashboard") would open the dashboard instead, which is wrong here.
// The token is never checked or stored by this route: it only shapes the manifest.
export async function GET(_request, { params }) {
  const { token } = await params;
  const path = `/sos/${encodeURIComponent(token)}`;

  return Response.json(
    {
      id: path,
      name: "CheckSafe SOS",
      short_name: "SOS",
      description: "One tap alerts your emergency contact.",
      start_url: path,
      scope: path,
      display: "standalone",
      orientation: "portrait",
      background_color: "#07182E",
      theme_color: "#07182E",
      icons: [
        { src: "/sos-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "/sos-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      ],
    },
    {
      headers: {
        "Content-Type": "application/manifest+json",
        // Private to this worker: never cached by a CDN or shared proxy.
        "Cache-Control": "private, no-store",
      },
    }
  );
}
