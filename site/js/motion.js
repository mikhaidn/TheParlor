// How cards move (design: Parlor Daily canvas → "Lab · Drag & motion").
// One place for the numbers, so Parlor Lab can tune them later.
//
//  · While you drag, the card tilts with your sideways speed (resting tilt from the design
//    system's .is-lifted, plus speed × liftMomentum, capped at maxTilt) and springs back as
//    you slow down. It pivots around your finger.
//  · A card you drag springs into place, overshooting a little before it settles.
//  · Cards that go home by themselves glide smoothly, one after another, never springy.
//  · Reduce motion: no tilt, no overshoot, no stagger (no animation at all, in fact).

export const MOTION = {
  liftMomentum: 16,      // degrees per px/ms of sideways drag speed
  maxTilt: 10,           // degrees either side of the resting tilt
  restTilt: -2,          // the design system's .is-lifted tilt; the drop starts from rest + momentum
  tiltFollow: 0.22,      // how fast the tilt chases its target each frame (0–1)
  dropMs: 260,           // a dragged card gliding into its pile
  dropOvershoot: 20,     // % past the target before it settles
  tapMs: 180,            // tap / keyboard moves and everything else that shifts
  autoMs: 280,           // a card going home by itself
  autoEase: 'cubic-bezier(0.45, 0, 0.25, 1)',
  autoStagger: 120,      // ms between cards going home (each card flies in turn: flyHome() in table.js)
  autoCascadeMax: 1400,  // a long run of cards going home never takes longer than this to start
  undoMs: 240,
};

/** A cubic-bezier that overshoots by roughly pct %. */
export function springEase(pct) {
  return pct > 0 ? `cubic-bezier(0.3, ${(1 + pct * 0.045).toFixed(3)}, 0.5, 1)` : 'cubic-bezier(0.2, 0, 0, 1)';
}

export const reduceMotion = () => document.documentElement.classList.contains('pl-reduce-motion');

/**
 * E-ink mode (unless Reduce motion is set On): no gliding, which smears on e-ink, but moves still show
 * as a few held frames, every card changing on the same beat so the screen refreshes cleanly.
 * INK_STEPS frames of INK_STEP_MS each, the last one being where the card lands.
 */
export const inkSteps = () => document.documentElement.hasAttribute('data-ink-steps');
export const INK_STEPS = 3;
export const INK_STEP_MS = 140;
export const INK_MS = INK_STEPS * INK_STEP_MS;
export const inkEase = `steps(${INK_STEPS}, jump-start)`;
