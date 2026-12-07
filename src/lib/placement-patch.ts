// ============================================================
// Placement "patch" pipeline — browser-only (canvas).
//
// Image models redraw the whole picture, so asking one to "keep the tattoo
// exactly where it is" on a full body photo is never reliable: in practice
// both models re-placed the tattoo at their own size, position and angle.
// So instead of handing the AI the whole photo:
//
//   1. cut a square patch around the tattoo out of the body photo, with the
//      tattoo drawn in at its exact spot (renderPatchInput),
//   2. the AI only makes that patch look like real ink on skin,
//   3. the result is pasted back into the untouched original photo at the
//      exact same rectangle, color-matched and feathered so only the tattoo
//      area is replaced (compositePatchResult).
//
// Everything outside the tattoo stays the original photo pixel-for-pixel, and
// the tattoo's position/size/rotation are fixed by the paste-back, not by the
// model. renderExactPreview is the no-AI version: the tattoo blended straight
// onto the photo at the exact editor placement.
// ============================================================

import { resolveImageSrc } from "@/lib/image-src";
import type { PlacementOverlay } from "@/components/placement/TattooPlacementEditor";

// Square on purpose: 1:1 is supported by every KEI model (and is the
// fallback createKeiTask uses), so the AI result always has exactly the
// patch's shape and maps back onto it without any stretching.
export interface PatchRegion {
  x: number; // top-left, in body-photo pixels
  y: number;
  size: number; // width = height, in body-photo pixels
}

// Side length of the patch sent to the AI — matches KEI's "1K" output.
const PATCH_OUTPUT_SIZE = 1024;
// The patch is this many times the tattoo's (rotated) bounding box, so the
// model sees enough surrounding skin to match lighting and texture.
const PATCH_CONTEXT_FACTOR = 1.8;

export const EXACT_PREVIEW_MODEL = "exact-overlay";

export function loadImage(src: string): Promise<HTMLImageElement> {
  const isLocal = src.startsWith("blob:") || src.startsWith("data:");
  const resolvedSrc = isLocal ? src : resolveImageSrc(src);
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!isLocal) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("An image failed to load for the placement preview."));
    img.src = resolvedSrc;
  });
}

function canvas2d(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't render the placement preview (no canvas support).");
  return [canvas, ctx];
}

// The tattoo's geometry in body-photo pixels.
function tattooGeometry(overlay: PlacementOverlay, photoW: number, photoH: number) {
  const cx = overlay.centerX * photoW;
  const cy = overlay.centerY * photoH;
  const tw = overlay.width * photoW;
  const th = overlay.height * photoH;
  const rad = (overlay.rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  // Axis-aligned bounding box of the rotated tattoo.
  const bw = tw * cos + th * sin;
  const bh = tw * sin + th * cos;
  return { cx, cy, tw, th, rad, bw, bh };
}

// Draws the tattoo exactly the way TattooPlacementEditor's composite does
// (multiply blend, so the design's white background disappears), into a
// context whose origin/scale map body-photo pixels via offset + scale.
function drawTattoo(
  ctx: CanvasRenderingContext2D,
  tattooImg: HTMLImageElement,
  overlay: PlacementOverlay,
  photoW: number,
  photoH: number,
  offsetX: number,
  offsetY: number,
  scale: number,
  alpha = 1
) {
  const g = tattooGeometry(overlay, photoW, photoH);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate((g.cx - offsetX) * scale, (g.cy - offsetY) * scale);
  ctx.rotate(g.rad);
  ctx.globalCompositeOperation = "multiply";
  ctx.drawImage(tattooImg, (-g.tw / 2) * scale, (-g.th / 2) * scale, g.tw * scale, g.th * scale);
  ctx.restore();
}

// Square region around the tattoo, kept inside the photo. Returns null when
// the tattoo is so large relative to the photo that no square patch inside
// the photo can contain it — the caller then falls back to whole-photo mode.
export function computePatchRegion(overlay: PlacementOverlay, photoW: number, photoH: number): PatchRegion | null {
  const g = tattooGeometry(overlay, photoW, photoH);
  if (!(g.bw > 0 && g.bh > 0)) return null;

  const wanted = Math.max(g.bw, g.bh) * PATCH_CONTEXT_FACTOR;
  const size = Math.round(Math.min(wanted, photoW, photoH));
  // Must at least contain the whole tattoo (plus a little skin for blending).
  if (size < Math.max(g.bw, g.bh) * 1.1) return null;

  const x = Math.round(Math.min(Math.max(g.cx - size / 2, 0), photoW - size));
  const y = Math.round(Math.min(Math.max(g.cy - size / 2, 0), photoH - size));
  return { x, y, size };
}

// The AI's input: the patch of the body photo, upscaled to 1024², with the
// tattoo drawn in at full design resolution (sharper than cropping the
// already-downscaled composite).
export function renderPatchInput(
  bodyImg: HTMLImageElement,
  tattooImg: HTMLImageElement,
  overlay: PlacementOverlay,
  region: PatchRegion
): string {
  const photoW = bodyImg.naturalWidth;
  const photoH = bodyImg.naturalHeight;
  const scale = PATCH_OUTPUT_SIZE / region.size;
  const [canvas, ctx] = canvas2d(PATCH_OUTPUT_SIZE, PATCH_OUTPUT_SIZE);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bodyImg, region.x, region.y, region.size, region.size, 0, 0, PATCH_OUTPUT_SIZE, PATCH_OUTPUT_SIZE);
  drawTattoo(ctx, tattooImg, overlay, photoW, photoH, region.x, region.y, scale);
  return canvas.toDataURL("image/jpeg", 0.95);
}

