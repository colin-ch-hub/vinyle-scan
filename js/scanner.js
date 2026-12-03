// Camera barcode scanner. Uses the browser's native BarcodeDetector when it
// supports EAN/UPC (Chrome on Android, for instance); otherwise loads a
// ZXing WebAssembly ponyfill with the same API (needed on iOS, Firefox, desktop).

const PONYFILL_URL = 'https://fastly.jsdelivr.net/npm/barcode-detector@3.2.5/dist/es/ponyfill.js';
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];

let detectorPromise;

async function createDetector() {
  if ('BarcodeDetector' in globalThis) {
    try {
      const supported = await globalThis.BarcodeDetector.getSupportedFormats();
      const formats = FORMATS.filter((f) => supported.includes(f));
      if (formats.length) return new globalThis.BarcodeDetector({ formats });
    } catch {
      // fall through to the ponyfill
    }
  }
  const { BarcodeDetector } = await import(PONYFILL_URL);
  return new BarcodeDetector({ formats: FORMATS });
}

export function getDetector() {
  detectorPromise ??= createDetector().catch((err) => {
    detectorPromise = undefined;
    throw err;
  });
  return detectorPromise;
}

export class Scanner {
  /**
   * @param {HTMLVideoElement} video
   * @param {(code: string) => void} onCode called once per newly seen code
   */
  constructor(video, onCode) {
    this.video = video;
    this.onCode = onCode;
    this.stream = null;
    this.running = false;
    this.lastCode = '';
    this.lastAt = 0;
  }

  get torchSupported() {
    const track = this.stream?.getVideoTracks()[0];
    return Boolean(track?.getCapabilities?.().torch);
  }

  async start() {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This browser cannot open the camera. Camera access needs HTTPS (or localhost).');
    }
    const detector = await getDetector();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    this.video.srcObject = this.stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play();
    this.running = true;
    this.#loop(detector);
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  async setTorch(on) {
    const track = this.stream?.getVideoTracks()[0];
    if (track) await track.applyConstraints({ advanced: [{ torch: on }] });
  }

  async #loop(detector) {
    while (this.running) {
      if (this.video.readyState >= 2) {
        try {
          const codes = await detector.detect(this.video);
          const value = codes[0]?.rawValue;
          const now = Date.now();
          // Ignore the same code for a few seconds so one sleeve gives one lookup.
          if (value && (value !== this.lastCode || now - this.lastAt > 4000)) {
            this.lastCode = value;
            this.lastAt = now;
            this.onCode(value);
          } else if (value) {
            this.lastAt = now;
          }
        } catch {
          // A frame can fail to decode; keep going.
        }
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}
