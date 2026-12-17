import * as THREE from 'three';

export const ROSE_VERTEX_SHADER = /* glsl */ `
  attribute vec4 aUvRect;
  attribute vec4 aScatterPosScale;
  attribute vec4 aBudPosAspect;
  attribute vec4 aBudRot;
  attribute vec4 aBloomPosLayer;
  attribute vec4 aBloomRot;
  attribute vec4 aColorPart;
  attribute vec4 aBudColorSeed;
  attribute vec2 aTiming;

  uniform float uTime;
  uniform float uGatherProgress;
  uniform float uStemProgress;
  uniform float uBloomProgress;
  uniform vec2 uPhotoSize;

  varying vec2 vUv;
  varying vec2 vUvFlip;
  varying vec2 vPhotoUv;
  varying vec3 vColor;
  varying vec3 vBudColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vAlpha;
  varying float vLayerIndex;
  varying float vPartType;
  varying float vGatherFactor;

  float quintic(float t) {
    t = clamp(t, 0.0, 1.0);
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  }

  vec3 rotateByQuat(vec3 v, vec4 q) {
    vec3 t = 2.0 * cross(q.xyz, v);
    return v + q.w * t + cross(q.xyz, t);
  }

  vec4 slerpQuat(vec4 q1, vec4 q2, float t) {
    float dotVal = dot(q1, q2);
    vec4 q2Adj = dotVal < 0.0 ? -q2 : q2;
    dotVal = abs(dotVal);
    if (dotVal > 0.9995) {
      return normalize(mix(q1, q2Adj, t));
    }
    float theta0 = acos(clamp(dotVal, -1.0, 1.0));
    float theta = theta0 * t;
    float sinTheta = sin(theta);
    float sinTheta0 = sin(theta0);
    float s0 = cos(theta) - dotVal * sinTheta / sinTheta0;
    float s1 = sinTheta / sinTheta0;
    return normalize(s0 * q1 + s1 * q2Adj);
  }

  void main() {
    vec3 aScatterPos = aScatterPosScale.xyz;
    float aQuadScale = aScatterPosScale.w;
    vec3 aBudPos = aBudPosAspect.xyz;
    float aAspect = aBudPosAspect.w;
    vec3 aBloomPos = aBloomPosLayer.xyz;
    float aLayerIndex = aBloomPosLayer.w;
    vec3 aColor = aColorPart.rgb;
    float aPartType = aColorPart.w;
    vec3 aBudColor = aBudColorSeed.rgb;
    float aSeed = aBudColorSeed.w;
    float aGatherDelay = aTiming.x;
    float aBloomDelay = aTiming.y;

    float vCoord = mix(aUvRect.y, aUvRect.w, uv.y);
    vUv = vec2(mix(aUvRect.x, aUvRect.z, uv.x), vCoord);
    vUvFlip = vec2(mix(aUvRect.z, aUvRect.x, uv.x), vCoord);

    vColor = aColor;
    vBudColor = aBudColor;
    vLayerIndex = aLayerIndex;
    vPartType = aPartType;

    bool isPortrait = aPartType < 0.5;
    bool isBack = abs(aPartType - 1.0) < 0.2;

    float gatherT = 1.0;
    float bloomT = 0.0;

    if (isPortrait) {
      gatherT = quintic((uGatherProgress - aGatherDelay * 0.72) / 0.28);
      bloomT = quintic((uBloomProgress - aBloomDelay) / 0.22);
    } else if (isBack) {
      gatherT = quintic((uStemProgress - (aGatherDelay - 0.30) * 0.85) / 0.45);
      bloomT = quintic((uBloomProgress - aBloomDelay * 0.45) / 0.55);
    } else {
      gatherT = quintic((uStemProgress - (aGatherDelay - 0.25) * 0.82) / 0.38);
      bloomT = quintic((uBloomProgress - aBloomDelay * 0.35) / 0.55);
    }

    vGatherFactor = gatherT;

    vec3 targetPos = mix(aBudPos, aBloomPos, bloomT);
    vec4 targetQuat = slerpQuat(aBudRot, aBloomRot, bloomT);

    if (isPortrait) {
      vec3 radDir = normalize(vec3(aBloomPos.x, 0.0, aBloomPos.z) + vec3(0.0001, 0.0, 0.0001));
      float arc = sin(bloomT * 3.14159265) * 0.06 * (0.25 + 0.75 * aLayerIndex);
      targetPos += radDir * arc;
    }

    float swirlAngle = (1.0 - gatherT) * (1.1 + aSeed * 1.45);
    float cS = cos(swirlAngle);
    float sS = sin(swirlAngle);
    vec3 swirledScatter = vec3(
      aScatterPos.x * cS - aScatterPos.z * sS,
      aScatterPos.y + sin((1.0 - gatherT) * 3.14159) * (aSeed - 0.5) * 0.55,
      aScatterPos.x * sS + aScatterPos.z * cS
    );

    vec3 pos = mix(swirledScatter, targetPos, gatherT);

    vec4 scatterQuat = vec4(0.0, 0.0, sin((aSeed - 0.5) * 0.15), cos((aSeed - 0.5) * 0.15));
    vec4 quat = slerpQuat(scatterQuat, targetQuat, smoothstep(0.18, 0.95, gatherT));

    float liveAmp = smoothstep(0.4, 1.0, gatherT);
    float breath = sin(uTime * 1.0 + pos.y * 0.75 + aSeed * 4.0) * 0.0025 * (0.25 + 0.75 * bloomT);
    pos.z += breath * liveAmp;

    float scatterScaleBoost = isPortrait ? mix(1.32, 1.0, gatherT) : mix(0.8, 1.0, gatherT);
    float qH = aQuadScale * scatterScaleBoost;
    float qW = qH * aAspect;

    vec3 localQuad = vec3(position.x * qW, position.y * qH, 0.0);
    vec3 rotatedQuad = rotateByQuat(localQuad, quat);
    vec3 finalLocalPos = pos + rotatedQuad;

    // Exact per-pixel photo UV locked to the phrase's final resting surface position
    vec3 restQuad = rotateByQuat(vec3(position.x * aQuadScale * aAspect, position.y * aQuadScale, 0.0), aBloomRot);
    vec2 restXY = aBloomPos.xy + restQuad.xy;
    vPhotoUv = restXY / uPhotoSize + vec2(0.5);

    vec3 localNormal = rotateByQuat(vec3(0.0, 0.0, 1.0), quat);

    vec4 worldPos = modelMatrix * vec4(finalLocalPos, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * localNormal);

    if (isPortrait) {
      vAlpha = smoothstep(0.0, 0.18, gatherT) * mix(0.75, 1.0, gatherT);
    } else {
      vAlpha = smoothstep(0.02, 0.35, gatherT);
    }

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const ROSE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform sampler2D uPhoto;
  uniform sampler2D uPhotoBack;
  uniform float uBloomProgress;
  uniform float uMacroDim;
  uniform float uTime;

  varying vec2 vUv;
  varying vec2 vUvFlip;
  varying vec2 vPhotoUv;
  varying vec3 vColor;
  varying vec3 vBudColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vAlpha;
  varying float vLayerIndex;
  varying float vPartType;
  varying float vGatherFactor;

  void main() {
    vec2 sampleUv = gl_FrontFacing ? vUv : vUvFlip;
    float mask = texture2D(uAtlas, sampleUv).a;
    if (mask < 0.14 || vAlpha < 0.02) discard;

    bool isPortrait = vPartType < 0.5;
    bool isBack = abs(vPartType - 1.0) < 0.2;
    bool isRim = vPartType > 1.5;

    vec2 pUv = clamp(vPhotoUv, 0.001, 0.999);
    vec4 photoSample = isBack ? texture2D(uPhotoBack, pUv) : texture2D(uPhoto, pUv);
    if (!isRim && photoSample.a < 0.22) discard;
    if (isRim && photoSample.a < 0.08) discard;

    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float ndotv = abs(dot(normalize(vWorldNormal), viewDir));
    float fresnel = pow(1.0 - ndotv, 1.9);

    // Studio tone curve on exact per-pixel photo RGB (both front & real back view!)
    vec3 pCol = photoSample.rgb;
    float shadowLift = 0.085;
    pCol = vec3(
      shadowLift + (1.0 - shadowLift) * pow(pCol.r, 0.76),
      shadowLift + (1.0 - shadowLift) * pow(pCol.g, 0.76),
      shadowLift * 1.10 + (1.0 - shadowLift * 1.10) * pow(pCol.b, 0.76)
    );

    // Subtle studio key-light lift on front face/head region
    if (isPortrait) {
      float faceKey = smoothstep(0.77, 0.92, vPhotoUv.y);
      pCol *= mix(1.0, 1.28, faceKey);
    }

    float matureBlend = smoothstep(0.08, 0.72, uBloomProgress);
    vec3 baseCol = mix(vBudColor, pCol, matureBlend);

    // Studio edge rim lighting so silhouette & 3D contour pop cleanly
    baseCol += vec3(0.18, 0.15, 0.24) * fresnel * (isRim ? 1.1 : (0.45 + 0.55 * vLayerIndex));

    float camDist = length(cameraPosition - vWorldPos);
    float farFactor = smoothstep(3.0, 10.5, camDist);
    float distBoost = mix(1.05, 1.42, farFactor);
    float depthFalloff = mix(1.0, smoothstep(7.0, 1.35, camDist) * 0.55 + 0.45, uMacroDim);

    float gatherGlow = (1.0 - vGatherFactor) * 0.16;
    vec3 finalCol = baseCol * distBoost * depthFalloff + baseCol * gatherGlow;

    float fw = fwidth(mask);
    float loEdge = mix(0.26, 0.14, farFactor);
    float hiEdge = mix(0.56, 0.40, farFactor);
    float strokeAlpha = smoothstep(loEdge - fw, hiEdge + fw, mask);
    float edgeMask = isRim ? smoothstep(0.08, 0.45, photoSample.a) : smoothstep(0.22, 0.72, photoSample.a);
    float outAlpha = strokeAlpha * edgeMask * vAlpha * 0.98;
    if (outAlpha < 0.04) discard;

    gl_FragColor = vec4(finalCol, outAlpha);
  }
`;

