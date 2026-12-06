"use client";
import React, { useEffect, useState } from "react";
import { Check, Plus, Share, Smartphone, X } from "lucide-react";
import { useClientValue } from "@/lib/useClientSnapshot";

// "Add to Home Screen" for the SOS page.
//
// Android / Chrome: the browser fires `beforeinstallprompt`, so a real button can open the install dialogue.
// iPhone / Safari: no such event exists and a button cannot trigger it, so we show the manual steps instead.
// Safari uses the page's own URL when adding, so the icon keeps the worker's private token either way.

const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

const isIos = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  // iPadOS 13+ reports itself as a Mac, but has a touch screen.
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// Read on the client only: on the server we can't know the device, and rendering the wrong thing would flash.
const subscribeDisplayMode = (cb) => {
  const mq = window.matchMedia("(display-mode: standalone)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
const readPlatform = () => (isIos() ? "ios" : "other");

export function AddToHomeScreen({ className = "" }) {
  const [installEvent, setInstallEvent] = useState(null);
  const [justInstalled, setJustInstalled] = useState(false);
  const [showIosSteps, setShowIosSteps] = useState(false);
  // null on the server and the first paint, so nothing renders until the device is known.
  const platform = useClientValue(readPlatform, null);
  const alreadyInstalled = useClientValue(isStandalone, true, subscribeDisplayMode);

  useEffect(() => {
    const onPrompt = (e) => {
      e.preventDefault(); // keep the event so our own button can replay it later
      setInstallEvent(e);
    };
    const onInstalled = () => {
      setJustInstalled(true);
      setInstallEvent(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);

    // Chrome only offers the install prompt for a page a service worker controls.
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sos/sw.js", { scope: "/sos/" }).catch(() => {});
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function handleInstall() {
    if (!installEvent) return;
    installEvent.prompt();
    const { outcome } = await installEvent.userChoice.catch(() => ({ outcome: "dismissed" }));
    if (outcome === "accepted") setJustInstalled(true);
    setInstallEvent(null); // the event can only be used once
  }

  if (alreadyInstalled || justInstalled || platform === null) return null;

  const buttonClass =
    "cs-press flex items-center gap-2 px-4 py-2.5 rounded-full bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-xs font-semibold text-slate-200 transition cursor-pointer";

  // Android and desktop Chrome: a real install button, once the browser says it is installable.
  if (platform !== "ios") {
    if (!installEvent) return null;
    return (
      <button type="button" onClick={handleInstall} className={`${buttonClass} ${className}`}>
        <Plus className="w-3.5 h-3.5 text-[#00E08C]" />
        Add to Home Screen
      </button>
    );
  }

  // iPhone and iPad: steps, because Safari gives no install event.
  return (
    <div className={`w-full max-w-[320px] ${className}`}>
      {!showIosSteps ? (
        <button type="button" onClick={() => setShowIosSteps(true)} className={`${buttonClass} mx-auto`}>
          <Plus className="w-3.5 h-3.5 text-[#00E08C]" />
          Add to Home Screen
        </button>
      ) : (
        <div className="cs-rise rounded-2xl bg-white/[0.06] border border-white/10 p-4 text-left">
          <div className="flex items-start justify-between gap-3">
            <p className="flex items-center gap-2 text-xs font-bold text-white">
              <Smartphone className="w-4 h-4 text-[#00E08C]" />
              Add this SOS page to your home screen
            </p>
            <button
              type="button"
              onClick={() => setShowIosSteps(false)}
              aria-label="Close the steps"
              className="cs-press p-1 -m-1 rounded-lg text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <ol className="mt-3 space-y-2.5">
            {[
              [<Share key="s" className="w-4 h-4 text-white" aria-hidden="true" />, <>Tap <strong className="font-bold">Share</strong> at the bottom of Safari</>],
              [<Plus key="p" className="w-4 h-4 text-white" aria-hidden="true" />, <>Choose <strong className="font-bold">Add to Home Screen</strong></>],
              [<Check key="c" className="w-4 h-4 text-white" aria-hidden="true" />, <>Tap <strong className="font-bold">Add</strong>, then use the red SOS icon</>],
            ].map(([icon, text], i) => (
              <li key={i} className="flex items-center gap-3">
                <span className="relative w-9 h-9 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
                  {icon}
                  <span className="absolute -top-1.5 -left-1.5 w-4 h-4 rounded-full bg-[#00E08C] text-[#07182E] text-[9px] font-black flex items-center justify-center">
                    {i + 1}
                  </span>
                </span>
                <span className="text-xs text-slate-300 leading-snug">{text}</span>
              </li>
            ))}
          </ol>

          <p className="mt-3 text-[11px] text-slate-400 leading-relaxed">
            The icon opens this private page, so one tap still works without logging in.
          </p>
        </div>
      )}
    </div>
  );
}
