import { Suspense } from "react";
import { connection } from "next/server";
import SosClient from "./SosClient";
import { sosEmergencyForToken } from "@/lib/server/sosContext";

// Each worker's SOS page points at its own manifest, so the home-screen icon opens THEIR private link
// (the site-wide manifest would open the dashboard). This overrides the layout's manifest for this route.
export async function generateMetadata({ params }) {
  const { token } = await params;
  return {
    title: "SOS — CheckSafe",
    robots: { index: false, follow: false },
    manifest: `/sos/${encodeURIComponent(token)}/manifest.webmanifest`,
    appleWebApp: { capable: true, title: "SOS", statusBarStyle: "black-translucent" },
    // Next emits only the modern mobile-web-app-capable. iPhones before iOS 16.4 read the Apple-prefixed
    // tag instead, and without it they open the home-screen icon in a Safari tab rather than full screen.
    other: { "apple-mobile-web-app-capable": "yes" },
    icons: {
      icon: [{ url: "/sos-icon-192.png", sizes: "192x192", type: "image/png" }],
      apple: [{ url: "/sos-icon-192.png", sizes: "192x192", type: "image/png" }],
    },
  };
}

// Dark status bar to match the SOS page, in the browser and once it is on the home screen.
export const viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#07182E",
};


async function SosBody({ params }) {
  // Request time: resolve the worker's own emergency number from the private token in the link,
  // so the page shows 911 / 000 / 112 rather than always 999.
  await connection();
  const { token } = await params;
  const emergency = await sosEmergencyForToken(token);
  return <SosClient emergency={emergency} />;
}

export default function SosPanicPage({ params }) {
  return (
    <Suspense fallback={<div className="min-h-[100svh] bg-[#07182E]" />}>
      <SosBody params={params} />
    </Suspense>
  );
}
