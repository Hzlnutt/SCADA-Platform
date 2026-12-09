import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { verifyAccountPasswordApi } from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";

/**
 * Full-viewport transparent blurred modal backdrop rendered via React Portal into `document.body`
 * so global `.scada-content` theme overrides and `space-y-*` margins never clip or turn it solid white.
 */
export function BlurredFullScreenBackdrop({
  open,
  onClose,
  children
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: "100vw",
        height: "100vh",
        margin: 0,
        backgroundColor: "rgba(15, 23, 42, 0.48)",
        backdropFilter: "blur(8px)",
        WebkitBackdropFilter: "blur(8px)"
      }}
    >
      {children}
    </div>,
    document.body
  );
}

interface UnlockModalProps {
  open: boolean;
  onClose: () => void;
  onUnlocked: (actorName: string) => void;
}

/**
 * Password confirmation dialog for activating "Enable Editing" in Big Data inline spreadsheets.
 * Verifies against the logged-in account's real password via POST /api/v1/auth/verify-password.
 * No automatic timeout — stays unlocked across /big-data* tabs until Done/Konfirmasi or leaving Big Data.
 */
export function BigDataUnlockModal({ open, onClose, onUnlocked }: UnlockModalProps) {
  const user = useAuthStore((s) => s.user);
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [checking, setChecking] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setShowPw(false);
    setErrMsg(null);
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setErrMsg("Masukkan password akun Anda terlebih dahulu.");
      return;
    }
    try {
      setChecking(true);
      setErrMsg(null);
      const valid = await verifyAccountPasswordApi(password);
      if (!valid) {
        setErrMsg("Password salah. Silakan periksa kembali password akun Anda.");
        inputRef.current?.select();
        return;
      }
      const actor = user?.name || user?.username || user?.email || "Admin";
      onUnlocked(actor);
      onClose();
    } catch (err: any) {
      setErrMsg(err?.message || "Gagal memverifikasi password ke server.");
    } finally {
      setChecking(false);
    }
  };

  return (
    <BlurredFullScreenBackdrop open={open} onClose={onClose}>
      <div className="relative w-[440px] max-w-full max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 shrink-0 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
              </svg>
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-tight">
                Enable Editing
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Verifikasi password akun <strong>{user?.name || user?.username || "Anda"}</strong>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2.5">
          Mode edit akan tetap aktif selama Anda berada di halaman <strong>Big Data</strong> (termasuk saat berpindah ke Dashboard 1, Dashboard 2, Program CEP, atau Input Data) hingga Anda menekan tombol <strong>Done / Konfirmasi</strong> atau pindah ke menu lain.
        </p>

        {errMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-rose-700 dark:text-rose-300">
            {errMsg}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label htmlFor="bigdata-unlock-password" className="block text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 mb-1.5">
              Password Akun
            </label>
            <div className="relative">
              <input
                ref={inputRef}
                id="bigdata-unlock-password"
                type={showPw ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan password Anda..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 pl-3.5 pr-11 py-2.5 text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40 focus:border-sky-500"
                required
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPw((p) => !p)}
                aria-label={showPw ? "Sembunyikan password" : "Tampilkan password"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                {showPw ? (
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={checking}
              className="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {checking ? "Memverifikasi..." : "Buka Kunci & Edit"}
            </button>
          </div>
        </form>
      </div>
    </BlurredFullScreenBackdrop>
  );
}
