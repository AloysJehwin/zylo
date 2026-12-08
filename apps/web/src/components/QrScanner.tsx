import jsQR from 'jsqr';
import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';

type CamState = 'checking' | 'ask' | 'starting' | 'scanning' | 'denied' | 'unavailable' | 'error';

/**
 * Camera QR reader (getUserMedia + jsQR). Calls `onResult` once per distinct code. Stops the
 * camera on unmount. Needs a secure context (https or localhost).
 *
 * Until the browser already has camera permission, it first shows its own "Turn on camera" step,
 * so the browser's permission prompt only appears after a deliberate click and never on page load.
 */
export default function QrScanner({ onResult, accept, hint }: { onResult(text: string): void; accept?(text: string): boolean; hint?: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<CamState>('checking');
  const [armed, setArmed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const onResultRef = useRef(onResult);
  const acceptRef = useRef(accept);
  onResultRef.current = onResult;
  acceptRef.current = accept;

  // Start right away only when the browser already allows the camera; otherwise ask in the page.
  useEffect(() => {
    let live = true;
    const ask = () => live && setState((s) => (s === 'checking' ? 'ask' : s));
    if (!navigator.permissions?.query) {
      ask();
      return;
    }
    navigator.permissions
      .query({ name: 'camera' as PermissionName })
      .then((p) => {
        if (!live) return;
        if (p.state === 'granted') setArmed(true);
        else if (p.state === 'denied') {
          setState('denied');
          setMessage('Camera access is blocked for this site. Allow it in your browser’s site settings, or paste the code instead.');
        } else ask();
      })
      .catch(ask);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!armed) return;
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    let lastScan = 0;
    let lastText = '';

    async function start() {
      setState('starting');
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setState('unavailable');
        setMessage('Camera access needs a secure (https) page and a browser that supports it. Paste the code instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      } catch (e) {
        const name = (e as DOMException).name;
        if (stopped) return;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          setState('denied');
          setMessage('Camera permission was denied. Allow it in your browser’s site settings, or paste the code instead.');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          setState('unavailable');
          setMessage('No camera found on this device. Paste the code instead.');
        } else {
          setState('error');
          setMessage(e instanceof Error ? e.message : String(e));
        }
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      await video.play().catch(() => undefined);
      setState('scanning');
      canvasRef.current = document.createElement('canvas');
      const tick = (t: number) => {
        if (stopped) return;
        raf = requestAnimationFrame(tick);
        if (t - lastScan < 120 || video.readyState < video.HAVE_ENOUGH_DATA) return;
        lastScan = t;
        const canvas = canvasRef.current!;
        const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.floor(video.videoWidth * scale);
        canvas.height = Math.floor(video.videoHeight * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
        if (code?.data && code.data !== lastText) {
          lastText = code.data;
          if (acceptRef.current && !acceptRef.current(code.data)) {
            setRejected(true);
            return;
          }
          setRejected(false);
          onResultRef.current(code.data);
        }
      };
      raf = requestAnimationFrame(tick);
    }
    start();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [armed]);

  return (
    <div className="space-y-2">
      <div className="relative aspect-square w-full max-w-[36rem] overflow-hidden rounded-[var(--t-radius)] bg-black sm:aspect-[4/3]">
        <video ref={videoRef} className="h-full w-full object-cover" muted aria-label="Camera preview" />
        {state === 'scanning' && (
          <div className="pointer-events-none absolute inset-[14%] rounded-xl border-2 border-white/80 shadow-[0_0_0_100vmax_rgba(0,0,0,0.35)]" aria-hidden="true" />
        )}
        {state === 'ask' && (
          <div className="absolute inset-0 grid place-items-center bg-[var(--t-elevated)] p-6 text-center">
            <div className="max-w-xs">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[var(--t-surface-2)] text-[var(--t-fg)]">
                <Icon name="camera" size={22} />
              </span>
              <p className="mt-3 font-semibold text-[var(--t-fg)]">Scan with this device’s camera</p>
              <p className="mt-1 text-sm text-[var(--t-muted)]">The camera only reads QR codes here. Nothing is recorded or sent anywhere.</p>
              <button type="button" className="btn btn-primary mt-4" onClick={() => setArmed(true)}>
                <Icon name="camera" size={16} /> Turn on camera
              </button>
            </div>
          </div>
        )}
        {(state === 'starting' || state === 'checking') && (
          <div className="absolute inset-0 grid place-items-center text-sm text-white/80">
            <span className="inline-flex items-center gap-2">
              <Icon name="camera" /> Starting camera…
            </span>
          </div>
        )}
        {(state === 'denied' || state === 'unavailable' || state === 'error') && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-white/90">{message}</div>
        )}
      </div>
      <p className="text-sm text-[var(--t-muted)]" aria-live="polite">
        {rejected ? 'That QR code is not the one expected here. Keep pointing at the right code.' : state === 'scanning' ? hint ?? 'Point the camera at the QR code.' : ''}
      </p>
    </div>
  );
}
