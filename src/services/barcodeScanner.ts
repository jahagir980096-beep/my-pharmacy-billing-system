// Cross-Browser 100% Offline Barcode Scanner (iOS Safari, Android Chrome, Desktop, USB/BT Scanners)
// Uses native BarcodeDetector when available + @zxing/library MultiFormatReader fallback + Camera Photo Scan fallback.

import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';
import type { Language } from '../types';
import { openModal } from '../ui/helpers';
import { escHtml } from './receiptRenderer';

const SUPPORTED_ZXING_FORMATS = [
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.ITF,
  BarcodeFormat.CODABAR,
  BarcodeFormat.QR_CODE,
  BarcodeFormat.DATA_MATRIX,
];

function createZxingReader(): MultiFormatReader {
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, SUPPORTED_ZXING_FORMATS);
  hints.set(DecodeHintType.TRY_HARDER, true);
  const reader = new MultiFormatReader();
  reader.setHints(hints);
  return reader;
}

function decodeCanvasWithZxing(reader: MultiFormatReader, canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) return null;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const rgba = imgData.data;
  const len = canvas.width * canvas.height;
  const luminances = new Uint8ClampedArray(len);
  for (let i = 0, p = 0; i < len; i++, p += 4) {
    // Fast grayscale luminance
    luminances[i] = ((rgba[p] * 306 + rgba[p + 1] * 601 + rgba[p + 2] * 117) >> 10) & 0xff;
  }
  try {
    const source = new RGBLuminanceSource(luminances, canvas.width, canvas.height);
    const bitmap = new BinaryBitmap(new HybridBinarizer(source));
    const result = reader.decode(bitmap);
    const text = result?.getText()?.trim();
    if (text) return text;
  } catch {
    // Not found in this frame
  } finally {
    reader.reset();
  }
  return null;
}

