import * as THREE from 'three';
import type { PhraseAtlasEntry } from './textAtlas';
import type { PackedAttributeBuffers, RoseGeometryData, RoseInstanceMetadata } from './roseGeometry';

export const PART_PORTRAIT = 0.0; // Front sculpted typography
export const PART_CONTOUR = 1.0;  // Back shell typography
export const PART_RIM = 2.0;      // 3D side-edge contour ribbon

export interface PhotoGeometryResult extends RoseGeometryData {
  photoTexture: THREE.Texture;
  backPhotoTexture: THREE.Texture;
  coreGeometry: THREE.BufferGeometry;
  worldWidth: number;
  worldHeight: number;
  totalCount: number;
}

function createBufferSet(count: number): PackedAttributeBuffers {
  return {
    count,
    uvRect: new Float32Array(count * 4),
    scatterPosScale: new Float32Array(count * 4),
    budPosAspect: new Float32Array(count * 4),
    budRot: new Float32Array(count * 4),
    bloomPosLayer: new Float32Array(count * 4),
    bloomRot: new Float32Array(count * 4),
    colorPart: new Float32Array(count * 4),
    budColorSeed: new Float32Array(count * 4),
    timing: new Float32Array(count * 2),
  };
}

function createRng(seed = 2026117) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

const C_BUD_DEEP = new THREE.Color('#5a1436');
const C_BUD_ROSE = new THREE.Color('#d9467a');
const C_BUD_BLUSH = new THREE.Color('#ffc4d8');
const C_BUD_WHITE = new THREE.Color('#fff2f6');

interface RawInstance {
  entry: PhraseAtlasEntry;
  sx: number; sy: number; sz: number;
  quadScale: number;
  bx: number; by: number; bz: number;
  bqx: number; bqy: number; bqz: number; bqw: number;
  fx: number; fy: number; fz: number;
  layerIndex: number;
  fqx: number; fqy: number; fqz: number; fqw: number;
  cr: number; cg: number; cb: number;
  partType: number;
  br: number; bg: number; bb: number;
  seed: number;
  gatherDelay: number;
  bloomDelay: number;
}

function packInstances(items: RawInstance[]): PackedAttributeBuffers {
  const buf = createBufferSet(items.length);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const i4 = i * 4;
    const i2 = i * 2;
    buf.uvRect[i4] = it.entry.uvRect[0];
    buf.uvRect[i4 + 1] = it.entry.uvRect[1];
    buf.uvRect[i4 + 2] = it.entry.uvRect[2];
    buf.uvRect[i4 + 3] = it.entry.uvRect[3];

    buf.scatterPosScale[i4] = it.sx;
    buf.scatterPosScale[i4 + 1] = it.sy;
    buf.scatterPosScale[i4 + 2] = it.sz;
    buf.scatterPosScale[i4 + 3] = it.quadScale;

    buf.budPosAspect[i4] = it.bx;
    buf.budPosAspect[i4 + 1] = it.by;
    buf.budPosAspect[i4 + 2] = it.bz;
    buf.budPosAspect[i4 + 3] = it.entry.aspect;

    buf.budRot[i4] = it.bqx;
    buf.budRot[i4 + 1] = it.bqy;
    buf.budRot[i4 + 2] = it.bqz;
    buf.budRot[i4 + 3] = it.bqw;

    buf.bloomPosLayer[i4] = it.fx;
    buf.bloomPosLayer[i4 + 1] = it.fy;
    buf.bloomPosLayer[i4 + 2] = it.fz;
    buf.bloomPosLayer[i4 + 3] = it.layerIndex;

    buf.bloomRot[i4] = it.fqx;
    buf.bloomRot[i4 + 1] = it.fqy;
    buf.bloomRot[i4 + 2] = it.fqz;
    buf.bloomRot[i4 + 3] = it.fqw;

    buf.colorPart[i4] = it.cr;
    buf.colorPart[i4 + 1] = it.cg;
    buf.colorPart[i4 + 2] = it.cb;
    buf.colorPart[i4 + 3] = it.partType;

    buf.budColorSeed[i4] = it.br;
    buf.budColorSeed[i4 + 1] = it.bg;
    buf.budColorSeed[i4 + 2] = it.bb;
    buf.budColorSeed[i4 + 3] = it.seed;

    buf.timing[i2] = it.gatherDelay;
    buf.timing[i2 + 1] = it.bloomDelay;
  }
  return buf;
}