// Soft-edged mask (region-sized) covering the tattoo's rotated rectangle plus
// a margin. Feathering uses shadowBlur — supported by every browser, unlike
// ctx.filter (missing in older Safari).
function buildMask(overlay: PlacementOverlay, photoW: number, photoH: number, region: PatchRegion): HTMLCanvasElement {
  const g = tattooGeometry(overlay, photoW, photoH);
  const longSide = Math.max(g.tw, g.th);
  const feather = Math.max(3, longSide * 0.05);
  // Margin past the tattoo edge: the feather must finish fading in *before*
  // reaching the ink, so the tattoo itself is always fully replaced.
  const pad = feather * 2 + longSide * 0.04;
  const halfW = g.tw / 2 + pad;
  const halfH = g.th / 2 + pad;
  const cos = Math.cos(g.rad);
  const sin = Math.sin(g.rad);
  const centerX = g.cx - region.x;
  const centerY = g.cy - region.y;
  const corners = [
    [-halfW, -halfH],
    [halfW, -halfH],
    [halfW, halfH],
    [-halfW, halfH],
  ].map(([px, py]) => [centerX + px * cos - py * sin, centerY + px * sin + py * cos]);

  const [mask, ctx] = canvas2d(region.size, region.size);
  // Draw the shape far off-canvas and let only its blurred shadow land on
  // the canvas — the classic portable way to get a feathered fill.
  const shift = region.size * 2 + 1000;
  ctx.shadowColor = "#000";
  ctx.shadowBlur = feather * 2;
  ctx.shadowOffsetX = shift;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px - shift, py) : ctx.lineTo(px - shift, py)));
  ctx.closePath();
  ctx.fill();
  return mask;
}

// Per-channel gain that makes the AI patch's surrounding skin match the
// original photo's, measured only where the original stays visible (outside
// the mask) — so any overall color/brightness drift by the model doesn't
// show up as a visible box around the tattoo.
function colorGains(original: ImageData, result: ImageData, mask: ImageData): [number, number, number] {
  const sumO = [0, 0, 0];
  const sumR = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < original.data.length; i += 4) {
    if (mask.data[i + 3] > 3) continue;
    for (let c = 0; c < 3; c++) {
      sumO[c] += original.data[i + c];
      sumR[c] += result.data[i + c];
    }
    count++;
  }
  if (count < 400) return [1, 1, 1];
  return [0, 1, 2].map((c) => {
    if (sumR[c] <= 0) return 1;
    return Math.min(1.2, Math.max(0.83, sumO[c] / sumR[c]));
  }) as [number, number, number];
}

