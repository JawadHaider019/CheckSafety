"use client";
import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, ArrowRight, ArrowLeft, AlertCircle } from "lucide-react";
import { useToast } from "@/components/ui/ToastProvider";
import { AuthShell, PrimaryButton } from "@/components/ui/AuthShell";
import { updatePassword, useSession } from "@/lib/auth";

// The password-reset email links here. Supabase signs the user in from the link, then they choose a new password.
export default function UpdatePasswordPage() {
  const { status } = useSession();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { showToast } = useToast();
  const router = useRouter();

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== confirm) return setError("The two passwords don't match.");
    setLoading(true);
    const result = await updatePassword(password);
    setLoading(false);
    if (!result.ok) return setError(result.error);
    showToast("Password updated.", "success");
    router.replace("/dashboard");
  }

  const footer = (
    <Link href="/login" className="inline-flex items-center gap-1.5 font-semibold text-slate-500 hover:text-[#0B2545] transition">
      <ArrowLeft className="w-3.5 h-3.5" />
      Back to sign in
    </Link>
  );

  if (status === "loading") {
    return (
      <AuthShell eyebrow="Account recovery" title="Checking your link…" footer={footer}>
        <div className="flex justify-center py-4">
          <Loader2 className="w-6 h-6 animate-spin text-[#0B2545]" aria-label="Loading" />
        </div>
      </AuthShell>
    );
  }

  if (status === "out") {
    return (
      <AuthShell eyebrow="Account recovery" title="This link has expired" footer={footer}>
        <p className="text-sm text-slate-600 leading-relaxed">
          Reset links work once and expire after 60 minutes.{" "}
          <Link href="/reset-password" className="font-semibold text-[#0B2545] underline underline-offset-4">
            Request a new link
          </Link>
          .
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell eyebrow="Account recovery" title="Choose a new password" footer={footer}>
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {[
          ["new-password", "New password", password, setPassword],
          ["confirm-password", "Confirm new password", confirm, setConfirm],
        ].map(([id, label, value, set]) => (
          <div key={id}>
            <label htmlFor={id} className="block text-xs font-semibold text-slate-700 mb-1.5">
              {label}
            </label>
            <input
              id={id}
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={value}
              onChange={(e) => set(e.target.value)}
              className="cs-input"
            />
          </div>
        ))}
        {error && (
          <p role="alert" className="flex items-center gap-2 text-sm font-medium text-[#DC2626]">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </p>
        )}
        <PrimaryButton type="submit" loading={loading}>
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Save new password</span>}
          {!loading && <ArrowRight className="w-4 h-4 text-[#00E08C]" />}
        </PrimaryButton>
      </form>
    </AuthShell>
  );
}
