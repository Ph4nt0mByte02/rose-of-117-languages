import * as THREE from 'three';

export type PhaseId = 'bud' | 'stem' | 'bloom' | 'quote';

export interface PhaseInfo {
  id: PhaseId;
  label: string;
  startSec: number;
}

export const TOTAL_DURATION = 25.0;

export const PHASES: PhaseInfo[] = [
  { id: 'bud', label: 'bud', startSec: 0.0 },
  { id: 'stem', label: 'stem', startSec: 3.0 },
  { id: 'bloom', label: 'bloom', startSec: 5.5 },
  { id: 'quote', label: 'quote', startSec: 23.5 },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function quintic(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

interface CameraKeyframe {
  time: number;
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

const CAMERA_KEYFRAMES: CameraKeyframe[] = [
  // Act 1: gather (00:00 -> 00:04) - centered frontal establishing shot as cosmic phrases converge
  { time: 0.0, pos: new THREE.Vector3(0.0, 0.2, 12.2), target: new THREE.Vector3(0.0, 0.0, 0.0) },
  { time: 2.2, pos: new THREE.Vector3(0.45, -0.3, 10.6), target: new THREE.Vector3(0.0, -0.1, 0.0) },
  { time: 3.8, pos: new THREE.Vector3(1.1, -1.5, 8.2), target: new THREE.Vector3(0.0, -1.4, 0.0) },

  // Act 2: sculpt (00:03.8 -> 00:06.5) - graceful rise from boots & legs up toward torso
  { time: 5.5, pos: new THREE.Vector3(1.85, 0.25, 7.6), target: new THREE.Vector3(0.0, 0.1, 0.0) },

  // Act 3a: reveal (00:06.5 -> 00:09.5) - 3/4 portrait showcase as true colors bloom
  { time: 8.8, pos: new THREE.Vector3(1.65, 1.65, 6.2), target: new THREE.Vector3(0.0, 1.45, 0.0) },

  // Act 3b: intimate close-up gliding across the face & upper knit sweater
  { time: 10.6, pos: new THREE.Vector3(-0.35, 2.75, 2.45), target: new THREE.Vector3(0.0, 2.65, 0.22) },

  // Act 3c: macro typography pass sweeping past face, shoulders, and hands
  { time: 12.6, pos: new THREE.Vector3(0.65, 1.65, 2.85), target: new THREE.Vector3(0.0, 1.55, 0.25) },
  { time: 14.5, pos: new THREE.Vector3(-0.85, 0.45, 3.15), target: new THREE.Vector3(-0.1, 0.35, 0.22) },

  // Act 3d: dramatic 3/4 sculptural angle showing depth relief
  { time: 16.5, pos: new THREE.Vector3(-2.6, -0.25, 7.4), target: new THREE.Vector3(0.0, -0.1, 0.0) },
  { time: 18.5, pos: new THREE.Vector3(2.2, 0.55, 8.8), target: new THREE.Vector3(0.0, 0.0, 0.0) },

  // Act 3e: regal frontal hero portrait settle
  { time: 21.0, pos: new THREE.Vector3(0.8, 0.2, 10.4), target: new THREE.Vector3(0.0, -0.05, 0.0) },
  { time: 23.2, pos: new THREE.Vector3(-0.25, 0.15, 11.2), target: new THREE.Vector3(0.0, -0.1, 0.0) },

  // Act 4: quote settle — full-body portrait framed cleanly above the quote
  { time: 25.0, pos: new THREE.Vector3(0.0, 0.1, 11.6), target: new THREE.Vector3(0.0, -0.15, 0.0) },
];

const posCurve = new THREE.CatmullRomCurve3(
  CAMERA_KEYFRAMES.map((k) => k.pos),
  false,
  'catmullrom',
  0.42
);

const targetCurve = new THREE.CatmullRomCurve3(
  CAMERA_KEYFRAMES.map((k) => k.target),
  false,
  'catmullrom',
  0.42
);

/**
 * Maps elapsed seconds [0..25] to normalized curve parameter u [0..1]
 * matching the exact keyframe timestamps smoothly.
 */
function timeToCurveU(elapsed: number): number {
  const t = clamp(elapsed, 0, TOTAL_DURATION);
  const n = CAMERA_KEYFRAMES.length;
  for (let i = 0; i < n - 1; i++) {
    const k0 = CAMERA_KEYFRAMES[i];
    const k1 = CAMERA_KEYFRAMES[i + 1];
    if (t <= k1.time) {
      const local = (t - k0.time) / Math.max(0.0001, k1.time - k0.time);
      const u0 = i / (n - 1);
      const u1 = (i + 1) / (n - 1);
      return u0 + (u1 - u0) * local;
    }
  }
  return 1.0;
}

export interface TimelineSnapshot {
  elapsed: number;
  progress: number; // 0..1
  activePhase: PhaseId;
  gatherProgress: number; // 0..1
  stemProgress: number; // 0..1
  bloomProgress: number; // 0..1
  macroDim: number; // 0..1
  sentenceCount: number; // 0..22186
  languageCount: number; // 0..117
  quoteOpacity: number; // 0..1
  isComplete: boolean;
}

export function evaluateTimeline(elapsedRaw: number): TimelineSnapshot {
  const elapsed = clamp(elapsedRaw, 0, TOTAL_DURATION);
  const progress = elapsed / TOTAL_DURATION;

  let activePhase: PhaseId = 'bud';
  if (elapsed >= 23.5) activePhase = 'quote';
  else if (elapsed >= 5.5) activePhase = 'bloom';
  else if (elapsed >= 3.0) activePhase = 'stem';

  // Shader morphing curves
  // Act 1 (0 -> 4.2s): petals gather from cosmic drift into tight glowing ovoid bud
  const gatherProgress = 0.12 + 0.88 * quintic(elapsed / 4.25);

  // Act 2 (2.5 -> 5.5s): emerald stem crystallizes downward + leaves & sepals emerge
  const stemProgress = quintic((elapsed - 2.4) / 3.15);

  // Act 3 (5.35 -> 11.75s): outer-to-inner petal-by-petal outward unfurling
  const bloomProgress = quintic((elapsed - 5.35) / 6.4);

  // Macro depth separation peaks during 10.5s -> 14.5s showcase
  const macroIn = smoothstep(10.0, 11.2, elapsed);
  const macroOut = 1.0 - smoothstep(14.0, 15.6, elapsed);
  const macroDim = macroIn * macroOut;

  // Counters:
  // sentences: 0 -> ~20,500 by 4.0s, then climbs to 22,186 by 6.8s and locks
  let sentenceCount = 0;
  if (elapsed <= 4.0) {
    sentenceCount = Math.round(20500 * Math.pow(smoothstep(0.0, 4.0, elapsed), 0.78));
  } else if (elapsed <= 6.8) {
    sentenceCount = Math.round(20500 + (22186 - 20500) * smoothstep(4.0, 6.8, elapsed));
  } else {
    sentenceCount = 22186;
  }

  // languages: swiftly counts 1 -> 117 by 2.8s
  const languageCount = elapsed <= 0.05 ? 1 : Math.min(117, Math.round(1 + 116 * smoothstep(0.05, 2.8, elapsed)));

  // Poetic quote fade-in during Act 4 (23.5s -> 25.0s)
  const quoteOpacity = smoothstep(23.5, 25.0, elapsed);

  return {
    elapsed,
    progress,
    activePhase,
    gatherProgress,
    stemProgress,
    bloomProgress,
    macroDim,
    sentenceCount,
    languageCount,
    quoteOpacity,
    isComplete: elapsed >= TOTAL_DURATION,
  };
}

export function sampleCameraCurve(
  elapsed: number,
  outPos: THREE.Vector3,
  outTarget: THREE.Vector3
): void {
  const u = timeToCurveU(elapsed);
  posCurve.getPointAt(u, outPos);
  targetCurve.getPointAt(u, outTarget);
}