/**
 * Builds a closed 3D sculpted relief mesh (front shell + rounded back shell)
 * recessed slightly beneath the typography layers so there are zero empty gaps,
 * giving full photographic clarity AND solid 360° 3D volume.
 */
function buildSculptedCoreMesh(
  alphaMask: Uint8Array,
  depthField: Float32Array,
  w: number,
  h: number,
  worldWidth: number,
  worldHeight: number
): THREE.BufferGeometry {
  const gx = 104;
  const gy = 310;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const sideAttr: number[] = []; // 1.0 = front, -1.0 = back
  const indices: number[] = [];

  const sampleAt = (ix: number, iy: number) => {
    const u = ix / (gx - 1);
    const v = 1.0 - iy / (gy - 1); // Three.js V=1 top, V=0 bottom
    const px = clamp(Math.round(u * (w - 1)), 0, w - 1);
    const py = clamp(Math.round((1.0 - v) * (h - 1)), 0, h - 1);
    const idx = py * w + px;
    const wx = (u - 0.5) * worldWidth;
    const wy = (v - 0.5) * worldHeight;
    const z = depthField[idx];
    return { u, v, px, py, wx, wy, z, opaque: alphaMask[idx] === 1 };
  };

  // Build front shell (+Z) and back shell (-Z)
  for (let side = 0; side < 2; side++) {
    const isFront = side === 0;
    const baseVert = positions.length / 3;
    const gridIdx = new Int32Array(gx * gy).fill(-1);

    for (let iy = 0; iy < gy; iy++) {
      for (let ix = 0; ix < gx; ix++) {
        const s = sampleAt(ix, iy);
        // Slightly inset Z so typography floats cleanly on top without Z-fighting
        const zVal = isFront ? Math.max(0.0, s.z - 0.032) : -Math.max(0.0, s.z * 0.82 - 0.032);
        const vId = positions.length / 3;
        gridIdx[iy * gx + ix] = vId;
        positions.push(s.wx, s.wy, zVal);
        normals.push(0, 0, isFront ? 1 : -1);
        uvs.push(s.u, s.v);
        sideAttr.push(isFront ? 1.0 : -1.0);
      }
    }

    // Add triangles only where at least 2 corners are opaque
    for (let iy = 0; iy < gy - 1; iy++) {
      for (let ix = 0; ix < gx - 1; ix++) {
        const s00 = sampleAt(ix, iy);
        const s10 = sampleAt(ix + 1, iy);
        const s01 = sampleAt(ix, iy + 1);
        const s11 = sampleAt(ix + 1, iy + 1);
        const count = (s00.opaque ? 1 : 0) + (s10.opaque ? 1 : 0) + (s01.opaque ? 1 : 0) + (s11.opaque ? 1 : 0);
        if (count < 2) continue;

        const a = baseVert + iy * gx + ix;
        const b = baseVert + iy * gx + (ix + 1);
        const c = baseVert + (iy + 1) * gx + ix;
        const d = baseVert + (iy + 1) * gx + (ix + 1);

        if (isFront) {
          indices.push(a, c, b);
          indices.push(b, c, d);
        } else {
          indices.push(a, b, c);
          indices.push(b, d, c);
        }
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('aSide', new THREE.Float32BufferAttribute(sideAttr, 1));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

export async function buildPhotoGeometryBuffers(
  atlasEntries: PhraseAtlasEntry[],
  imageUrl = '/subject_hq.png',
  depthUrl = '/subject_depth.png',
  backImageUrl = '/subject_back_hq.png'
): Promise<PhotoGeometryResult> {
  const [img, depthImg, backImg] = await Promise.all([
    loadImage(imageUrl),
    loadImage(depthUrl),
    loadImage(backImageUrl),
  ]);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  const cPhoto = document.createElement('canvas');
  cPhoto.width = w;
  cPhoto.height = h;
  const ctxP = cPhoto.getContext('2d', { willReadFrequently: true });
  if (!ctxP) throw new Error('Could not create 2D context for HQ photo');
  ctxP.drawImage(img, 0, 0, w, h);
  const photoData = ctxP.getImageData(0, 0, w, h).data;

  const cBack = document.createElement('canvas');
  cBack.width = w;
  cBack.height = h;
  const ctxB = cBack.getContext('2d');
  if (!ctxB) throw new Error('Could not create 2D context for HQ back photo');
  ctxB.drawImage(backImg, 0, 0, w, h);

  const cDepth = document.createElement('canvas');
  cDepth.width = w;
  cDepth.height = h;
  const ctxD = cDepth.getContext('2d', { willReadFrequently: true });
  if (!ctxD) throw new Error('Could not create 2D context for depth map');
  ctxD.drawImage(depthImg, 0, 0, w, h);
  const depthData = ctxD.getImageData(0, 0, w, h).data;

  const photoTexture = new THREE.CanvasTexture(cPhoto);
  photoTexture.flipY = true;
  photoTexture.colorSpace = THREE.SRGBColorSpace;
  photoTexture.minFilter = THREE.LinearMipmapLinearFilter;
  photoTexture.magFilter = THREE.LinearFilter;
  photoTexture.generateMipmaps = true;
  photoTexture.wrapS = THREE.ClampToEdgeWrapping;
  photoTexture.wrapT = THREE.ClampToEdgeWrapping;
  photoTexture.needsUpdate = true;

  const backPhotoTexture = new THREE.CanvasTexture(cBack);
  backPhotoTexture.flipY = true;
  backPhotoTexture.colorSpace = THREE.SRGBColorSpace;
  backPhotoTexture.minFilter = THREE.LinearMipmapLinearFilter;
  backPhotoTexture.magFilter = THREE.LinearFilter;
  backPhotoTexture.generateMipmaps = true;
  backPhotoTexture.wrapS = THREE.ClampToEdgeWrapping;
  backPhotoTexture.wrapT = THREE.ClampToEdgeWrapping;
  backPhotoTexture.needsUpdate = true;

  const totalPx = w * h;
  const alphaMask = new Uint8Array(totalPx);
  const depthField = new Float32Array(totalPx);

  for (let i = 0; i < totalPx; i++) {
    alphaMask[i] = photoData[i * 4 + 3] > 85 ? 1 : 0;
    depthField[i] = (depthData[i * 4] / 255) * 0.62;
  }

  const worldHeight = 7.2;
  const worldWidth = worldHeight * (w / h);
  const pxToWorldX = worldWidth / w;
  const pxToWorldY = worldHeight / h;

  const coreGeometry = buildSculptedCoreMesh(alphaMask, depthField, w, h, worldWidth, worldHeight);

  const rand = createRng(2026117);
  const frontItems: RawInstance[] = [];
  const backItems: RawInstance[] = [];
  const metadata: RoseInstanceMetadata[] = [];

  const tmpNormal = new THREE.Vector3();
  const tmpUp = new THREE.Vector3(0, 1, 0);
  const tmpRight = new THREE.Vector3();
  const tmpOrthoUp = new THREE.Vector3();
  const tmpMat = new THREE.Matrix4();
  const tmpBudQuat = new THREE.Quaternion();
  const tmpBloomQuat = new THREE.Quaternion();
  const tmpRollQuat = new THREE.Quaternion();
  const tmpBudColor = new THREE.Color();

  function sampleBudColor(idx: number, out: THREE.Color) {
    const r = photoData[idx * 4] / 255;
    const g = photoData[idx * 4 + 1] / 255;
    const b = photoData[idx * 4 + 2] / 255;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (l < 0.35) out.copy(C_BUD_DEEP).lerp(C_BUD_ROSE, l / 0.35);
    else if (l < 0.72) out.copy(C_BUD_ROSE).lerp(C_BUD_BLUSH, (l - 0.35) / 0.37);
    else out.copy(C_BUD_BLUSH).lerp(C_BUD_WHITE, (l - 0.72) / 0.28);
  }

  function computeNormal(px: number, py: number, isBack: boolean, outN: THREE.Vector3) {
    const step = 4;
    const xm = clamp(px - step, 0, w - 1);
    const xp = clamp(px + step, 0, w - 1);
    const ym = clamp(py - step, 0, h - 1);
    const yp = clamp(py + step, 0, h - 1);
    const dzdx = (depthField[py * w + xp] - depthField[py * w + xm]) / (2 * step * pxToWorldX);
    const dzdy = (depthField[ym * w + px] - depthField[yp * w + px]) / (2 * step * pxToWorldY);
    const slope = 0.42;
    outN.set(-dzdx * slope, -dzdy * slope, isBack ? -1.0 : 1.0).normalize();
  }

  function orientToNormal(normal: THREE.Vector3, rollRad: number, outQuat: THREE.Quaternion) {
    tmpRight.crossVectors(tmpUp, normal);
    if (tmpRight.lengthSq() < 1e-5) tmpRight.set(1, 0, 0);
    tmpRight.normalize();
    tmpOrthoUp.crossVectors(normal, tmpRight).normalize();
    tmpMat.makeBasis(tmpRight, tmpOrthoUp, normal);
    outQuat.setFromRotationMatrix(tmpMat);
    tmpRollQuat.setFromAxisAngle(normal, rollRad);
    outQuat.premultiply(tmpRollQuat);
  }

  const langOrder = atlasEntries.map((_, idx) => idx);
  for (let i = langOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = langOrder[i];
    langOrder[i] = langOrder[j];
    langOrder[j] = t;
  }
  let langCursor = 0;
  const nextEntry = () => atlasEntries[langOrder[(langCursor++) % langOrder.length]];

  /**
   * Dense structured flowing typography layers (front & back).
   */
  function packFlowingLayer(
    targetList: RawInstance[],
    isBack: boolean,
    yOffsetFrac: number,
    zBias: number,
    scaleMult: number,
    baseRoll: number,
    kerningFactor: number,
    rowPitchMult: number,
    recordMetadata: boolean
  ) {
    let wy = worldHeight * 0.5 - 0.02;
    let rowIdx = 0;

    while (wy > -worldHeight * 0.5 + 0.02) {
      const yNorm = 0.5 - wy / worldHeight;
      const isFace = yNorm < 0.165;
      const isHands = yNorm > 0.35 && yNorm < 0.55;

      let rowH: number;
      if (isBack) rowH = 0.029 * rowPitchMult;
      else if (isFace) rowH = 0.0185 * rowPitchMult;
      else if (isHands) rowH = 0.0235 * rowPitchMult;
      else rowH = 0.0265 * rowPitchMult;

      const curWy = wy - rowH * yOffsetFrac;
      const py = clamp(Math.round((0.5 - curWy / worldHeight) * (h - 1)), 0, h - 1);

      let wx = -worldWidth * 0.5 + ((rowIdx * 0.053 + yOffsetFrac * 0.07) % 0.09);

      while (wx < worldWidth * 0.5) {
        const entry = nextEntry();
        const qH = rowH * 1.02 * scaleMult * (0.95 + rand() * 0.10);
        const qW = qH * entry.aspect;
        const centerX = wx + qW * 0.5;
        const px = clamp(Math.round((centerX / worldWidth + 0.5) * (w - 1)), 0, w - 1);
        const pixIdx = py * w + px;

        const pxL = clamp(Math.round(((centerX - qW * 0.36) / worldWidth + 0.5) * (w - 1)), 0, w - 1);
        const pxR = clamp(Math.round(((centerX + qW * 0.36) / worldWidth + 0.5) * (w - 1)), 0, w - 1);
        const inside = alphaMask[pixIdx] || alphaMask[py * w + pxL] || alphaMask[py * w + pxR];

        if (inside) {
          const waveY = Math.sin(centerX * 2.2 + rowIdx * 0.35) * (rowH * 0.10);
          const finalY = curWy + waveY;
          const depthVal = depthField[pixIdx];
          const finalZ = isBack
            ? -depthVal * 0.82 - zBias + (rand() - 0.5) * 0.008
            : depthVal + zBias + (rand() - 0.5) * 0.006;

          computeNormal(px, py, isBack, tmpNormal);
          const roll = baseRoll + (rand() - 0.5) * (isFace ? 0.05 : 0.10);
          orientToNormal(tmpNormal, roll, tmpBloomQuat);
          tmpBudQuat.setFromAxisAngle(tmpUp, (rand() - 0.5) * 0.3);

          sampleBudColor(pixIdx, tmpBudColor);

          const colAngle = (centerX / (worldWidth * 0.5)) * 0.7;
          const bx = centerX * 0.42 + Math.sin(colAngle) * 0.18;
          const by = finalY * 0.88;
          const bz = finalZ * 0.3 - 0.12 + Math.cos(colAngle) * 0.18;

          const sTheta = rand() * Math.PI * 2;
          const sRad = 2.6 + rand() * 4.2;
          const sx = Math.cos(sTheta) * sRad;
          const sy = finalY * 1.15 + (rand() - 0.5) * 2.6;
          const sz = Math.sin(sTheta) * sRad;

          const layerIndex = clamp(1.0 - depthVal / 0.55, 0, 1);
          const gatherDelay = clamp((1.0 - yNorm) * 0.65 + rand() * 0.25, 0, 0.95);
          const distFromHeart = Math.hypot(centerX / 1.5, (finalY - 0.9) / 4.2);
          const bloomDelay = clamp(distFromHeart * 0.56 + rand() * 0.16, 0, 0.76);

          const partType = isBack ? PART_CONTOUR : PART_PORTRAIT;

          targetList.push({
            entry,
            sx, sy, sz,
            quadScale: qH,
            bx, by, bz,
            bqx: tmpBudQuat.x, bqy: tmpBudQuat.y, bqz: tmpBudQuat.z, bqw: tmpBudQuat.w,
            fx: centerX, fy: finalY, fz: finalZ,
            layerIndex,
            fqx: tmpBloomQuat.x, fqy: tmpBloomQuat.y, fqz: tmpBloomQuat.z, fqw: tmpBloomQuat.w,
            cr: photoData[pixIdx * 4] / 255,
            cg: photoData[pixIdx * 4 + 1] / 255,
            cb: photoData[pixIdx * 4 + 2] / 255,
            partType,
            br: tmpBudColor.r, bg: tmpBudColor.g, bb: tmpBudColor.b,
            seed: rand(),
            gatherDelay,
            bloomDelay,
          });

          if (recordMetadata && rowIdx % 2 === 0) {
            metadata.push({
              languageIndex: entry.index,
              partType,
              bloomPos: new THREE.Vector3(centerX, finalY, finalZ),
            });
          }

          wx += qW * kerningFactor;
        } else {
          wx += 0.036;
        }
      }

      wy -= rowH * 0.86;
      rowIdx++;
    }
  }

  /**
   * 3D Silhouette Side-Rim Ribbon: wraps crisp typography along the entire 90° outer edge
   * so rotating to profile view reveals a lush, continuous 3D contour with sharp edges.
   */
  function packSilhouetteRim(targetList: RawInstance[]) {
    for (let py = 3; py < h - 3; py += 5) {
      const yNorm = py / h;
      const wy = (0.5 - yNorm) * worldHeight;
      for (let px = 3; px < w - 3; px += 2) {
        const idx = py * w + px;
        if (!alphaMask[idx]) continue;
        // Detect silhouette edge (opaque pixel adjacent to transparent)
        const leftOut = !alphaMask[idx - 2];
        const rightOut = !alphaMask[idx + 2];
        if (!leftOut && !rightOut) continue;

        const wx = (px / w - 0.5) * worldWidth;
        const entry = nextEntry();
        const qH = 0.025 + rand() * 0.008;
        const outX = leftOut ? -1.0 : 1.0;

        // Place rim phrase wrapping slightly around the 90° side contour
        tmpNormal.set(outX * 0.92, 0.0, (rand() - 0.5) * 0.45).normalize();
        orientToNormal(tmpNormal, (rand() - 0.5) * 0.25, tmpBloomQuat);
        tmpBudQuat.setFromAxisAngle(tmpUp, outX * 0.5);
        sampleBudColor(idx, tmpBudColor);

        const sTheta = rand() * Math.PI * 2;
        const sRad = 2.8 + rand() * 3.8;
        const finalZ = (rand() - 0.5) * 0.08;

        targetList.push({
          entry,
          sx: Math.cos(sTheta) * sRad,
          sy: wy * 1.1 + (rand() - 0.5) * 2.2,
          sz: Math.sin(sTheta) * sRad,
          quadScale: qH,
          bx: wx * 0.45,
          by: wy * 0.9,
          bz: finalZ,
          bqx: tmpBudQuat.x, bqy: tmpBudQuat.y, bqz: tmpBudQuat.z, bqw: tmpBudQuat.w,
          fx: wx,
          fy: wy,
          fz: finalZ,
          layerIndex: 1.0,
          fqx: tmpBloomQuat.x, fqy: tmpBloomQuat.y, fqz: tmpBloomQuat.z, fqw: tmpBloomQuat.w,
          cr: photoData[idx * 4] / 255,
          cg: photoData[idx * 4 + 1] / 255,
          cb: photoData[idx * 4 + 2] / 255,
          partType: PART_RIM,
          br: tmpBudColor.r, bg: tmpBudColor.g, bb: tmpBudColor.b,
          seed: rand(),
          gatherDelay: clamp(0.25 + (1.0 - yNorm) * 0.55, 0.25, 0.92),
          bloomDelay: clamp((1.0 - yNorm) * 0.55 + rand() * 0.18, 0, 0.78),
        });
      }
    }
  }

  // Front: Triple-weave ultra-dense micro-typography (primary + staggered + slight cross-weave)
  packFlowingLayer(frontItems, false, 0.0, 0.008, 1.0, 0.0, 0.84, 1.0, true);
  packFlowingLayer(frontItems, false, 0.5, -0.008, 0.96, 0.03, 0.86, 1.0, false);
  packFlowingLayer(frontItems, false, 0.25, -0.020, 0.90, -0.08, 0.95, 1.25, false);

  // Back: Double-weave dense 3D back shell + 90° silhouette side rim
  packFlowingLayer(backItems, true, 0.0, 0.006, 1.02, 0.0, 0.84, 1.0, false);
  packFlowingLayer(backItems, true, 0.5, 0.020, 0.96, 0.05, 0.88, 1.12, false);
  packSilhouetteRim(backItems);

  return {
    base: packInstances(backItems),
    petals: packInstances(frontItems),
    metadata,
    photoTexture,
    backPhotoTexture,
    coreGeometry,
    worldWidth,
    worldHeight,
    totalCount: frontItems.length + backItems.length,
  };
}
