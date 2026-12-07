import { Download, Expand, ImageOff, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getAuthHeaders, notifyUnauthorized } from '../../services/api';

interface AuthenticatedImageProps {
  assetId?: string;
  directUrl?: string | null;
  alt: string;
  fileName?: string;
  className?: string;
  aspectClassName?: string;
  allowLightbox?: boolean;
  allowDownload?: boolean;
}

export function AuthenticatedImage({
  assetId,
  directUrl,
  alt,
  fileName,
  className = 'w-full h-full object-cover',
  aspectClassName = '',
  allowLightbox = true,
  allowDownload = true,
}: AuthenticatedImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setLoading(true);
    setFailed(false);

    if (directUrl && /^https?:\/\//i.test(directUrl)) {
      setObjectUrl(directUrl);
      setLoading(false);
      return () => {
        active = false;
      };
    }

    const fetchUrl =
      directUrl && directUrl.startsWith('/api/')
        ? directUrl
        : assetId
        ? `/api/workspace/files/${encodeURIComponent(assetId)}/content`
        : '';

    if (!fetchUrl) {
      setFailed(true);
      setLoading(false);
      return () => {
        active = false;
      };
    }

    (async () => {
      try {
        const res = await fetch(fetchUrl, {
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        if (!res.ok) {
          if (res.status === 401) notifyUnauthorized();
          throw new Error('Image load failed');
        }
        const blob = await res.blob();
        createdUrl = URL.createObjectURL(blob);
        if (active) {
          setObjectUrl(createdUrl);
        } else {
          URL.revokeObjectURL(createdUrl);
        }
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [assetId, directUrl]);

  const handleDownload = () => {
    if (!objectUrl) return;
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName || `rahbar-image-${(assetId || 'studio').slice(0, 8)}.png`;
    a.click();
  };

  if (loading) {
    return (
      <div
        className={`flex items-center justify-center bg-[#070B14] border border-slate-800/80 text-xs text-slate-500 animate-pulse ${aspectClassName}`}
      >
        Loading preview...
      </div>
    );
  }

  if (failed || !objectUrl) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1.5 bg-[#070B14] border border-slate-800/80 text-xs text-slate-500 p-4 ${aspectClassName}`}
      >
        <ImageOff className="w-5 h-5 text-slate-600" />
        <span className="truncate max-w-full">{alt}</span>
      </div>
    );
  }

  return (
    <>
      <div className={`relative group overflow-hidden bg-[#070B14] ${aspectClassName}`}>
        <img
          src={objectUrl}
          alt={alt}
          referrerPolicy="no-referrer"
          onClick={() => allowLightbox && setLightboxOpen(true)}
          className={`${className} ${allowLightbox ? 'cursor-zoom-in' : ''}`}
        />
        {(allowLightbox || allowDownload) && (
          <div className="absolute top-2 right-2 flex items-center gap-1.5 opacity-95 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
            {allowLightbox && (
              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                aria-label="Preview fullscreen"
                className="p-1.5 rounded-lg bg-slate-950/85 border border-slate-700/80 text-slate-100 hover:bg-slate-900"
              >
                <Expand className="w-3.5 h-3.5" />
              </button>
            )}
            {allowDownload && (
              <button
                type="button"
                onClick={handleDownload}
                aria-label="Download image"
                className="p-1.5 rounded-lg bg-slate-950/85 border border-slate-700/80 text-slate-100 hover:bg-slate-900"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {lightboxOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxOpen(false)}
        >
          <div
            className="relative max-w-4xl w-full max-h-[90dvh] flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between text-xs text-slate-300">
              <span className="truncate font-medium">{fileName || alt}</span>
              <div className="flex items-center gap-2 shrink-0">
                {allowDownload && (
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="Close preview"
                  className="p-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <img
              src={objectUrl}
              alt={alt}
              referrerPolicy="no-referrer"
              className="max-h-[80dvh] max-w-full rounded-xl border border-slate-800 object-contain bg-[#070B14]"
            />
          </div>
        </div>
      )}
    </>
  );
}
