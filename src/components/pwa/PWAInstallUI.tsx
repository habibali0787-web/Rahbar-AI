import { Check, Copy, Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

function InstallInstructionsModal({
  open,
  onClose,
  isIOS,
  isEmbedded,
}: {
  open: boolean;
  onClose: () => void;
  isIOS: boolean;
  isEmbedded: boolean;
}) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const currentUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border border-slate-800 bg-[#0B1222] p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-blue-400" />
            <h3 className="font-display text-base font-semibold text-slate-100">
              Install RAHBAR AI App
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install guide"
            className="p-2 rounded-lg text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">
          Install RAHBAR AI directly on your phone (9:16 full screen) or laptop/PC for instant launch, smooth standalone performance, and automatic updates.
        </p>

        {isIOS ? (
          <ol className="space-y-2 text-xs text-slate-300 bg-[#070B14] border border-slate-800 rounded-xl p-3.5">
            <li className="flex items-start gap-2">
              <span className="font-mono text-blue-400">1.</span>
              <span>
                Open this page in <strong>Safari</strong> and tap the{' '}
                <Share className="inline w-3.5 h-3.5 text-blue-400 mx-0.5" />{' '}
                <strong>Share</strong> button.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-mono text-blue-400">2.</span>
              <span>
                Scroll down and tap <strong>Add to Home Screen</strong>.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-mono text-blue-400">3.</span>
              <span>
                Tap <strong>Add</strong> — RAHBAR AI installs like a native app and auto-updates on launch.
              </span>
            </li>
          </ol>
        ) : (
          <ol className="space-y-2 text-xs text-slate-300 bg-[#070B14] border border-slate-800 rounded-xl p-3.5">
            {isEmbedded && (
              <li className="flex items-start gap-2">
                <span className="font-mono text-blue-400">1.</span>
                <span>
                  Open the app link directly in <strong>Chrome / Edge</strong> (outside preview frame) so your browser shows the Install prompt.
                </span>
              </li>
            )}
            <li className="flex items-start gap-2">
              <span className="font-mono text-blue-400">{isEmbedded ? '2.' : '1.'}</span>
              <span>
                Tap the browser menu (<strong>⋮</strong> on Android or <strong>Install icon</strong> in desktop Chrome/Edge address bar).
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-mono text-blue-400">{isEmbedded ? '3.' : '2.'}</span>
              <span>
                Select <strong>Install App</strong> / <strong>Add to Home screen</strong>. Every new update syncs automatically.
              </span>
            </li>
          </ol>
        )}

        {currentUrl && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={currentUrl}
              className="flex-1 px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-[11px] font-mono text-slate-300 truncate"
            />
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Link'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { isInstalled, isIOS, isEmbedded, triggerInstall } = usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  if (isInstalled) return null;

  const handleClick = async () => {
    const result = await triggerInstall();
    if (result === 'manual_guide') {
      setGuideOpen(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-600/15 hover:bg-blue-600/25 text-blue-200 font-medium transition-colors whitespace-nowrap shrink-0 ${
          compact ? 'px-2.5 py-1.5 text-xs min-h-[36px]' : 'px-3.5 py-2 text-xs min-h-[42px]'
        }`}
      >
        <Download className="w-3.5 h-3.5 text-blue-400 shrink-0" />
        <span>{compact ? 'Install' : 'Download App'}</span>
      </button>

      <InstallInstructionsModal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        isIOS={isIOS}
        isEmbedded={isEmbedded}
      />
    </>
  );
}

export function PWAInstallCard() {
  const { canNativeInstall, isInstalled, isIOS, isEmbedded, triggerInstall } = usePWAInstall();
  const [dismissed, setDismissed] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  if (isInstalled || dismissed) return null;

  const handleClick = async () => {
    const result = await triggerInstall();
    if (result === 'manual_guide') {
      setGuideOpen(true);
    }
  };

  return (
    <>
      <div className="rounded-xl border border-blue-500/30 bg-blue-950/20 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <img
            src="/pwa-192x192.png"
            alt="RAHBAR AI App Icon"
            className="w-9 h-9 rounded-lg border border-slate-700 shrink-0"
          />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-100 truncate">
              Download &amp; Install RAHBAR AI App
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {canNativeInstall
                ? 'One-tap install for Phone (9:16) & Laptop · Auto-updates enabled'
                : 'Run full-screen on Phone & PC with automatic updates'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleClick}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{canNativeInstall ? 'Install Now' : 'Download App'}</span>
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss install banner"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <InstallInstructionsModal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        isIOS={isIOS}
        isEmbedded={isEmbedded}
      />
    </>
  );
}

export function OfflineIndicator() {
  const { isOnline } = usePWAInstall();
  if (isOnline) return null;

  return (
    <div className="bg-amber-950/80 border-b border-amber-500/30 px-4 py-2 text-xs text-amber-200 flex items-center justify-center gap-2">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>You are currently offline. Cached workspace views remain available; live AI requests will resume when reconnected.</span>
    </div>
  );
}
