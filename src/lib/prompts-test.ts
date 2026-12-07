// ============================================================
// CLEOPATRA INK STUDIO — Placement Prompts (minimal test version)
// Same lesson learned in prompts-rework.ts: long constraint lists and
// ALL-CAPS "critical" blocks measurably made results worse — a short,
// direct instruction got better fidelity from the image model. This file
// applies that same idea to body-placement composites, as a side-by-side
// test against the full-length versions in prompts.ts.
// ============================================================

export type SurfaceType = "flat" | "face" | "hand";

export const SURFACE_TYPES: readonly SurfaceType[] = ["flat", "hand", "face"];

export function isSurfaceType(v: unknown): v is SurfaceType {
  return typeof v === "string" && (SURFACE_TYPES as readonly string[]).includes(v);
}

// Whole-word matches only — a plain substring test used to read "forearm"
// and "heart" as face placements because both contain "ear".
export function classifySurface(targetBodyArea: string): SurfaceType {
  const a = (targetBodyArea || "").toLowerCase();
  if (/\b(face|nose|cheeks?|forehead|chin|jaw|jawline|temples?|eyelids?|eyebrows?|ears?|earlobes?|lips?)\b/.test(a)) return "face";
  if (/\b(hands?|fingers?|knuckles?|palms?|thumbs?)\b/.test(a)) return "hand";
  return "flat";
}

// ── Standard mode — no composite editor, just the design (+ optional body photo) ──
export function buildPlacementPrompt(placementDescription: string, hasBodyPhoto: boolean): string {
  const where = placementDescription.trim() || "the most fitting visible spot";
  return hasBodyPhoto
    ? `Image 1 is a tattoo design on a white background — treat white as transparent. Image 2 is a photo of a person. Realistically tattoo this design onto their ${where}, following the skin's natural curves and lighting.`
    : `Image 1 is a tattoo design on a white background — treat white as transparent. Generate a realistic photo of a person with this tattooed on their ${where}.`;
}

// Exact position of the overlay in Image 1, as fractions (0–1) of the photo.
export interface OverlayPosition {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  rotation: number; // degrees clockwise
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

// One short sentence stating the placement as grid coordinates, so the size
// and spot are explicit numbers rather than something the model estimates
// from the overlay alone.
function describeOverlay(o?: OverlayPosition): string {
  if (!o) return "";
  const angle = Math.round(o.rotation);
  const rotated = angle === 0 ? "" : `, rotated ${Math.abs(angle)}° ${angle > 0 ? "clockwise" : "counter-clockwise"}`;
  return ` In Image 1 the tattoo is centered ${pct(o.centerX)} from the left and ${pct(o.centerY)} from the top, ${pct(o.width)} of the image width and ${pct(o.height)} of its height${rotated}.`;
}

// ── Patch mode — the AI only sees a close-up around the tattoo, which the
// browser then pastes back into the original photo at the exact spot (see
// src/lib/placement-patch.ts). So this only asks for realism, never placement.
export function buildPatchPrompt(surface: SurfaceType): string {
  const curves = surface === "flat" ? "" : `, following the ${surface}'s natural curves`;
  return `This is a close-up photo of skin with a tattoo design laid over it. Make it look like a real, healed tattoo inked into the skin — natural ink texture, matching the skin's lighting and contours${curves}. Keep the tattoo's exact position, size, angle and design, and keep the rest of the photo unchanged.`;
}

// ── Composite mode — flat body parts (arm, back, chest, leg, etc.) ──
export function buildCompositePrompt(overlay?: OverlayPosition): string {
  return `Image 1 is a body photo with a tattoo design overlaid at the exact spot and size it should be inked. Image 2 is the clean tattoo design. Image 3 is the original body photo.${describeOverlay(overlay)} Render a realistic photo of the tattoo naturally inked onto the skin, keeping exactly that position, size, and angle — same pose, background, and crop as Image 3.`;
}

// ── Composite mode — hand or face (needs to wrap curves/creases) ──
export function buildCompositePromptForComplexAnatomy(surface: "face" | "hand", overlay?: OverlayPosition): string {
  return `Image 1 is a ${surface} photo with a tattoo design overlaid at the exact spot and size it should be inked. Image 2 is the clean tattoo design. Image 3 is the original ${surface} photo.${describeOverlay(overlay)} Render a realistic photo of the tattoo naturally inked onto the skin, keeping exactly that position, size, and angle, wrapped around the ${surface}'s natural curves — same pose, background, and crop as Image 3.`;
}
