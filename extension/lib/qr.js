// QR helpers for extension pages and the offline signer page.
// Needs the classic scripts vendor/qrcode.js (global `qrcode`) and
// vendor/jsQR.js (global `jsQR`) loaded first.

// Draw one QR code (UR parts are uppercase -> alphanumeric mode).
export function drawQR(canvas, text, { size = 320 } = {}) {
  const qr = globalThis.qrcode(0, "L");
  qr.addData(text, /^[0-9A-Z $%*+\-./:]*$/.test(text) ? "Alphanumeric" : "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const cell = Math.max(1, Math.floor(size / (n + 2 * quiet)));
  const px = cell * (n + 2 * quiet);
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
    }
  }
  return n;
}

// Cycle through UR parts on a canvas. Returns {stop, frame}.
export function animateQR(canvas, parts, { fps = 6, size = 320, onFrame } = {}) {
  let i = 0;
  const show = () => { const n = drawQR(canvas, parts[i % parts.length], { size }); onFrame?.(i % parts.length, n); i++; };
  show();
  const timer = parts.length > 1 ? setInterval(show, 1000 / fps) : null;
  return { stop: () => clearInterval(timer), get frame() { return (i - 1) % parts.length; } };
}

// Read QR codes from an ImageData (used for camera frames and for self-tests).
export function readQR(imageData) {
  const r = globalThis.jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: "dontInvert" });
  return r ? r.data : null;
}

// Scan with the camera: calls onText for every distinct code seen until stop().
export async function startScanner(video, onText) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  video.srcObject = stream;
  video.setAttribute("playsinline", "");
  await video.play();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let last = null;
  let running = true;
  const tick = () => {
    if (!running) return;
    if (video.readyState >= 2 && video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0);
      const text = readQR(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (text && text !== last) { last = text; onText(text); }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => { running = false; for (const t of stream.getTracks()) t.stop(); video.srcObject = null; };
}