export function createRoseMaterial(
  atlasTexture: THREE.Texture,
  photoTexture: THREE.Texture,
  backPhotoTexture: THREE.Texture,
  worldWidth = 2.4,
  worldHeight = 7.2
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlasTexture },
      uPhoto: { value: photoTexture },
      uPhotoBack: { value: backPhotoTexture },
      uPhotoSize: { value: new THREE.Vector2(worldWidth, worldHeight) },
      uTime: { value: 0 },
      uGatherProgress: { value: 0 },
      uStemProgress: { value: 0 },
      uBloomProgress: { value: 0 },
      uMacroDim: { value: 0 },
    },
    vertexShader: ROSE_VERTEX_SHADER,
    fragmentShader: ROSE_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  });
}

/**
 * Recessed 3D Sculpted Velvet Core Shader:
 * Sits right beneath the dense front & back typography layers, fading in smoothly during reveal.
 * Eliminates empty black micro-holes between letters, giving razor-sharp photographic clarity
 * from afar while letting the bright 3D typography dominate completely up close.
 */
export const CORE_VERTEX_SHADER = /* glsl */ `
  attribute float aSide;
  varying vec2 vUv;
  varying float vSide;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vUv = uv;
    vSide = aSide;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const CORE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uPhoto;
  uniform sampler2D uPhotoBack;
  uniform float uBloomProgress;
  varying vec2 vUv;
  varying float vSide;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec2 pUv = clamp(vUv, 0.001, 0.999);
    vec4 photoSample = vSide < 0.0 ? texture2D(uPhotoBack, pUv) : texture2D(uPhoto, pUv);
    if (photoSample.a < 0.30) discard;

    float reveal = smoothstep(0.25, 0.92, uBloomProgress);
    if (reveal < 0.01) discard;

    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float ndotv = abs(dot(normalize(vWorldNormal), viewDir));
    float fresnel = pow(1.0 - ndotv, 2.0);

    vec3 col = photoSample.rgb;

    // Gentle shadow floor + subtle velvet attenuation so the bright text layer always reads clearly on top
    float shadowLift = 0.05;
    col = vec3(
      shadowLift + (1.0 - shadowLift) * pow(col.r, 0.82),
      shadowLift + (1.0 - shadowLift) * pow(col.g, 0.82),
      shadowLift * 1.12 + (1.0 - shadowLift * 1.12) * pow(col.b, 0.82)
    );

    // Stronger fill at overview distance for crisp photographic clarity, softer up close so text pops
    float camDist = length(cameraPosition - vWorldPos);
    float distCore = mix(0.30, 0.66, smoothstep(2.0, 9.5, camDist));
    col = col * distCore + vec3(0.12, 0.10, 0.16) * fresnel;

    float edgeAlpha = smoothstep(0.30, 0.78, photoSample.a);
    gl_FragColor = vec4(col, edgeAlpha * reveal * 0.94);
  }
`;

export function createCoreMaterial(
  photoTexture: THREE.Texture,
  backPhotoTexture: THREE.Texture
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPhoto: { value: photoTexture },
      uPhotoBack: { value: backPhotoTexture },
      uBloomProgress: { value: 0 },
    },
    vertexShader: CORE_VERTEX_SHADER,
    fragmentShader: CORE_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
  });
}