// Final image: the original photo, with only the tattoo area replaced by the
// AI's rendering of it — pasted back at the exact rectangle it was cut from.
export async function compositePatchResult(
  bodyImg: HTMLImageElement,
  resultDataUrl: string,
  overlay: PlacementOverlay,
  region: PatchRegion
): Promise<string> {
  const photoW = bodyImg.naturalWidth;
  const photoH = bodyImg.naturalHeight;
  const resultImg = await loadImage(resultDataUrl);

  // AI result, scaled back down to the patch's real size.
  const [patch, patchCtx] = canvas2d(region.size, region.size);
  patchCtx.imageSmoothingQuality = "high";
  patchCtx.drawImage(resultImg, 0, 0, region.size, region.size);

  // The same region of the untouched original, for color matching.
  const [, origCtx] = canvas2d(region.size, region.size);
  origCtx.drawImage(bodyImg, region.x, region.y, region.size, region.size, 0, 0, region.size, region.size);

  const mask = buildMask(overlay, photoW, photoH, region);
  const maskData = mask.getContext("2d")!.getImageData(0, 0, region.size, region.size);
  const patchData = patchCtx.getImageData(0, 0, region.size, region.size);
  const [gr, gg, gb] = colorGains(origCtx.getImageData(0, 0, region.size, region.size), patchData, maskData);
  if (gr !== 1 || gg !== 1 || gb !== 1) {
    const d = patchData.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.min(255, d[i] * gr);
      d[i + 1] = Math.min(255, d[i + 1] * gg);
      d[i + 2] = Math.min(255, d[i + 2] * gb);
    }
    patchCtx.putImageData(patchData, 0, 0);
  }

  // Keep only the masked (tattoo) area of the AI patch.
  patchCtx.globalCompositeOperation = "destination-in";
  patchCtx.drawImage(mask, 0, 0);

  const [out, outCtx] = canvas2d(photoW, photoH);
  outCtx.drawImage(bodyImg, 0, 0, photoW, photoH);
  outCtx.drawImage(patch, region.x, region.y);
  return out.toDataURL("image/jpeg", 0.92);
}

// No-AI preview: the tattoo blended onto the photo at exactly the editor's
// placement. Slightly under full opacity so skin texture shows through the
// ink, like a real tattoo rather than a sticker.
export function renderExactPreview(bodyImg: HTMLImageElement, tattooImg: HTMLImageElement, overlay: PlacementOverlay): string {
  const photoW = bodyImg.naturalWidth;
  const photoH = bodyImg.naturalHeight;
  const [canvas, ctx] = canvas2d(photoW, photoH);
  ctx.drawImage(bodyImg, 0, 0, photoW, photoH);
  drawTattoo(ctx, tattooImg, overlay, photoW, photoH, 0, 0, 1, 0.9);
  return canvas.toDataURL("image/jpeg", 0.92);
}

// ── Patch context, kept per session so a reload mid-generation can still
// paste the AI's patches back (the job lives on the server; the geometry
// only exists here). Browser-local, cleared once used. ──
export interface PatchContext {
  bodyPhotoUrl: string; // hosted URL — a blob: URL wouldn't survive a reload
  tattooImageUrl: string;
  overlay: PlacementOverlay;
  region: PatchRegion | null; // null = whole-photo fallback, nothing to paste back
}

const contextKey = (sessionId: string) => `cleo-placement-patch:${sessionId}`;

export function savePatchContext(sessionId: string, ctx: PatchContext) {
  try {
    localStorage.setItem(contextKey(sessionId), JSON.stringify(ctx));
  } catch {
    // Storage full/blocked — only affects resuming after a reload.
  }
}

export function loadPatchContext(sessionId: string): PatchContext | null {
  try {
    const raw = localStorage.getItem(contextKey(sessionId));
    return raw ? (JSON.parse(raw) as PatchContext) : null;
  } catch {
    return null;
  }
}

export function clearPatchContext(sessionId: string) {
  try {
    localStorage.removeItem(contextKey(sessionId));
  } catch {
    // ignore
  }
}