async function decodeImageFile(file: File, reader: MultiFormatReader): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read photo'));
      el.src = url;
    });

    // Try native BarcodeDetector first if available
    const BD = (window as any).BarcodeDetector;
    if (BD) {
      try {
        const det = new BD({
          formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'itf', 'qr_code'],
        });
        const found = await det.detect(img);
        if (found?.[0]?.rawValue) return String(found[0].rawValue).trim();
      } catch {
        // fallback to ZXing below
      }
    }

    // Scale down very large phone photos for fast & reliable decoding
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    // 1. Full image
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(img, 0, 0, w, h);
    let code = decodeCanvasWithZxing(reader, canvas);
    if (code) return code;

    // 2. Center horizontal band (helps 1D medicine barcodes)
    const cropY = Math.round(h * 0.25);
    const cropH = Math.max(1, Math.round(h * 0.5));
    canvas.width = w;
    canvas.height = cropH;
    ctx.drawImage(img, 0, cropY, w, cropH, 0, 0, w, cropH);
    code = decodeCanvasWithZxing(reader, canvas);
    if (code) return code;

    // 3. 90-degree rotated (for vertical barcodes held sideways)
    canvas.width = h;
    canvas.height = w;
    ctx.save();
    ctx.translate(h / 2, w / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    ctx.restore();
    code = decodeCanvasWithZxing(reader, canvas);
    if (code) return code;

    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function openBarcodeScannerModal(opts: {
  lang: Language;
  title?: string;
  onDetected: (barcode: string) => void;
}): void {
  const isNe = opts.lang === 'ne';
  const title = opts.title || (isNe ? 'बारकोड स्क्यानर (Barcode Scanner)' : 'Barcode Scanner');

  openModal({
    title,
    size: 'sm',
    bodyHtml: `
      <div class="grid" style="gap:10px;">
        <div class="scanner-stage" id="bar-stage">
          <video id="bar-vid" playsinline webkit-playsinline="true" autoplay muted></video>
          <div class="scanner-overlay" id="bar-overlay">
            <div class="scanner-box">
              <div class="scanner-line"></div>
            </div>
          </div>
          <div class="scanner-status" id="bar-status">
            ${isNe ? '📷 क्यामेरा खुल्दैछ...' : '📷 Starting camera...'}
          </div>
          <div class="scanner-fallback" id="bar-fallback" style="display:none;">
            <div id="bar-err-msg" style="font-size:12.5px;font-weight:700;margin-bottom:10px;"></div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;">
              <button type="button" id="bar-retry-btn" class="btn btn-soft btn-sm">🔄 ${isNe ? 'पुनः प्रयास' : 'Retry Camera'}</button>
              <button type="button" id="bar-photo-btn2" class="btn btn-primary btn-sm">📸 ${isNe ? 'फोटो खिचेर स्क्यान' : 'Scan via Camera Photo'}</button>
            </div>
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <input id="bar-file" type="file" accept="image/*" capture="environment" style="display:none;" />
          <button type="button" id="bar-photo-btn" class="btn btn-soft btn-sm" style="flex:1;">
            📸 ${isNe ? 'फोटो बाट स्क्यान (iPhone/Mobile)' : 'Scan from Photo / Camera'}
          </button>
          <button type="button" id="bar-torch-btn" class="btn btn-outline btn-sm" style="display:none;">
            🔦 ${isNe ? 'लाइट' : 'Flash'}
          </button>
        </div>

        <form id="bar-manual-form" class="field" style="margin-top:2px;">
          <label>${escHtml(isNe ? 'वा बारकोड म्यानुअल / USB स्क्यानर बाट राख्नुहोस्' : 'Or Enter / Scan with USB / Bluetooth Scanner')}</label>
          <div style="display:flex;gap:6px;">
            <input id="bar-manual" type="text" class="input mono" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" placeholder="${escHtml(isNe ? 'बारकोड नम्बर...' : 'Barcode number...')}" style="flex:1;" />
            <button type="submit" class="btn btn-primary btn-sm">${isNe ? 'खोज्नुहोस्' : 'Scan'}</button>
          </div>
        </form>
      </div>`,
    onMount(root, close) {
      let stream: MediaStream | null = null;
      let stopped = false;
      let timerId: number | null = null;
      let torchOn = false;

      const vid = root.querySelector('#bar-vid') as HTMLVideoElement;
      const overlay = root.querySelector('#bar-overlay') as HTMLElement;
      const statusEl = root.querySelector('#bar-status') as HTMLElement;
      const fallbackEl = root.querySelector('#bar-fallback') as HTMLElement;
      const errMsgEl = root.querySelector('#bar-err-msg') as HTMLElement;
      const manual = root.querySelector('#bar-manual') as HTMLInputElement;
      const fileInput = root.querySelector('#bar-file') as HTMLInputElement;
      const torchBtn = root.querySelector('#bar-torch-btn') as HTMLButtonElement;

      const reader = createZxingReader();
      const workCanvas = document.createElement('canvas');
      const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

      const cleanup = () => {
        stopped = true;
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
        if (stream) {
          stream.getTracks().forEach((tr) => tr.stop());
          stream = null;
        }
        vid.srcObject = null;
      };

      const finishWithCode = (raw: string) => {
        const cleaned = raw.trim();
        if (!cleaned || stopped) return;
        try {
          navigator.vibrate?.(70);
        } catch {
          // ignore
        }
        cleanup();
        close();
        opts.onDetected(cleaned);
      };

      // Only auto-focus manual input on desktop so mobile keyboard does NOT pop up and hide the camera!
      const isDesktopPointer =
        typeof window !== 'undefined' &&
        window.innerWidth >= 960 &&
        window.matchMedia?.('(pointer: fine)').matches;
      if (isDesktopPointer) {
        setTimeout(() => manual?.focus(), 80);
      }

      root.querySelector('#bar-manual-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (manual.value.trim()) {
          finishWithCode(manual.value);
        }
      });

      const triggerPhotoPick = () => {
        fileInput.value = '';
        fileInput.click();
      };
      root.querySelector('#bar-photo-btn')?.addEventListener('click', triggerPhotoPick);
      root.querySelector('#bar-photo-btn2')?.addEventListener('click', triggerPhotoPick);

      fileInput.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        statusEl.textContent = isNe ? '🔍 फोटोमा बारकोड खोजिँदैछ...' : '🔍 Reading barcode from photo...';
        statusEl.style.display = 'block';
        try {
          const detected = await decodeImageFile(f, reader);
          if (detected) {
            finishWithCode(detected);
          } else {
            statusEl.textContent = isNe
              ? '⚠ बारकोड भेटिएन। स्पष्ट फोटो खिच्नुहोस् वा नम्बर टाइप गर्नुहोस्।'
              : '⚠ No barcode detected in photo. Try a sharper close-up or enter manually.';
          }
        } catch {
          statusEl.textContent = isNe ? '⚠ फोटो पढ्न सकिएन।' : '⚠ Could not process photo.';
        }
      });

      const startCamera = async () => {
        cleanup();
        stopped = false;
        fallbackEl.style.display = 'none';
        overlay.style.display = 'flex';
        statusEl.style.display = 'block';
        statusEl.textContent = isNe ? '📷 क्यामेरा खुल्दैछ...' : '📷 Starting camera...';

        if (!navigator.mediaDevices?.getUserMedia) {
          overlay.style.display = 'none';
          statusEl.style.display = 'none';
          errMsgEl.textContent = isNe
            ? 'लाइभ क्यामेरा उपलब्ध छैन (HTTPS आवश्यक)। तलको "फोटो बाट स्क्यान" प्रयोग गर्नुहोस्।'
            : 'Live camera unavailable (requires HTTPS). Use "Scan via Camera Photo" below.';
          fallbackEl.style.display = 'flex';
          return;
        }

        const constraintAttempts: MediaStreamConstraints[] = [
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
          { video: { facingMode: 'environment' }, audio: false },
          { video: true, audio: false },
        ];

        let lastErr: unknown = null;
        for (const c of constraintAttempts) {
          try {
            stream = await navigator.mediaDevices.getUserMedia(c);
            break;
          } catch (e) {
            lastErr = e;
          }
        }

        if (stopped) {
          stream?.getTracks().forEach((tr) => tr.stop());
          stream = null;
          return;
        }

        if (!stream) {
          overlay.style.display = 'none';
          statusEl.style.display = 'none';
          const errName = (lastErr as { name?: string })?.name || '';
          errMsgEl.textContent =
            errName === 'NotAllowedError'
              ? isNe
                ? 'क्यामेरा अनुमति (Permission) बन्द छ। ब्राउजर सेटिङमा क्यामेरा Allow गर्नुहोस् वा "फोटो बाट स्क्यान" प्रयोग गर्नुहोस्।'
                : 'Camera permission was blocked. Allow camera access or tap "Scan via Camera Photo".'
              : isNe
              ? 'क्यामेरा खुल्न सकेन। "फोटो बाट स्क्यान" वा तल बारकोड नम्बर प्रयोग गर्नुहोस्।'
              : 'Could not start live camera. Tap "Scan via Camera Photo" or type the barcode below.';
          fallbackEl.style.display = 'flex';
          return;
        }

        try {
          vid.playsInline = true;
          vid.muted = true;
          vid.autoplay = true;
          vid.srcObject = stream;
          await vid.play();
        } catch {
          // On some iOS versions play() resolves after metadata
          await new Promise<void>((res) => {
            vid.onloadedmetadata = () => {
              vid.play().catch(() => {}).finally(() => res());
            };
            setTimeout(res, 600);
          });
        }

        // Check flashlight / torch capability on rear mobile camera
        const videoTrack = stream.getVideoTracks()[0];
        const caps = (videoTrack?.getCapabilities?.() as { torch?: boolean } | undefined) || {};
        if (caps.torch) {
          torchBtn.style.display = 'inline-flex';
          torchBtn.onclick = async () => {
            torchOn = !torchOn;
            try {
              await videoTrack.applyConstraints({ advanced: [{ torch: torchOn } as MediaTrackConstraintSet] });
              torchBtn.classList.toggle('btn-primary', torchOn);
              torchBtn.classList.toggle('btn-outline', !torchOn);
            } catch {
              torchOn = false;
            }
          };
        }

        statusEl.textContent = isNe ? '✓ बारकोड क्यामेरा अगाडि राख्नुहोस्...' : '✓ Point camera at medicine barcode...';

        const BD = (window as any).BarcodeDetector;
        let nativeDet: any = null;
        if (BD) {
          try {
            nativeDet = new BD({
              formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'code_93', 'upc_a', 'upc_e', 'itf', 'qr_code'],
            });
          } catch {
            nativeDet = null;
          }
        }

        let tickCount = 0;
        const scanTick = async () => {
          if (stopped) return;
          if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
            try {
              // 1. Native BarcodeDetector (Android Chrome / Desktop Chrome)
              if (nativeDet) {
                const res = await nativeDet.detect(vid);
                if (res?.[0]?.rawValue) {
                  finishWithCode(String(res[0].rawValue));
                  return;
                }
              }

              // 2. Universal @zxing/library canvas decode (iOS Safari, Firefox, ALL browsers!)
              if (workCtx) {
                const vw = vid.videoWidth;
                const vh = vid.videoHeight;
                const targetW = Math.min(720, vw);
                const targetH = Math.max(1, Math.round((vh * targetW) / vw));

                // Alternate between center strip (fast & high contrast for 1D barcodes) and full frame (for QR)
                if (tickCount % 3 !== 2) {
                  const stripY = Math.round(vh * 0.22);
                  const stripH = Math.max(1, Math.round(vh * 0.56));
                  const outH = Math.max(1, Math.round((stripH * targetW) / vw));
                  workCanvas.width = targetW;
                  workCanvas.height = outH;
                  workCtx.drawImage(vid, 0, stripY, vw, stripH, 0, 0, targetW, outH);
                } else {
                  workCanvas.width = targetW;
                  workCanvas.height = targetH;
                  workCtx.drawImage(vid, 0, 0, targetW, targetH);
                }
                tickCount++;

                const decoded = decodeCanvasWithZxing(reader, workCanvas);
                if (decoded) {
                  finishWithCode(decoded);
                  return;
                }
              }
            } catch {
              // keep scanning
            }
          }
          if (!stopped) {
            timerId = window.setTimeout(scanTick, 180);
          }
        };

        timerId = window.setTimeout(scanTick, 250);
      };

      root.querySelector('#bar-retry-btn')?.addEventListener('click', () => startCamera());

      const obs = new MutationObserver(() => {
        if (!document.body.contains(root)) {
          cleanup();
          obs.disconnect();
        }
      });
      obs.observe(document.body, { childList: true });

      startCamera();
    },
  });
}
