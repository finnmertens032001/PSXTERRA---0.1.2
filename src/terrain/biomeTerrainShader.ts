/**
 * Procedural PS1 ground material driven strictly by:
 * - Biome mask (4-tap bilinear blend, zero satellite imagery displayed)
 * - Filtered, heavily blurred regional natural colour tint template
 * - Smooth beaches & banks (gravel, sand, mud, rock, reeds) blended by RG bank map
 * - Slope cliffs, altitude snow/rock, and moving cloud shadows
 */

import * as THREE from 'three';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';
import type { GroundTextureSet } from '../textures/ground';

export function createBiomeTerrainMaterial(
  biomeBankTex: THREE.DataTexture,
  biomeTexSize: number,
  tintTex: THREE.DataTexture,
  ground: GroundTextureSet,
  mainGroundAtlas: THREE.Texture,
  extraGroundAtlas: THREE.Texture,
  cliffMap: THREE.Texture,
  shared: PsxSharedUniforms,
  worldSizeM: number,
  minElev: number,
  maxElev: number,
  ecoTex?: THREE.DataTexture,
  litterTex?: THREE.DataTexture,
  curvTex?: THREE.DataTexture,
  curvTexSize = 512,
  biomeSourceSize?: number,
  surfaceTex?: THREE.DataTexture,
  waterDepthTex?: THREE.DataTexture,
  warmGroundTex?: THREE.DataTexture,
  palmGroundTex?: THREE.DataTexture,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    flatShading: false,
    shadowSide: THREE.FrontSide,
  });

  const effectiveBiomeSrcSize = Math.max(8, biomeSourceSize ?? biomeTexSize);
  const biomeCellM = worldSizeM / Math.max(1, effectiveBiomeSrcSize - 1);

  mat.customProgramCacheKey = () =>
    `psx-biome-terrain-v32-${ecoTex ? 'eco' : 'noeco'}-${surfaceTex ? 'surf' : 'nosurf'}-${litterTex ? 'lit' : 'nolit'}-${curvTex ? 'curv' : 'nocuv'}-${waterDepthTex ? 'wdep' : 'nowdep'}-${warmGroundTex ? 'warm' : 'nowarm'}-${palmGroundTex ? 'palm' : 'nopalm'}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBiomeBankMap = { value: biomeBankTex };
    shader.uniforms.uBiomeTexSize = { value: biomeTexSize };
    shader.uniforms.uBiomeCellM = { value: biomeCellM };
    shader.uniforms.uTintMap = { value: tintTex };
    shader.uniforms.uHasEcoMap = { value: ecoTex ? 1.0 : 0.0 };
    shader.uniforms.uEcoMap = { value: ecoTex ?? tintTex };
    shader.uniforms.uHasSurfaceMap = { value: surfaceTex ? 1.0 : 0.0 };
    shader.uniforms.uSurfaceMap = { value: surfaceTex ?? tintTex };
    shader.uniforms.uHasWarmMap = { value: warmGroundTex ? 1.0 : 0.0 };
    shader.uniforms.uWarmMap = { value: warmGroundTex ?? tintTex };
    shader.uniforms.uHasPalmMap = { value: palmGroundTex ? 1.0 : 0.0 };
    shader.uniforms.uPalmMap = { value: palmGroundTex ?? tintTex };
    shader.uniforms.uHasLitterMap = { value: litterTex ? 1.0 : 0.0 };
    shader.uniforms.uLitterMap = { value: litterTex ?? tintTex };
    shader.uniforms.uHasCurvMap = { value: curvTex ? 1.0 : 0.0 };
    shader.uniforms.uCurvMap = { value: curvTex ?? tintTex };
    shader.uniforms.uHasWaterDepthMap = { value: waterDepthTex ? 1.0 : 0.0 };
    shader.uniforms.uWaterDepthMap = { value: waterDepthTex ?? tintTex };
    shader.uniforms.uCurvTexSize = { value: Math.max(8, curvTexSize) };
    shader.uniforms.uWorldSizeM = { value: worldSizeM };
    shader.uniforms.uMinElev = { value: minElev };
    shader.uniforms.uMaxElev = { value: maxElev };
    shader.uniforms.uMainGroundAtlas = { value: mainGroundAtlas };
    shader.uniforms.uForestCanopyTex = { value: ground.forestCanopy };
    shader.uniforms.uExtraGroundAtlas = { value: extraGroundAtlas };
    shader.uniforms.uGrimeTex = { value: ground.grimeOverlay };
    shader.uniforms.uCliffTex = { value: cliffMap };

    shader.uniforms.uResolution = shared.uResolution;
    shader.uniforms.uSnapEnabled = shared.uSnapEnabled;
    shader.uniforms.uCloudShadowTex = shared.uCloudShadowTex;
    shader.uniforms.uCloudShadowOffset = shared.uCloudShadowOffset;
    shader.uniforms.uCloudShadowScale = shared.uCloudShadowScale;
    shader.uniforms.uCloudCoverage = shared.uCloudCoverage;
    shader.uniforms.uCloudShadowsOn = shared.uCloudShadowsOn;
    shader.uniforms.uCameraPos = shared.uCameraPos;
    shader.uniforms.uTreeLineM = shared.uTreeLineM;
    shader.uniforms.uUnderwater = shared.uUnderwater;
    shader.uniforms.uWaterSurfaceY = shared.uWaterSurfaceY;
    shader.uniforms.uUnderwaterTime = shared.uUnderwaterTime;
    shader.uniforms.uUnderwaterNight = shared.uUnderwaterNight;
    shader.uniforms.uGladeGolden = shared.uGladeGolden;
    shader.uniforms.uGladeCount = shared.uGladeCount;
    shader.uniforms.uGladeCenters = shared.uGladeCenters;
    shader.uniforms.uSnowEnabled = shared.uSnowEnabled;
    shader.uniforms.uSnowLineM = shared.uSnowLineM;
    shader.uniforms.uSnowSeed = shared.uSnowSeed;
    shader.uniforms.uWetness = shared.uWetness;
    shader.uniforms.uSavannaWetness = shared.uSavannaWetness;
    shader.uniforms.uTropicalParadise = shared.uTropicalParadise;
    shader.uniforms.uTropicalVolcanic = shared.uTropicalVolcanic;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec2 uResolution;
        uniform float uSnapEnabled;
        varying vec3 vBiomeWorldPos;
        varying vec3 vBiomeWorldNormal;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vBiomeWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vBiomeWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        if (uSnapEnabled > 0.5) {
          vec2 grid = max(uResolution * 0.5, vec2(64.0));
          vec4 sn = gl_Position;
          sn.xy = floor((sn.xy / max(sn.w, 0.001)) * grid + 0.5) / grid * sn.w;
          gl_Position = sn;
        }`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uBiomeBankMap;
        uniform float uBiomeTexSize;
        uniform float uBiomeCellM;
        uniform sampler2D uTintMap;
        uniform float uHasEcoMap;
        uniform sampler2D uEcoMap;
        uniform float uHasSurfaceMap;
        uniform sampler2D uSurfaceMap;
        uniform float uHasWarmMap;
        uniform sampler2D uWarmMap;
        uniform float uHasPalmMap;
        uniform sampler2D uPalmMap;
        uniform float uHasLitterMap;
        uniform sampler2D uLitterMap;
        uniform float uHasCurvMap;
        uniform sampler2D uCurvMap;
        uniform float uHasWaterDepthMap;
        uniform sampler2D uWaterDepthMap;
        uniform float uCurvTexSize;
        uniform float uWorldSizeM;
        uniform float uMinElev;
        uniform float uMaxElev;
        uniform sampler2D uMainGroundAtlas;
        uniform sampler2D uForestCanopyTex;
        uniform sampler2D uExtraGroundAtlas;
        uniform sampler2D uGrimeTex;
        uniform sampler2D uCliffTex;
        uniform sampler2D uCloudShadowTex;
        uniform vec2 uCloudShadowOffset;
        uniform float uCloudShadowScale;
        uniform float uCloudCoverage;
        uniform float uCloudShadowsOn;
        uniform vec3 uCameraPos;
        uniform float uTreeLineM;
        uniform float uUnderwater;
        uniform float uWaterSurfaceY;
        uniform float uUnderwaterTime;
        uniform float uUnderwaterNight;
        uniform float uGladeGolden;
        uniform float uGladeCount;
        uniform vec4 uGladeCenters[4];
        uniform float uSnowEnabled;
        uniform float uSnowLineM;
        uniform float uSnowSeed;
        uniform float uWetness;
        uniform float uSavannaWetness;
        uniform float uTropicalParadise;
        uniform float uTropicalVolcanic;
        varying vec3 vBiomeWorldPos;
        varying vec3 vBiomeWorldNormal;

        // 2x2 main atlas quadrants (256x256, 128x128 cells, flipY = true): forestFloor=(0,0.5), grass=(0.5,0.5), rock=(0,0), dirt=(0.5,0)
        // Half-texel clamp inside each 128x128 quadrant (0.5/128 = 0.00390625) prevents neighbor bleed seams.
        vec3 sampleMainGround(vec2 qBase, vec2 tileUv) {
          vec2 cUv = clamp(fract(tileUv), vec2(0.00390625, 0.00390625), vec2(0.99609375, 0.99609375));
          vec2 qUv = qBase + cUv * 0.5;
          return texture2D(uMainGroundAtlas, qUv).rgb;
        }

        // 4x2 extra atlas (512x256, 128x128 cells, flipY = true):
        //   Left 2x2 (u in [0,0.5]): sand=(0,0.5), gravel=(0.5,0.5), mud=(0,0), snow=(0.5,0)
        //   Right 2x2 (u in [0.5,1]): savanna laterite=(col2,row0), sandy tan=(col3,row0), cracked mud=(col2,row1)
        // Half-texel clamp inside each 128x128 cell (0.5/128 = 0.00390625) prevents neighbor bleed seams.
        vec3 sampleExtraGround(vec2 qBase, vec2 tileUv) {
          vec2 cUv = clamp(fract(tileUv), vec2(0.00390625, 0.00390625), vec2(0.99609375, 0.99609375));
          vec2 qUv = vec2(qBase.x * 0.5 + cUv.x * 0.25, qBase.y + cUv.y * 0.5);
          return texture2D(uExtraGroundAtlas, qUv).rgb;
        }

        vec3 sampleSavannaGround(float tileIdx, vec2 tileUv) {
          vec2 cUv = clamp(fract(tileUv), vec2(0.00390625, 0.00390625), vec2(0.99609375, 0.99609375));
          float uBase = tileIdx == 1.0 ? 0.75 : 0.50;
          float vBase = tileIdx == 2.0 ? 0.00 : 0.50;
          return texture2D(uExtraGroundAtlas, vec2(uBase + cUv.x * 0.25, vBase + cUv.y * 0.5)).rgb;
        }

        float bayer4Floor(vec2 p) {
          vec2 c = floor(mod(p, 4.0));
          float x = c.x;
          float y = c.y;
          float b = mod(x + y * 2.0, 2.0) * 8.0
                  + mod(y, 2.0) * 4.0
                  + floor(mod(x + y * 2.0, 4.0) * 0.5) * 2.0
                  + floor(y * 0.5);
          return (b + 0.5) * 0.0625;
        }

        // Precision-safe, sin-free 2D hash (immune to large-world GPU banding and faster than sin()).
        vec2 hash22Floor(vec2 pRaw) {
          vec2 p = mod(pRaw, 1024.0);
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }

        // Lush retro PS1 meadow grass matching reference sheets:
        // - Sweeping diagonal wind waves of deep emerald troughs & sunlit lime-green crests
        // - Subtle slow breeze motion via uUnderwaterTime (shared elapsed clock)
        // - Crisp white daisy clusters, coral-red / pink retro wildflower flecks, and rare buttercups up close
        vec3 sampleMeadowGrassLayered(vec2 wp, vec2 tileUv, float camDist) {
          vec2 rotWp = vec2(wp.x * 0.7986 - wp.y * 0.6018, wp.x * 0.6018 + wp.y * 0.7986);
          vec3 gA = sampleMainGround(vec2(0.5, 0.5), tileUv * 1.08);
          vec3 gB = sampleMainGround(vec2(0.5, 0.5), rotWp * 0.056 + vec2(0.31, 0.57));
          vec3 baseG = mix(gA, gB, 0.38);

          // Organic multi-directional rolling meadow swells & domain-warped wind gusts (no parallel diagonal bars)
          float wx = wp.x + sin(wp.y * 0.041) * 8.2 + cos(wp.x * 0.029) * 5.1;
          float wz = wp.y + cos(wp.x * 0.037) * 8.5 - sin(wp.y * 0.031) * 4.8;
          float nMacro = sin(wx * 0.034 + cos(wz * 0.029)) * cos(wz * 0.031 - sin(wx * 0.025)) * 0.5 + 0.5;
          float nPatch = sin(rotWp.x * 0.072 - cos(rotWp.y * 0.068)) * 0.5 + 0.5;
          float nFine = sin(wx * 0.23 + cos(wz * 0.27) * 1.4) * cos(wz * 0.25 - sin(wx * 0.21) * 1.3) * 0.5 + 0.5;

          vec2 gustWarp = vec2(
            sin(wp.y * 0.055 + cos(wp.x * 0.042) * 1.6) * 4.2,
            cos(wp.x * 0.049 - sin(wp.y * 0.038) * 1.5) * 3.8
          );
          vec2 windWp = wp + gustWarp;
          float gustA = sin((windWp.x * 0.085 + windWp.y * 0.062) - uUnderwaterTime * 0.26) * 0.5 + 0.5;
          float gustB = sin((windWp.x * -0.058 + windWp.y * 0.094) - uUnderwaterTime * 0.19 + 1.7) * 0.5 + 0.5;
          float windWave = gustA * 0.58 + gustB * 0.42;
          float windCrest = smoothstep(0.32, 0.86, windWave * 0.72 + nFine * 0.28);

          // 4 natural muted earthy olive-sage meadow shades (no neon green boost)
          vec3 deepEmerald = baseG * vec3(0.76, 0.78, 0.72);
          vec3 midMeadow = baseG * vec3(0.92, 0.94, 0.86);
          vec3 sunlitLime = baseG * vec3(1.02, 1.02, 0.88);
          vec3 yellowLime = baseG * vec3(1.06, 1.04, 0.84);

          vec3 col = mix(deepEmerald, midMeadow, smoothstep(0.16, 0.68, nMacro));
          col = mix(col, sunlitLime, windCrest * 0.36);
          // Warm yellow-green sunlit hill patches
          float ygMask = smoothstep(0.60, 0.90, nMacro * 0.55 + nPatch * 0.45);
          col = mix(col, yellowLime, ygMask * 0.38);

          // Crisp retro grass-blade variation & clustered pixel wildflowers strictly up close
          float nearDetail = 1.0 - smoothstep(28.0, 78.0, camDist);
          col *= 0.93 + nFine * 0.14;
          if (nearDetail > 0.02) {
            // Very sparse warm olive/dry-grass accent tufts (< ~6% of open meadow)
            float accent = smoothstep(0.92, 0.99, nFine * 0.58 + nPatch * 0.42);
            vec3 dryTuft = sampleMainGround(vec2(0.5, 0.0), rotWp * 0.11 + vec2(0.17, 0.43)) * vec3(0.94, 0.92, 0.72);
            col = mix(col, dryTuft, accent * 0.28 * nearDetail);

            // Jittered PS1 meadow flecks: crisp white daisy clusters (ref 3/4) & coral-red/pink blossoms (ref 2)
            float fleckFade = 1.0 - smoothstep(18.0, 54.0, camDist);
            if (fleckFade > 0.02) {
              vec2 fUv = rotWp * 1.12;
              vec2 fCell = floor(fUv);
              vec2 fLocal = fUv - fCell;
              vec2 fRand = hash22Floor(fCell);
              float fSeed = fract(fRand.x * 17.31 + fRand.y * 41.73);
              // Regional patch mask so wildflowers gather in natural drifts rather than uniform noise
              float clusterMask = smoothstep(0.32, 0.78, nPatch * 0.65 + nMacro * 0.35);
              float spawnThresh = mix(0.90, 0.78, clusterMask);
              if (fSeed > spawnThresh) {
                vec2 fCenter = 0.20 + fRand * 0.60;
                vec2 fd = fLocal - fCenter;
                // Blocky pixel-grid snap for crisp retro silhouette
                vec2 qd = floor(fd * 20.0 + 0.5) / 20.0;
                float rSq = qd.x * qd.x + qd.y * qd.y;
                float fRad = mix(0.056, 0.104, fract(fSeed * 13.7));
                if (rSq < fRad * fRad) {
                  float fk = fract(fSeed * 37.3);
                  // Patch hue splits between crisp white daisies and warm red/pink meadow clusters
                  float patchRed = smoothstep(0.60, 0.88, nMacro * 0.6 + (1.0 - nPatch) * 0.4);
                  vec3 fleckCol;
                  if (patchRed > 0.5 && fk < 0.62) {
                    fleckCol = fk < 0.34
                      ? vec3(0.68, 0.14, 0.15) // muted retro poppy red
                      : vec3(0.72, 0.34, 0.40); // soft dusty rose pink
                  } else if (fk < 0.56) {
                    fleckCol = vec3(0.78, 0.80, 0.70); // crisp sunlit white daisy
                  } else if (fk < 0.78) {
                    fleckCol = vec3(0.72, 0.64, 0.22); // warm buttercup yellow
                  } else {
                    fleckCol = vec3(0.66, 0.38, 0.42); // occasional pink meadow clover
                  }
                  float edgeTint = mix(0.58, 0.82, 1.0 - sqrt(rSq) / max(fRad, 0.001));
                  col = mix(col, fleckCol, fleckFade * edgeTint);
                }
              }
            }
          }
          return col;
        }

        // Non-grid rotated multi-scale PS1 mossy green-brown forest floor (no orange/tan wash)
        vec3 sampleForestGroundLayered(vec2 wp, float camDist, float elevM) {
          vec2 uvA = wp * 0.138;
          vec2 rotWp = vec2(wp.x * 0.7986 - wp.y * 0.6018, wp.x * 0.6018 + wp.y * 0.7986);
          vec2 uvB = rotWp * 0.071 + vec2(0.37, 0.61);

          vec3 texA = sampleMainGround(vec2(0.0, 0.5), uvA);
          vec3 texB = sampleMainGround(vec2(0.0, 0.5), uvB);
          vec3 soilTex = sampleMainGround(vec2(0.5, 0.0), rotWp * 0.118 + vec2(0.19, 0.73));
          vec3 mossTex = sampleMainGround(vec2(0.5, 0.5), uvA * 0.88 + vec2(0.51, 0.23)) * vec3(0.74, 0.98, 0.68);

          // Domain-warped irregular patch fields (no square grid)
          float wx = wp.x + sin(wp.y * 0.067) * 5.2 + cos(wp.x * 0.043) * 3.1;
          float wz = wp.y + cos(wp.x * 0.061) * 5.4 - sin(wp.y * 0.049) * 2.8;
          float patchA = sin(wx * 0.095 + cos(wz * 0.081)) * cos(wz * 0.089 - sin(wx * 0.073)) * 0.5 + 0.5;
          float patchB = sin(rotWp.x * 0.145 - cos(rotWp.y * 0.131)) * 0.5 + 0.5;
          float fineMix = sin(wp.x * 0.31 + wp.y * 0.27) * 0.5 + 0.5;

          float dithFade = 1.0 - smoothstep(65.0, 135.0, camDist);
          float bOff = (bayer4Floor(gl_FragCoord.xy) - 0.5) * 0.22 * dithFade;

          float mixAB = clamp(smoothstep(0.32, 0.68, patchB + bOff), 0.0, 1.0);
          vec3 floorC = mix(texA, texB, mixAB * 0.58) * vec3(0.92, 1.04, 0.84);

          // Damp humus & leaf-loam hollows break up uniform green carpet (earthy brown-olive depth)
          float soilMask = smoothstep(0.58, 0.86, (1.0 - patchA) * 0.68 + fineMix * 0.32 + bOff);
          floorC = mix(floorC, soilTex * vec3(0.84, 0.72, 0.52), soilMask * 0.44);

          // Distinct irregular woodland moss pockets (never a flat uniform carpet)
          float mossMask = smoothstep(0.46, 0.80, patchA * 0.68 + patchB * 0.32 + bOff);
          floorC = mix(floorC, mossTex * vec3(0.86, 1.12, 0.76), mossMask * 0.58);

          // Warm russet-ochre leaf litter shift in temperate forests
          float temperate = 1.0 - smoothstep(0.35, 0.72, elevM / max(uTreeLineM, 100.0));
          float litterTone = smoothstep(0.52, 0.84, patchB * 0.6 + (1.0 - fineMix) * 0.4 + bOff);
          floorC = mix(floorC, floorC * vec3(1.12, 0.96, 0.72), litterTone * temperate * 0.34);
          return floorC;
        }

        vec3 sampleBiomeColor(float code, vec2 tileUv, float camDist, float elevM, vec3 wNorm) {
          int b = int(floor(code * 255.0 + 0.5));
          if (b == 1) {
            vec3 floorC = sampleForestGroundLayered(vBiomeWorldPos.xz, camDist, elevM);
            float farB = smoothstep(240.0, 760.0, camDist);
            if (farB > 0.01) {
              vec3 canopy = texture2D(uForestCanopyTex, vBiomeWorldPos.xz * 0.018).rgb;
              float relief = clamp(0.84 + wNorm.x * 0.16 - wNorm.z * 0.22, 0.66, 1.16);
              float altConifer = smoothstep(0.32, 0.65, elevM / max(uTreeLineM, 100.0));
              vec3 tint = mix(vec3(0.98, 1.10, 0.86), vec3(0.70, 0.88, 0.74), altConifer);
              floorC = mix(floorC, canopy * tint * relief, farB * 0.86);
            }
            float softCanopy = smoothstep(540.0, 1400.0, camDist);
            if (softCanopy > 0.01) {
              vec3 canopyTone = mix(vec3(0.030, 0.068, 0.028), vec3(0.022, 0.056, 0.030), smoothstep(0.32, 0.65, elevM / max(uTreeLineM, 100.0)));
              float cRelief = clamp(0.86 + wNorm.x * 0.12 - wNorm.z * 0.14, 0.72, 1.14);
              floorC = mix(floorC, canopyTone * cRelief, softCanopy * 0.42);
            }
            return floorC;
          }
          if (b == 2) return sampleMeadowGrassLayered(vBiomeWorldPos.xz, tileUv, camDist);
          if (b == 3) {
            // Cool grey rock texture with green grass pockets on gentle slopes
            vec3 rockC = sampleMainGround(vec2(0.0, 0.0), tileUv * 0.85) * vec3(0.92, 0.96, 1.00);
            float slope = 1.0 - clamp(wNorm.y, 0.0, 1.0);
            float gentleSlope = smoothstep(0.28, 0.05, slope);
            if (gentleSlope > 0.01) {
              float n1 = sin(vBiomeWorldPos.x * 0.028 + cos(vBiomeWorldPos.z * 0.023)) * cos(vBiomeWorldPos.z * 0.031) * 0.5 + 0.5;
              float pocket = smoothstep(0.22, 0.62, n1);
              vec3 greenPocket = sampleMeadowGrassLayered(vBiomeWorldPos.xz, tileUv, camDist) * 0.96;
              rockC = mix(rockC, greenPocket, pocket * gentleSlope * 0.78);
            }
            return rockC;
          }
          if (b == 4) {
            // Keep sparse soil accents muted earthy green-brown rather than sandy tan
            vec3 sCol = sampleMainGround(vec2(0.5, 0.0), tileUv) * vec3(0.82, 0.86, 0.72);
            vec3 gCol = sampleMeadowGrassLayered(vBiomeWorldPos.xz, tileUv, camDist);
            float nMix = sin(vBiomeWorldPos.x * 0.055 + vBiomeWorldPos.z * 0.047) * 0.5 + 0.5;
            return mix(gCol, sCol, smoothstep(0.55, 0.90, nMix) * 0.52);
          }
          if (b == 5) return sampleExtraGround(vec2(0.0, 0.5), tileUv * 1.15);
          return sampleMeadowGrassLayered(vBiomeWorldPos.xz, tileUv, camDist);
        }

        vec3 sampleBankColor(float code, vec2 tileUv, vec2 wp) {
          int k = int(floor(code * 255.0 + 0.5));
          vec2 rotUv = vec2(wp.x * 0.78 - wp.y * 0.62, wp.x * 0.62 + wp.y * 0.78) * 0.048 + vec2(0.29, 0.53);
          if (k == 1) {
            // Stony cobble & pale pebble beach (two rotated PS1 scales for non-repeating look)
            vec3 gA = sampleExtraGround(vec2(0.5, 0.5), tileUv * 1.45);
            vec3 gB = sampleExtraGround(vec2(0.5, 0.5), rotUv * 1.72);
            vec3 rSlab = sampleMainGround(vec2(0.0, 0.0), tileUv * 0.82);
            float patchMix = sin(wp.x * 0.055 + cos(wp.y * 0.049)) * 0.5 + 0.5;
            vec3 pebble = mix(gA, gB, 0.46);
            pebble = mix(pebble, rSlab, smoothstep(0.58, 0.90, patchMix) * 0.34);
            return pebble * vec3(1.14, 1.13, 1.09);
          }
          if (k == 2) return sampleExtraGround(vec2(0.0, 0.5), tileUv * 1.15);    // sand (slow flat water)
          if (k == 3) return sampleExtraGround(vec2(0.0, 0.0), tileUv * 1.05);    // mud (slow flat inland)
          if (k == 4) {
            // Fractured pale coastal limestone shelves & rock ledges (PS1 blocky slab grain)
            vec3 rA = sampleMainGround(vec2(0.0, 0.0), tileUv * 0.92);
            vec3 rB = sampleMainGround(vec2(0.0, 0.0), rotUv * 0.85);
            vec3 gF = sampleExtraGround(vec2(0.5, 0.5), tileUv * 1.55);
            float slabMix = sin(wp.x * 0.041 - cos(wp.y * 0.037)) * 0.5 + 0.5;
            float pebblePocket = smoothstep(0.62, 0.92, sin(wp.x * 0.079 + wp.y * 0.063) * 0.5 + 0.5);
            vec3 shelf = mix(rA, rB, smoothstep(0.28, 0.72, slabMix) * 0.55);
            shelf = mix(shelf, gF, pebblePocket * 0.32);
            return shelf * vec3(1.22, 1.20, 1.14);
          }
          if (k == 5) {                                                           // reeds (calm shallows)
            vec3 g = sampleMainGround(vec2(0.5, 0.5), tileUv * 1.3);
            vec3 m = sampleExtraGround(vec2(0.0, 0.0), tileUv * 1.0);
            return mix(m, g * vec3(0.95, 1.06, 0.72), 0.62);
          }
          if (k == 6) {
            // Wide pale bleached sand & Voronoi-cracked dried lakebed mudflat (warm/Balaton-style shore)
            vec3 sA = sampleExtraGround(vec2(0.0, 0.5), tileUv * 1.05);
            vec3 sB = sampleExtraGround(vec2(0.0, 0.5), rotUv * 1.35);
            vec3 mA = sampleExtraGround(vec2(0.0, 0.0), tileUv * 0.92);
            float patchM = sin(wp.x * 0.036 + cos(wp.y * 0.031)) * 0.5 + 0.5;
            vec3 sandBase = mix(sA, sB, 0.42);
            return mix(sandBase, mA, smoothstep(0.42, 0.82, patchM) * 0.44);
          }
          return sampleExtraGround(vec2(0.0, 0.5), tileUv);
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `vec2 worldUv = clamp((vBiomeWorldPos.xz + uWorldSizeM * 0.5) / uWorldSizeM, 0.0, 1.0);
        vec2 wp = vBiomeWorldPos.xz;
        vec2 invS = 1.0 / max(vec2(1.0), vec2(uBiomeTexSize));

        // Sample water bank weights FIRST on exact unwarped worldUv so shorelines, wetlands,
        // forest floors, and 3D trees all stay locked to the exact same world coordinates.
        vec2 btc = worldUv * (uBiomeTexSize - 1.0);
        vec2 btc0 = floor(btc);
        vec2 bf = btc - btc0;
        vec2 buv00 = (btc0 + 0.5) * invS;
        vec2 buv10 = (btc0 + vec2(1.5, 0.5)) * invS;
        vec2 buv01 = (btc0 + vec2(0.5, 1.5)) * invS;
        vec2 buv11 = (btc0 + vec2(1.5, 1.5)) * invS;
        vec2 bk00 = texture2D(uBiomeBankMap, buv00).gb;
        vec2 bk10 = texture2D(uBiomeBankMap, buv10).gb;
        vec2 bk01 = texture2D(uBiomeBankMap, buv01).gb;
        vec2 bk11 = texture2D(uBiomeBankMap, buv11).gb;
        vec2 bfs = bf * bf * (3.0 - 2.0 * bf);
        float w00 = (1.0 - bfs.x) * (1.0 - bfs.y) * bk00.g;
        float w10 = bfs.x * (1.0 - bfs.y) * bk10.g;
        float w01 = (1.0 - bfs.x) * bfs.y * bk01.g;
        float w11 = bfs.x * bfs.y * bk11.g;
        float bW = w00 + w10 + w01 + w11;

        // Gentle organic domain warp ONLY away from water banks (eliminates the old 95 m shift
        // that pushed wetland mud & forest floors far away from ponds, rivers, and real trees).
        vec2 wr1 = vec2(wp.x * 0.80 - wp.y * 0.60, wp.x * 0.60 + wp.y * 0.80);
        vec2 wr2 = vec2(wp.x * 0.36 + wp.y * 0.93, -wp.x * 0.93 + wp.y * 0.36);
        float nearBankDamp = 1.0 - smoothstep(0.02, 0.25, bW);
        float warpAmpM = clamp(uBiomeCellM * 0.42, 4.0, 22.0) * nearBankDamp;
        vec2 edgeWarp = (
          vec2(
            sin(wr1.y * 0.021 + cos(wr1.x * 0.017)) * 0.68 + sin(wr2.x * 0.047 + cos(wr2.y * 0.039)) * 0.32,
            cos(wr1.x * 0.019 - sin(wr1.y * 0.018)) * 0.68 + cos(wr2.y * 0.043 - sin(wr2.x * 0.037)) * 0.32
          )
        ) * (warpAmpM / max(200.0, uWorldSizeM));
        vec2 warpedUv = clamp(worldUv + edgeWarp, 0.0, 1.0);

        // 4-tap bilinear biome blending on gently warped UVs
        vec2 tc = warpedUv * (uBiomeTexSize - 1.0);
        vec2 tc0 = floor(tc);
        vec2 f = tc - tc0;
        vec2 uv00 = (tc0 + 0.5) * invS;
        vec2 uv10 = (tc0 + vec2(1.5, 0.5)) * invS;
        vec2 uv01 = (tc0 + vec2(0.5, 1.5)) * invS;
        vec2 uv11 = (tc0 + vec2(1.5, 1.5)) * invS;

        // Precomputed LOD-independent heightfield curvature & smooth normal (avoids dFdx/dFdy triangle/LOD seams)
        float ridgeCurvShared = 0.0;
        vec3 hfNorm = vBiomeWorldNormal;
        if (uHasCurvMap > 0.5) {
          vec2 curvUv = (worldUv * (uCurvTexSize - 1.0) + 0.5) / uCurvTexSize;
          vec3 curvData = texture2D(uCurvMap, curvUv).rgb;
          ridgeCurvShared = clamp(curvData.r * 2.0 - 1.0, -1.0, 1.0);
          float hnx = clamp(curvData.g * 2.0 - 1.0, -1.0, 1.0);
          float hnz = clamp(curvData.b * 2.0 - 1.0, -1.0, 1.0);
          float hny = sqrt(max(0.0, 1.0 - min(0.999, hnx * hnx + hnz * hnz)));
          hfNorm = normalize(vec3(hnx, hny, hnz));
        }

        vec2 tileUv = vBiomeWorldPos.xz * 0.065;
        float camDist = length(vBiomeWorldPos - uCameraPos);
        float elevM = vBiomeWorldPos.y;
        vec3 c00 = sampleBiomeColor(texture2D(uBiomeBankMap, uv00).r, tileUv, camDist, elevM, hfNorm);
        vec3 c10 = sampleBiomeColor(texture2D(uBiomeBankMap, uv10).r, tileUv, camDist, elevM, hfNorm);
        vec3 c01 = sampleBiomeColor(texture2D(uBiomeBankMap, uv01).r, tileUv, camDist, elevM, hfNorm);
        vec3 c11 = sampleBiomeColor(texture2D(uBiomeBankMap, uv11).r, tileUv, camDist, elevM, hfNorm);
        vec3 col = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);

        // Domain-warped organic multi-scale variation (replaces aligned sin*cos checkerboards)
        vec2 dwA = wp + vec2(
          sin(wr1.y * 0.031 + cos(wr2.x * 0.023)) * 18.0,
          cos(wr1.x * 0.029 - sin(wr2.y * 0.027)) * 18.0
        );
        vec2 rotSurf = vec2(dwA.x * 0.78 - dwA.y * 0.62, dwA.x * 0.62 + dwA.y * 0.78);
        vec2 rotFine = vec2(wp.x * 0.44 + wp.y * 0.90, -wp.x * 0.90 + wp.y * 0.44);
        float orgMacro = texture2D(uGrimeTex, dwA * 0.0085).r;
        float orgMid = texture2D(uGrimeTex, rotSurf * 0.029 + vec2(0.31, 0.73)).r;
        float orgFine = texture2D(uGrimeTex, rotFine * 0.088 + vec2(0.17, 0.53)).r;
        float sPatchA = clamp(orgMacro * 0.62 + orgMid * 0.38, 0.0, 1.0);
        float sPatchB = clamp(orgMid * 0.58 + orgFine * 0.42, 0.0, 1.0);
        float sFine = orgFine;

        // Open-ground & wetland surface maps sampled on exact worldUv (aligned with water & trees!)
        float surfWet = 0.0;
        float surfDry = 0.0;
        float surfHeath = 0.0;
        float surfMtn = 0.0;
        if (uHasSurfaceMap > 0.5) {
          vec4 surfSample = texture2D(uSurfaceMap, worldUv);
          surfWet = clamp(surfSample.r, 0.0, 1.0);
          surfDry = clamp(surfSample.g, 0.0, 1.0);
          surfHeath = clamp(surfSample.b, 0.0, 1.0);
          surfMtn = clamp(surfSample.a, 0.0, 1.0);
        }

        // Open-ground & transition biome surface differentiation (wetlands, dry grasslands, heathlands, mountain meadows)
        if (uHasSurfaceMap > 0.5) {
          float dithSurf = (bayer4Floor(gl_FragCoord.xy) - 0.5) * 0.12 * (1.0 - smoothstep(65.0, 145.0, camDist));

          // Dry grassland: muted straw-olive grass with sparse warm earth break-up (never desert sand)
          if (surfDry > 0.06) {
            float dryW = smoothstep(0.14, 0.86, surfDry + (sPatchA - 0.5) * 0.18 + dithSurf * 0.4);
            vec3 drySoil = sampleMainGround(vec2(0.5, 0.0), rotSurf * 0.092 + vec2(0.23, 0.41)) * vec3(0.96, 0.90, 0.68);
            vec3 dryGrass = col * vec3(1.08, 1.00, 0.72);
            float bareMask = smoothstep(0.64, 0.92, sPatchA * 0.58 + sFine * 0.42 + dithSurf);
            col = mix(col, mix(dryGrass, drySoil, bareMask * 0.36), dryW * 0.64);
          }

          // Heathland / shrubland: muted olive-heather and peaty scrub floor with cool moss pockets
          if (surfHeath > 0.08) {
            float heathW = smoothstep(0.16, 0.88, surfHeath + (sPatchB - 0.5) * 0.16 + dithSurf * 0.4);
            vec3 scrubTex = sampleMainGround(vec2(0.0, 0.5), rotSurf * 0.115 + vec2(0.41, 0.17));
            vec3 heathTone = mix(vec3(0.92, 0.86, 0.72), vec3(0.84, 0.78, 0.82), smoothstep(0.50, 0.86, sPatchB));
            col = mix(col, scrubTex * heathTone * (0.86 + sFine * 0.22), heathW * 0.44);
          }

          // Mountain meadow: cooler fresh upland green turf with subtle alpine moss & herb variation
          if (surfMtn > 0.08) {
            float mtnW = smoothstep(0.16, 0.88, surfMtn + dithSurf * 0.35);
            vec3 mtnTurf = col * mix(vec3(0.86, 1.02, 0.88), vec3(0.96, 1.06, 0.82), sPatchA);
            col = mix(col, mtnTurf, mtnW * 0.42);
          }

          // Wetlands / marshes: gradual transition through lush wet grass -> mossy hummocks -> dark damp mud/peat
          if (surfWet > 0.05) {
            float wetBreak = (sPatchA - 0.5) * 0.22 + (sPatchB - 0.5) * 0.12;
            float wetOuter = smoothstep(0.08, 0.56, surfWet + wetBreak * 0.75 + dithSurf * 0.4);
            float wetInner = smoothstep(0.32, 0.88, surfWet + wetBreak + dithSurf * 0.5);
            vec3 mudTex = sampleExtraGround(vec2(0.0, 0.0), tileUv * 1.12);
            vec3 bogMoss = sampleMainGround(vec2(0.5, 0.5), rotSurf * 0.086 + vec2(0.13, 0.67)) * vec3(0.68, 0.94, 0.56);
            vec3 wetGrass = col * vec3(0.78, 0.94, 0.68);
            float hummock = smoothstep(0.46, 0.82, sPatchA * 0.64 + sFine * 0.36);
            float mudPool = smoothstep(0.52, 0.86, (1.0 - sPatchA) * 0.60 + sPatchB * 0.40 + dithSurf * 0.5);
            vec3 marshCol = mix(wetGrass, bogMoss, hummock * 0.62);
            marshCol = mix(marshCol, mudTex * vec3(0.70, 0.69, 0.58), mudPool * 0.66 * wetInner);
            col = mix(col, marshCol, mix(wetOuter * 0.52, 0.78, wetInner));
          }
        }

        // Warm-belt biome weights (R=hotDesert, G=savanna, B=rainforest, A=med+groves; uPalmMap.r=palm oasis/shore).
        // Strictly 0 on temperate maps so Transylvania / Alps pixels stay 100% unchanged.
        float warmDesert = 0.0;
        float warmSavanna = 0.0;
        float warmRainforest = 0.0;
        float warmMed = 0.0;
        float warmPalm = 0.0;
        float oasisProx = 0.0;
        float oasisFlag = 0.0;
        float paradiseLocalW = 0.0;
        float seaBeachProx = 0.0;
        float warmTotal = 0.0;
        if (uHasWarmMap > 0.5) {
          vec4 warmSample = texture2D(uWarmMap, worldUv);
          warmDesert = clamp(warmSample.r, 0.0, 1.0);
          warmSavanna = clamp(warmSample.g, 0.0, 1.0);
          warmRainforest = clamp(warmSample.b, 0.0, 1.0);
          warmMed = clamp(warmSample.a, 0.0, 1.0);
        }
        if (uHasPalmMap > 0.5) {
          vec4 palmSample = texture2D(uPalmMap, worldUv);
          warmPalm = clamp(palmSample.r, 0.0, 1.0);
          oasisProx = clamp(palmSample.g, 0.0, 1.0);
          oasisFlag = clamp(palmSample.b, 0.0, 1.0);
          if (uTropicalParadise > 0.01 && oasisFlag < 0.25) {
            paradiseLocalW = clamp(palmSample.a, 0.0, 1.0);
            seaBeachProx = oasisProx;
            // Do not double-apply temperate coastal palm dirt styling over paradise beaches
            oasisProx = 0.0;
          }
        }
        float tpMask = clamp(max(uTropicalParadise, paradiseLocalW) * uTropicalParadise, 0.0, 1.0);
        warmTotal = clamp(warmDesert + warmSavanna + warmRainforest + warmMed + warmPalm + tpMask, 0.0, 1.0);

        if (uHasEcoMap > 0.5) {
          // Sample forest-floor eco map on exact worldUv so moss/litter sits strictly under actual 3D trees
          vec4 eco = texture2D(uEcoMap, worldUv);
          vec3 ecoTint = clamp(eco.rgb * (1.0 / 0.83), vec3(0.72), vec3(1.22));
          // Keep green-protection clamp strictly on temperate maps; lift in warm-belt zones for golden sand / red earth
          float ecoRMax = mix(ecoTint.g * 1.18, 1.42, warmTotal);
          ecoTint.r = min(ecoTint.r, ecoRMax);
          float ecoW = clamp(eco.a, 0.0, 1.0);
          vec3 floorTex = sampleForestGroundLayered(vBiomeWorldPos.xz, camDist, elevM);
          // Darken forest floor into damp peaty moss inside wetland woods
          if (surfWet > 0.18) {
            vec3 wetMud = sampleExtraGround(vec2(0.0, 0.0), tileUv * 1.08) * vec3(0.68, 0.68, 0.58);
            floorTex = mix(floorTex * vec3(0.78, 0.90, 0.74), wetMud, smoothstep(0.28, 0.84, surfWet) * 0.44);
          }
          float dithEco = (bayer4Floor(gl_FragCoord.xy) - 0.5) * 0.12 * (1.0 - smoothstep(65.0, 140.0, camDist));
          float ecoBreak = (sPatchB - 0.5) * 0.16;
          float ecoBlend = clamp(smoothstep(0.32, 0.90, ecoW + ecoBreak + dithEco), 0.0, 1.0);
          // Suppress temperate green forest-moss carpet on hot desert dunes & palm oases
          ecoBlend *= (1.0 - smoothstep(0.18, 0.72, max(warmDesert, warmPalm * 0.95)));
          col = mix(col, floorTex * ecoTint, ecoBlend * 0.68);
        }

        // Subtle regional colour template tint (lift red clamp in warm-belt regions so Sahara/savanna stay warm)
        vec3 regTint = texture2D(uTintMap, worldUv).rgb;
        float tLum = max(0.08, dot(regTint, vec3(0.299, 0.587, 0.114)));
        vec3 chromaTint = clamp(regTint / tLum, vec3(0.84), vec3(1.16));
        chromaTint.r = min(chromaTint.r, mix(chromaTint.g * 1.03, 1.38, warmTotal));
        col *= mix(vec3(1.0), chromaTint, mix(0.16, 0.28, warmTotal));

        // Procedural PS1 warm-belt ground differentiation (active only when warmTotal > 0)
        if (warmTotal > 0.01) {
          float dithWarm = (bayer4Floor(gl_FragCoord.xy) - 0.5) * 0.08 * (1.0 - smoothstep(60.0, 150.0, camDist));
          vec3 sandBase = sampleExtraGround(vec2(0.0, 0.5), tileUv * 0.92);
          float sandGrain = texture2D(uGrimeTex, wp * 0.16).r;
          float warmSlope = 1.0 - clamp(hfNorm.y, 0.0, 1.0);

          // 1. Hot desert (Erg Chebbi / Sahara): golden-ochre wind-rippled dunes, shaded terracotta slip-faces, gravel flats
          if (warmDesert > 0.04) {
            float dw = smoothstep(0.04, 0.72, warmDesert);
            float rippleCoord = dot(wp, vec2(0.82, 0.57)) * 0.42 + sPatchA * 2.2;
            float rippleFine = sin(rippleCoord * 3.1 + sin(dot(wp, vec2(-0.57, 0.82)) * 0.18) * 1.8) * 0.5 + 0.5;
            float rippleFade = 1.0 - smoothstep(38.0, 140.0, camDist);
            float duneFacing = clamp(dot(normalize(hfNorm), normalize(vec3(0.62, 0.42, -0.66))), 0.0, 1.0);
            float gravelMask = smoothstep(0.68, 0.94, (1.0 - sPatchA) * 0.65 + (1.0 - warmSlope * 5.0) * 0.35);

            vec3 duneCrest = vec3(0.84, 0.56, 0.30);   // rippled orange Sahara dune crest
            vec3 duneSlip = vec3(0.52, 0.30, 0.16);    // shaded burnt-orange slip face
            vec3 gravelPlain = vec3(0.47, 0.36, 0.27); // stony reg desert gravel plain
            vec3 desertCol = mix(duneSlip, duneCrest, clamp(duneFacing * 0.78 + sPatchA * 0.22, 0.0, 1.0));
            desertCol = mix(desertCol, gravelPlain, gravelMask * 0.46);
            // Crisp PS1 wind-ripple bands + fine sand sparkle
            desertCol *= mix(0.91, 1.08, rippleFine * rippleFade + 0.5 * (1.0 - rippleFade));
            desertCol *= (0.90 + sandBase.g * 0.16 + (sandGrain - 0.5) * 0.07 + dithWarm);
            col = mix(col, desertCol, dw);
          }

          // 2. African savanna: rust-red laterite, sandy tan soil, dark cracked mud in low spots,
          //    winding animal trails, and hemisphere-accurate wet/dry season (green+puddles vs gold+bare patches)
          if (warmSavanna > 0.04) {
            float sw = smoothstep(0.08, 0.78, warmSavanna);
            float savWet = clamp(uSavannaWetness, 0.0, 1.0);

            // Rotated secondary tile UV to break visible low-res PS1 repetition
            vec2 savUvA = tileUv * 0.85;
            vec2 savUvB = vec2(tileUv.x * 0.71 - tileUv.y * 0.52, tileUv.x * 0.52 + tileUv.y * 0.71);

            vec3 lateriteCol = mix(sampleSavannaGround(0.0, savUvA), sampleSavannaGround(0.0, savUvB * 1.12), 0.38);
            vec3 sandyTanCol = mix(sampleSavannaGround(1.0, savUvA * 0.92), sampleSavannaGround(1.0, savUvB * 1.08), 0.36);
            vec3 crackedMudCol = sampleSavannaGround(2.0, savUvA * 1.04);

            // Soil mosaic: rust-red laterite & sandy tan across open plains, dark cracked mud in low damp hollows
            float flatHollow = clamp((1.0 - smoothstep(0.02, 0.16, warmSlope)) * 0.65 + surfWet * 0.55, 0.0, 1.0);
            float mudMask = smoothstep(0.60, 0.90, (1.0 - sPatchA) * 0.52 + flatHollow * 0.48 + dithWarm * 0.5);
            vec3 savSoil = mix(lateriteCol, sandyTanCol, smoothstep(0.28, 0.76, sPatchB + (sFine - 0.5) * 0.20));
            savSoil = mix(savSoil, crackedMudCol * mix(1.0, 0.68, savWet), mudMask * mix(0.62, 0.88, savWet));

            // Seasonal grass layer: hot sun-baked golden amber/straw (dry) -> warm olive-gold (wet), never lime green
            vec3 dryStraw = mix(vec3(0.68, 0.50, 0.21), vec3(0.84, 0.64, 0.28), sPatchA);
            vec3 wetOliveGold = mix(vec3(0.46, 0.44, 0.19), vec3(0.60, 0.54, 0.23), sPatchA);
            vec3 savGrass = mix(dryStraw, wetOliveGold, savWet);
            savGrass *= (0.88 + sandBase.g * 0.20 + (sFine - 0.5) * 0.08);

            // Bare rust-red laterite & sandy tan earth stay visible in both seasons (expands further in dry season)
            float bareBias = mix(0.66, 0.44, savWet);
            float barePatch = smoothstep(0.38, 0.84, sPatchB * 0.52 + (1.0 - sPatchA) * 0.38 + (bareBias - 0.45) + dithWarm);
            vec3 savCol = mix(savGrass, savSoil, clamp(barePatch * mix(0.76, 0.50, savWet) + mudMask * 0.45, 0.0, 0.94));

            // Subtle winding animal trails carved through grass on flat/gently rolling ground
            float trailWarpA = sin(wp.y * 0.036 + sPatchA * 2.4) * 14.0 + sin(wp.y * 0.091) * 4.5;
            float trailWarpB = cos(wp.x * 0.028 + sPatchB * 2.1) * 16.0 + cos(wp.x * 0.077) * 5.0;
            float dTrailA = abs(fract((wp.x + trailWarpA) * 0.0115) - 0.5) / 0.0115;
            float dTrailB = abs(fract((wp.y + trailWarpB) * 0.0095) - 0.5) / 0.0095;
            float trailMask = max(1.0 - smoothstep(0.65, 1.95, dTrailA), 1.0 - smoothstep(0.70, 2.05, dTrailB));
            trailMask *= (1.0 - smoothstep(0.10, 0.22, warmSlope)) * smoothstep(0.26, 0.58, sPatchA + 0.20);
            vec3 trailCol = mix(sandyTanCol, lateriteCol, 0.42) * (0.90 + (sandGrain - 0.5) * 0.10);
            savCol = mix(savCol, trailCol, trailMask * 0.72);

            // Wet-season shallow rainwater puddles on flat low mud spots
            if (savWet > 0.32) {
              float puddleNoise = smoothstep(0.72, 0.91, (1.0 - sPatchA) * 0.58 + (1.0 - sPatchB) * 0.42);
              float puddleMask = puddleNoise * mudMask * (1.0 - smoothstep(0.01, 0.06, warmSlope)) * smoothstep(0.32, 0.80, savWet);
              float puddleFresnel = pow(max(0.0, 1.0 - max(0.0, normalize(cameraPosition - vBiomeWorldPos).y)), 2.2);
              vec3 puddleTint = mix(vec3(0.24, 0.21, 0.16), vec3(0.46, 0.52, 0.54), 0.35 + puddleFresnel * 0.48);
              savCol = mix(savCol, puddleTint, puddleMask * 0.74 * (1.0 - smoothstep(90.0, 260.0, camDist)));
            }

            col = mix(col, savCol, sw * 0.96);
          }

          // 3. Tropical rainforest: deep wet dark-emerald mossy jungle floor + dark humus pockets
          if (warmRainforest > 0.04) {
            float rw = smoothstep(0.08, 0.76, warmRainforest);
            vec3 mossFloor = mix(vec3(0.11, 0.21, 0.10), vec3(0.16, 0.28, 0.13), sPatchA);
            vec3 darkHumus = vec3(0.12, 0.10, 0.07);
            float humusMask = smoothstep(0.56, 0.88, sPatchB + dithWarm);
            vec3 trfCol = mix(mossFloor, darkHumus, humusMask * 0.52);
            col = mix(col, trfCol * (0.88 + sFine * 0.24), rw * 0.76);
          }

          // 4. Mediterranean scrub & olive groves: pale warm limestone soil, dry straw-olive grass, red-tan earth
          if (warmMed > 0.04) {
            float mw = smoothstep(0.12, 0.82, warmMed);
            vec3 medGrass = mix(vec3(0.44, 0.46, 0.24), vec3(0.56, 0.50, 0.29), sPatchA);
            vec3 terraSoil = mix(vec3(0.54, 0.41, 0.29), vec3(0.64, 0.55, 0.42), sPatchB);
            float dryPatch = smoothstep(0.48, 0.84, sPatchB * 0.6 + warmSlope * 1.4 + dithWarm);
            vec3 medCol = mix(medGrass, terraSoil, dryPatch * 0.58);
            col = mix(col, medCol * (0.88 + sandBase.g * 0.20), mw * 0.62);
          }

          // 5. Desert oasis rings (0-15 m wet mud, 15-80 m dark silty soil + alfalfa plots + mud channels,
          //    80-150 m cracked pale clay with salt crust) & non-desert palm sandy shores
          if (warmPalm > 0.04) {
            float pw = smoothstep(0.06, 0.68, warmPalm);
            vec3 oasisCol;
            if (oasisFlag > 0.25 || warmDesert > 0.08) {
              // 0-15 m: dark wet silty mud right next to real water
              vec3 wetMudCol = mix(vec3(0.16, 0.12, 0.09), vec3(0.24, 0.18, 0.13), sPatchB);
              // 15-80 m: dark silty soil + small irrigated alfalfa plots + narrow mud channels
              vec3 siltySoil = mix(vec3(0.32, 0.24, 0.16), vec3(0.44, 0.34, 0.22), sPatchA);
              vec3 alfalfaCol = mix(vec3(0.19, 0.38, 0.12), vec3(0.29, 0.47, 0.16), sPatchB);
              vec2 plotUv = wp * 0.09 + vec2(sPatchA * 0.35, sPatchB * 0.35);
              vec2 cellF = abs(fract(plotUv) - 0.5);
              float channelLine = 1.0 - smoothstep(0.02, 0.085, min(0.5 - cellF.x, 0.5 - cellF.y));
              float alfalfaPlot = smoothstep(0.38, 0.64, sPatchA * 0.55 + (1.0 - sPatchB) * 0.45) * (1.0 - channelLine);
              vec3 innerCol = mix(siltySoil, alfalfaCol, alfalfaPlot * 0.78);
              innerCol = mix(innerCol, vec3(0.20, 0.15, 0.10), channelLine * 0.68);
              // 80-150 m: cracked pale clay with crusty pale salt efflorescence
              vec3 paleClay = mix(vec3(0.67, 0.59, 0.48), vec3(0.75, 0.67, 0.55), sPatchA);
              float crackA = abs(fract(wp.x * 0.42 + sin(wp.y * 0.31) * 0.35) - 0.5);
              float crackB = abs(fract(wp.y * 0.39 + cos(wp.x * 0.29) * 0.35) - 0.5);
              float crackLine = 1.0 - smoothstep(0.01, 0.055, min(crackA, crackB));
              float saltCrust = smoothstep(0.56, 0.88, sPatchB * 0.65 + (1.0 - warmSlope * 4.0) * 0.35 + dithWarm);
              vec3 outerCol = mix(paleClay, vec3(0.84, 0.80, 0.72), saltCrust * 0.64);
              outerCol *= (1.0 - crackLine * 0.28 * (1.0 - smoothstep(45.0, 120.0, camDist)));
              // Smoothly blend outer -> inner -> water-edge mud
              float innerMix = smoothstep(0.30, 0.56, oasisProx + (sPatchA - 0.5) * 0.12);
              float edgeMix = smoothstep(0.84, 0.96, oasisProx + (sPatchB - 0.5) * 0.06);
              oasisCol = mix(outerCol, innerCol, innerMix);
              oasisCol = mix(oasisCol, wetMudCol, edgeMix);
              oasisCol *= (0.90 + sandBase.g * 0.18 + (sandGrain - 0.5) * 0.06);
            } else {
              // Non-desert coastal sandy palm shore
              vec3 shoreSand = mix(vec3(0.62, 0.48, 0.31), vec3(0.73, 0.58, 0.38), sPatchA);
              vec3 shoreHumus = vec3(0.36, 0.27, 0.17);
              vec3 shoreLush = mix(vec3(0.22, 0.36, 0.14), vec3(0.34, 0.46, 0.19), sPatchB);
              float lushMask = smoothstep(0.28, 0.82, sPatchA * 0.60 + sPatchB * 0.40 + dithWarm);
              oasisCol = mix(shoreSand, shoreHumus, smoothstep(0.58, 0.90, 1.0 - sPatchA) * 0.42);
              oasisCol = mix(oasisCol, shoreLush, lushMask * 0.52);
              oasisCol *= (0.88 + sandBase.g * 0.20 + (sandGrain - 0.5) * 0.06);
            }
            col = mix(col, oasisCol, pw * 0.92 * (1.0 - tpMask * 0.85));
          }

          // 6. Tropical Palm Paradise (Hawaii / Polynesia / Seychelles / Caribbean):
          //    Lowland grass + dark red volcanic soil + forest leaf litter + mossy wet rock,
          //    plus sea-only beach zones (wet sand 0-3 m, dry beach 3-20 m, back of beach 10-50 m)
          if (tpMask > 0.02) {
            vec3 redVolcSoil = mix(vec3(0.38, 0.16, 0.10), vec3(0.50, 0.23, 0.14), sPatchA);
            vec3 tropGrass = mix(vec3(0.18, 0.46, 0.14), vec3(0.30, 0.58, 0.19), sPatchB);
            vec3 leafLitter = mix(vec3(0.24, 0.18, 0.10), vec3(0.16, 0.28, 0.11), sPatchA);
            vec3 mossyWetRock = mix(vec3(0.14, 0.16, 0.15), vec3(0.16, 0.34, 0.14), smoothstep(0.36, 0.78, sPatchB));

            float valleyFactor = smoothstep(115.0, 210.0, elevM);
            float soilPocket = smoothstep(0.52, 0.84, (1.0 - sPatchA) * 0.58 + warmSlope * 1.45 + dithWarm * 0.5);
            vec3 tpInland = mix(tropGrass, redVolcSoil, soilPocket * mix(0.46, 0.68, valleyFactor));
            tpInland = mix(tpInland, leafLitter, valleyFactor * smoothstep(0.44, 0.82, sPatchB) * 0.58);
            tpInland = mix(tpInland, mossyWetRock, smoothstep(0.16, 0.34, warmSlope) * 0.55);
            tpInland *= (0.88 + sandBase.g * 0.22 + (sFine - 0.5) * 0.08);

            // Strictly sea-only beach zones (seaBeachProx == 0 on inland lakes and rivers!)
            if (seaBeachProx > 0.004 && elevM < 32.0) {
              float edgeWobbleM = (sPatchA - 0.5) * 6.5 + (sPatchB - 0.5) * 2.8;
              float seaDistM = max(0.0, (1.0 - seaBeachProx) * 55.0 + edgeWobbleM);
              float volcLocal = uTropicalVolcanic;
              if (uHasWaterDepthMap > 0.5) {
                volcLocal = texture2D(uWaterDepthMap, worldUv).a;
              }
              float volcMask = smoothstep(0.28, 0.78, volcLocal + (sPatchB - 0.5) * 0.22);

              // Footprint-scale sand ripples on dry beach (faded smoothly at distance to avoid aliasing)
              float sandRipFade = 1.0 - smoothstep(18.0, 75.0, camDist);
              float ripPattern = sin(wp.x * 1.65 + sin(wp.y * 0.92) * 1.4) * 0.5 + 0.5;
              float microGrain = (sandGrain - 0.5) * 0.09 * sandRipFade;

              // Golden-white coral sand vs dark volcanic black sand
              vec3 goldSandDry = mix(vec3(0.84, 0.76, 0.56), vec3(0.92, 0.86, 0.68), sPatchA);
              goldSandDry *= mix(0.93, 1.06, ripPattern * sandRipFade + 0.5 * (1.0 - sandRipFade)) + microGrain;
              vec3 blackSandDry = mix(vec3(0.11, 0.11, 0.12), vec3(0.17, 0.16, 0.16), sPatchA);
              blackSandDry *= mix(0.90, 1.12, ripPattern * sandRipFade + 0.5 * (1.0 - sandRipFade)) + microGrain * 0.6;
              vec3 drySandCol = mix(goldSandDry, blackSandDry, volcMask);

              // Wet sand (0-3 m): darker, glossy damp surface right along the surf line
              float wetSandW = 1.0 - smoothstep(1.8, 3.9, seaDistM);
              vec3 wetSandCol = drySandCol * mix(vec3(0.62, 0.58, 0.52), vec3(0.54, 0.54, 0.58), volcMask);
              float wetFres = pow(max(0.0, 1.0 - max(0.0, normalize(cameraPosition - vBiomeWorldPos).y)), 2.8);
              wetSandCol += vec3(0.10, 0.13, 0.14) * wetFres * wetSandW * (1.0 - smoothstep(35.0, 120.0, camDist));

              // Back of beach (10-50 m): organic blend from sand through sandy coastal humus to lush turf
              float backSandW = 1.0 - smoothstep(18.0, 48.0, seaDistM + dithWarm * 8.0);
              vec3 backTransition = mix(tpInland, mix(drySandCol, redVolcSoil, 0.24), backSandW * 0.82);
              vec3 beachCol = mix(backTransition, drySandCol, 1.0 - smoothstep(14.0, 22.0, seaDistM));
              beachCol = mix(beachCol, wetSandCol, wetSandW);
              float elevBeachFade = 1.0 - smoothstep(8.0, 26.0, elevM);
              tpInland = mix(tpInland, beachCol, elevBeachFade);
            }

            col = mix(col, tpInland, tpMask * 0.96);
          }
        }

        // Dual-scale procedural grime detail break-up (fade fine grain out at distance to avoid speckle noise)
        float fineGrimeFade = 1.0 - smoothstep(140.0, 280.0, camDist);
        vec3 grime = texture2D(uGrimeTex, vBiomeWorldPos.xz * 0.025).rgb;
        vec3 grimeFine = mix(vec3(0.78), texture2D(uGrimeTex, vBiomeWorldPos.xz * 0.14).rgb, fineGrimeFade);
        col *= clamp(mix(vec3(1.0), grime * grimeFine * 2.02, 0.34), vec3(0.72), vec3(1.24));

        // Distance-based organic shoreline transition:
        // - Stony/rocky coasts: dark wet waterline limestone -> bleached pale fractured rock & pebbles -> Bayer-dithered scrub edge (no brown mud!)
        // - Sandy/muddy warm coasts & lakes: wet silt waterline -> pale bleached sand -> cracked dried mudflat -> damp marsh-grass rim
        // - River/wetland banks: water -> wet mud/sand -> damp soil/reeds -> wet grass -> meadow
        if (bW > 0.005) {
          vec3 bSum = vec3(0.0);
          float wStony = 0.0;
          float wSandyMud = 0.0;
          if (w00 > 0.002) {
            bSum += sampleBankColor(bk00.r, tileUv, wp) * w00;
            int k00 = int(floor(bk00.r * 255.0 + 0.5));
            if (k00 == 1 || k00 == 4) wStony += w00;
            if (k00 == 6) wSandyMud += w00;
          }
          if (w10 > 0.002) {
            bSum += sampleBankColor(bk10.r, tileUv, wp) * w10;
            int k10 = int(floor(bk10.r * 255.0 + 0.5));
            if (k10 == 1 || k10 == 4) wStony += w10;
            if (k10 == 6) wSandyMud += w10;
          }
          if (w01 > 0.002) {
            bSum += sampleBankColor(bk01.r, tileUv, wp) * w01;
            int k01 = int(floor(bk01.r * 255.0 + 0.5));
            if (k01 == 1 || k01 == 4) wStony += w01;
            if (k01 == 6) wSandyMud += w01;
          }
          if (w11 > 0.002) {
            bSum += sampleBankColor(bk11.r, tileUv, wp) * w11;
            int k11 = int(floor(bk11.r * 255.0 + 0.5));
            if (k11 == 1 || k11 == 4) wStony += w11;
            if (k11 == 6) wSandyMud += w11;
          }
          vec3 bCol = bSum / max(0.001, bW);
          float wRawS = clamp(wSandyMud / max(0.001, bW), 0.0, 1.0);
          float wRawR = clamp(wStony / max(0.001, bW), 0.0, 1.0);
          float wRawO = max(0.0, 1.0 - wRawS - wRawR);
          // Organic transition wobble strictly inside mixed zones (0 at pure boundaries) so bank types never meet along a straight line
          float shareNoise = (sPatchA - 0.5) * 0.16 + (sPatchB - 0.5) * 0.10;
          float sW = wRawS > 0.001 ? clamp(wRawS + shareNoise * wRawS * (1.0 - wRawS) * 2.4, 0.0, 1.0) : 0.0;
          float rW = wRawR > 0.001 ? clamp(wRawR - shareNoise * wRawR * (1.0 - wRawR) * 2.4, 0.0, 1.0) : 0.0;
          float oW = wRawO;
          float wNorm = max(0.001, sW + rW + oW);
          float sandyMudShare = sW / wNorm;
          float stonyShare = rW / wNorm;
          float otherShare = oW / wNorm;

          // Organic transition width variation along shoreline so edges are never uniform ruler-lines
          float widthVar = mix(0.76, 1.32, sPatchA * 0.65 + sPatchB * 0.35);
          float bShaped = clamp(bW * widthVar, 0.0, 1.0);
          float wetEdge = smoothstep(0.68, 1.0, bW);
          float dithShore = (bayer4Floor(gl_FragCoord.xy) - 0.5) * 0.14 * (1.0 - smoothstep(90.0, 230.0, camDist));
          float bankEnv = smoothstep(0.005, 0.075, bW);

          vec3 baseCol = col;
          vec3 blendedCol = vec3(0.0);

          if (sandyMudShare > 0.004) {
            // 4-zone sandy/muddy lake & coastal flat (Tihany / Balaton style) with PS1 Bayer dithering
            float zNoise = (sPatchB - 0.5) * 0.18 + (sPatchA - 0.5) * 0.12 + dithShore;
            vec3 sandPale = sampleExtraGround(vec2(0.0, 0.5), tileUv * 1.02) * vec3(1.04, 1.02, 0.96);
            vec3 sandRot = sampleExtraGround(vec2(0.0, 0.5), rotSurf * 0.058 + vec2(0.27, 0.61));
            sandPale = mix(sandPale, sandRot, 0.38);
            vec3 crackedMud = sampleExtraGround(vec2(0.0, 0.0), tileUv * 0.94);
            // Zone 1: Wet darker greyish-ochre silt/sand hugging waterline
            float wetSiltW = smoothstep(0.70, 0.96, bW + zNoise * 0.35);
            vec3 wetSiltCol = mix(sandPale, crackedMud, 0.45) * vec3(0.66, 0.66, 0.60);
            // Zone 2: Pale bleached sandy/silty lower flat
            vec3 shoreFlat = mix(sandPale, crackedMud * vec3(1.02, 1.00, 0.94), smoothstep(0.32, 0.74, sPatchA) * 0.28);
            // Zone 3: Cracked pale-grey dried mudflat patches mixed with bleached sand
            float mudPatchW = smoothstep(0.58, 0.34, bShaped + zNoise * 0.4) * smoothstep(0.12, 0.30, bShaped + zNoise * 0.4);
            float mudBreak = smoothstep(0.28, 0.76, sPatchA * 0.6 + sPatchB * 0.4);
            shoreFlat = mix(shoreFlat, crackedMud, mudPatchW * mix(0.35, 0.88, mudBreak));
            // Combine wet waterline over lower/upper sand-mud flat
            shoreFlat = mix(shoreFlat, wetSiltCol, wetSiltW);
            // Zone 4: Blend sand/mudflat directly into natural underlying terrain (no synthetic green rim stripe or mound rings)
            float edgeNoise = (sPatchB - 0.5) * 0.34 + (sPatchA - 0.5) * 0.26 + dithShore * 0.9;
            float sandCover = smoothstep(0.04, 0.42, bShaped + edgeNoise * 0.55);
            vec3 colSandy = mix(baseCol, shoreFlat, sandCover);
            blendedCol += colSandy * sandyMudShare;
          }

          if (stonyShare > 0.004) {
            float stonyCore = smoothstep(0.06, 0.58, bShaped + (sPatchB - 0.5) * 0.18 + dithShore);
            float dryScrubHalo = smoothstep(0.02, 0.36, bShaped + (sPatchA - 0.5) * 0.10 + dithShore * 0.6);
            // Neutral weathered grey-tan stone transition (never injects green stripes across rock/sand)
            vec3 scrubStoneTint = mix(baseCol * vec3(0.92, 0.91, 0.88), bCol * vec3(0.98, 0.97, 0.93), 0.58);
            vec3 colStony = mix(baseCol, scrubStoneTint, dryScrubHalo * 0.72);
            // Keep inland dry rock bright sun-bleached limestone; darken only right at wet waterline
            float rockShelfVar = 0.90 + sPatchA * 0.20;
            vec3 stonyCol = bCol * rockShelfVar * mix(vec3(1.06, 1.05, 1.02), vec3(0.64, 0.68, 0.70), wetEdge);
            colStony = mix(colStony, stonyCol, stonyCore);
            blendedCol += colStony * stonyShare;
          }

          if (otherShare > 0.004) {
            float dampHalo = smoothstep(0.02, 0.44, bShaped + (sPatchA - 0.5) * 0.14 + dithShore * 0.55);
            float shoreCore = smoothstep(0.14, 0.78, bShaped + (sPatchB - 0.5) * 0.18 + dithShore * 0.85);
            // Neutral damp earth transition (no green contour tint across bare sand/soil)
            vec3 dampSoilTint = mix(baseCol * 0.86, bCol * 0.94, 0.38);
            vec3 colOther = mix(baseCol, dampSoilTint, dampHalo * 0.62);
            // Inner wet sand / mud / reed shoreline
            vec3 bColWet = bCol * mix(1.0, 0.86, wetEdge);
            colOther = mix(colOther, bColWet, shoreCore);
            blendedCol += colOther * otherShare;
          }

          float tpShoreSuppress = tpMask * smoothstep(0.04, 0.35, seaBeachProx) * (1.0 - smoothstep(10.0, 28.0, elevM));
          col = mix(baseCol, blendedCol, bankEnv * (1.0 - tpShoreSuppress * 0.92));
        }

        // Side-projected cracked cliff rock on steep slopes (suppressed on gentle natural riverbanks)
        float slope = 1.0 - clamp(hfNorm.y, 0.0, 1.0);
        float bankFactor = clamp(bW, 0.0, 1.0);
        float cliffStart = mix(0.20, 0.44, bankFactor);
        float cliffEnd = mix(0.40, 0.64, bankFactor);
        float cliffMask = smoothstep(cliffStart, cliffEnd, slope);
        if (cliffMask > 0.01) {
          vec3 nAbs = abs(hfNorm);
          float wx = nAbs.x * nAbs.x;
          float wz = nAbs.z * nAbs.z;
          wx *= wx;
          wz *= wz;
          float blendX = wx / max(1e-6, wx + wz);
          vec3 cliffCol;
          if (blendX > 0.98) {
            cliffCol = texture2D(uCliffTex, vBiomeWorldPos.zy * 0.036).rgb;
          } else if (blendX < 0.02) {
            cliffCol = texture2D(uCliffTex, vBiomeWorldPos.xy * 0.036).rgb;
          } else {
            vec3 cX = texture2D(uCliffTex, vBiomeWorldPos.zy * 0.036).rgb;
            vec3 cZ = texture2D(uCliffTex, vBiomeWorldPos.xy * 0.036).rgb;
            cliffCol = mix(cZ, cX, blendX);
          }
          // Cool grey stone variation (slate to limestone grey) + mossy green ledge pockets on moderate slopes
          float cVar = sin(vBiomeWorldPos.x * 0.021 + vBiomeWorldPos.z * 0.019 + vBiomeWorldPos.y * 0.035) * 0.5 + 0.5;
          float cCrack = sin(vBiomeWorldPos.x * 0.093 - vBiomeWorldPos.z * 0.081 + vBiomeWorldPos.y * 0.048) * 0.5 + 0.5;
          cliffCol *= mix(vec3(0.86, 0.90, 0.94), vec3(0.98, 1.00, 1.02), cVar);
          cliffCol *= mix(0.78, 1.06, cCrack);
          float ledgeGrass = smoothstep(0.45, 0.20, slope) * smoothstep(0.42, 0.78, cVar * 0.6 + cCrack * 0.4) * smoothstep(0.25, 0.85, max(0.0, hfNorm.y));
          if (ledgeGrass > 0.01) {
            vec3 lgCol = mix(vec3(0.22, 0.34, 0.16), vec3(0.32, 0.44, 0.21), cCrack) * (0.86 + grimeFine.g * 0.26);
            cliffCol = mix(cliffCol, lgCol, ledgeGrass * 0.62);
          }
          if (tpMask > 0.08) {
            // Tropical volcanic cliffs: dark basalt with sharp vertical flutes & hanging green vegetation
            // (replaces cool grey alpine limestone/slate completely where paradise dominates)
            float fluteCoord = blendX > 0.5 ? vBiomeWorldPos.z : vBiomeWorldPos.x;
            float fluteA = sin(fluteCoord * 0.19 + sin(fluteCoord * 0.07) * 1.4) * 0.5 + 0.5;
            float fluteB = sin(fluteCoord * 0.44 - vBiomeWorldPos.y * 0.015) * 0.5 + 0.5;
            float fluteShade = mix(0.62, 1.18, fluteA * 0.65 + fluteB * 0.35);
            vec3 basaltCol = mix(vec3(0.11, 0.11, 0.13), vec3(0.22, 0.21, 0.23), cVar) * fluteShade;
            float hangStreak = smoothstep(0.32, 0.78, fluteA * 0.55 + cCrack * 0.45) * smoothstep(0.58, 0.24, slope);
            float ledgeMoss = smoothstep(0.22, 0.80, max(0.0, hfNorm.y)) * smoothstep(0.35, 0.75, cVar);
            float vegCover = clamp(hangStreak * 0.78 + ledgeMoss * 0.68, 0.0, 0.92);
            vec3 hangGreen = mix(vec3(0.11, 0.30, 0.11), vec3(0.22, 0.46, 0.16), cCrack) * (0.85 + grimeFine.g * 0.28);
            vec3 tpCliff = mix(basaltCol, hangGreen, vegCover);
            cliffCol = mix(cliffCol, tpCliff, tpMask);
          }
          col = mix(col, cliffCol, cliffMask);
        }

        // Authentic PS1 submerged seabed (mud / sand / stone / rock) & exponential Beer-Lambert depth absorption
        if (uHasWaterDepthMap > 0.5) {
          vec4 wd = texture2D(uWaterDepthMap, worldUv);
          float seaDepthM = wd.r * 40.0;
          float isOceanBed = wd.g;
          float isSandyMudBed = wd.b;
          if (seaDepthM > 0.04) {
            float wetBlend = smoothstep(0.04, 0.90, seaDepthM + (sPatchB - 0.5) * 0.18);
            float midSandW = smoothstep(2.2, 5.4, seaDepthM) * (1.0 - smoothstep(8.2, 13.5, seaDepthM));
            float deepMudW = smoothstep(7.2, 14.5, seaDepthM);
            float rockOutcrop = smoothstep(0.14, 0.34, slope) + smoothstep(0.68, 0.92, sPatchA * 0.65 + sPatchB * 0.35) * 0.65;
            rockOutcrop = clamp(rockOutcrop, 0.0, 1.0);

            vec2 bedUvA = tileUv * 1.15;
            vec2 bedUvB = rotSurf * 0.072 + vec2(0.19, 0.43);
            vec3 bedRock = mix(sampleMainGround(vec2(0.0, 0.0), bedUvA * 0.85), sampleMainGround(vec2(0.0, 0.0), bedUvB), 0.45) * vec3(0.64, 0.68, 0.66);
            vec3 bedPebble = sampleExtraGround(vec2(0.5, 0.5), bedUvA * 1.35) * vec3(0.68, 0.70, 0.66);
            vec3 bedSand = sampleExtraGround(vec2(0.0, 0.5), bedUvA * 0.95) * vec3(0.84, 0.80, 0.66);
            // Subtle sand ripple bars in shallow/mid sunlit depths
            float sandRip = sin(wp.x * 0.55 + sin(wp.y * 0.28) * 1.8) * 0.5 + 0.5;
            bedSand *= mix(0.86, 1.08, sandRip * (1.0 - deepMudW));
            vec3 bedMud = sampleExtraGround(vec2(0.0, 0.0), bedUvA * 0.82) * vec3(0.56, 0.60, 0.52);

            float dithBed = (bayer4Floor(gl_FragCoord.xy) - 0.5) * 0.14 * (1.0 - smoothstep(45.0, 120.0, camDist));
            vec3 shallowBed = mix(bedRock, bedPebble, smoothstep(0.32, 0.68, sPatchB + dithBed));
            vec3 bedCol = mix(shallowBed, bedSand, midSandW * mix(0.82, 0.55, isOceanBed * 0.3));
            bedCol = mix(bedCol, bedMud, deepMudW);
            bedCol = mix(bedCol, bedRock * 0.78, rockOutcrop * (0.45 + 0.35 * (1.0 - deepMudW)));

            if (isSandyMudBed > 0.08) {
              // Pale sunlit rippled sand/silt bar across shallow warm lake & coastal beds (Balaton look)
              float barMask = smoothstep(0.08, 0.72, isSandyMudBed + (sPatchA - 0.5) * 0.14) * (1.0 - smoothstep(2.4, 4.8, seaDepthM));
              vec3 paleBar = mix(bedSand * vec3(1.10, 1.08, 0.98), bedMud * vec3(1.12, 1.12, 1.00), smoothstep(0.5, 0.9, sPatchA) * 0.25);
              bedCol = mix(bedCol, paleBar, barMask * 0.88);
            }

            // Tropical lagoon real-shallow seabed: bright coral sand (or dark volcanic sand) + dark coral reef patches
            float tpLagoon = tpMask * isOceanBed * (1.0 - smoothstep(6.2, 12.5, seaDepthM));
            if (tpLagoon > 0.01) {
              float volcBed = smoothstep(0.32, 0.78, wd.a);
              vec3 coralSand = mix(vec3(0.84, 0.80, 0.62), vec3(0.22, 0.22, 0.24), volcBed);
              coralSand *= mix(0.90, 1.10, sandRip);
              float reefPatch = smoothstep(0.58, 0.84, sPatchA * 0.62 + sPatchB * 0.38) *
                                smoothstep(1.1, 2.5, seaDepthM) * (1.0 - smoothstep(5.5, 8.8, seaDepthM));
              vec3 reefCol = mix(vec3(0.14, 0.24, 0.20), vec3(0.20, 0.27, 0.18), sPatchB);
              vec3 tpBed = mix(coralSand, reefCol, reefPatch * 0.78);
              bedCol = mix(bedCol, tpBed, tpLagoon * 0.92);
            }

            col = mix(col, bedCol, wetBlend);

            // Red-first Beer-Lambert water absorption so deep ocean beds darken into rich abyssal blue-teal
            // (attenuated when submerged and softened over real tropical sandy lagoons)
            float absScale = mix(0.85, 1.15, isOceanBed) * mix(1.0, 0.35, step(0.5, uUnderwater));
            vec3 absRates = mix(vec3(0.34, 0.14, 0.085), vec3(0.24, 0.065, 0.048), tpLagoon);
            vec3 absorb = exp(-seaDepthM * absRates * absScale);
            vec3 abyssCol = mix(vec3(0.03, 0.11, 0.15), vec3(0.015, 0.055, 0.095), isOceanBed);
            col = col * absorb + abyssCol * (1.0 - absorb.b) * 0.82;
          }
        }

        // Carpathian alpine & subalpine zones (wavy treeline; strictly dormant below ~0.78 * localTl)
        float snowMask = 0.0;
        float snowDeep = 0.0;
        float tlBase = max(120.0, uTreeLineM);
        float tlAmp = min(115.0, max(24.0, tlBase * 0.085));
        float tlWarpX = vBiomeWorldPos.x + sin(vBiomeWorldPos.z * 0.0012 + 0.7) * 120.0;
        float tlWarpZ = vBiomeWorldPos.z + cos(vBiomeWorldPos.x * 0.0013 - 0.5) * 120.0;
        float tlWave = (sin(tlWarpX * 0.0029 + cos(tlWarpZ * 0.0024)) * cos(tlWarpZ * 0.0031 - sin(tlWarpX * 0.0021)) * 0.5 + 0.5) * 2.0 - 1.0;
        float localTl = max(80.0, tlBase + tlWave * tlAmp);
        float localAltR = elevM / localTl;

        if (localAltR > 0.78 && bankFactor < 0.995 && tpMask < 0.45) {
          float subW = smoothstep(0.84, 0.94, localAltR) * (1.0 - smoothstep(1.02, 1.12, localAltR));
          float alpW = smoothstep(0.95, 1.08, localAltR);
          float zoneW = clamp(max(subW, alpW), 0.0, 1.0) * (1.0 - bankFactor);

          if (zoneW > 0.005) {
            float ridgeCurv = ridgeCurvShared;

            // Multi-scale organic noise (zero extra texture samplers)
            float nMacro = sin(vBiomeWorldPos.x * 0.013 + cos(vBiomeWorldPos.z * 0.011)) * cos(vBiomeWorldPos.z * 0.015 - 0.6) * 0.5 + 0.5;
            float nPatch = sin(vBiomeWorldPos.x * 0.031 - cos(vBiomeWorldPos.z * 0.029)) * cos(vBiomeWorldPos.z * 0.034 + 1.1) * 0.5 + 0.5;
            float nFine = sin(vBiomeWorldPos.x * 0.11 + vBiomeWorldPos.z * 0.095) * cos(vBiomeWorldPos.z * 0.13 - vBiomeWorldPos.x * 0.07) * 0.5 + 0.5;
            float nStreak = sin((vBiomeWorldPos.x * 0.048 + vBiomeWorldPos.z * 0.044) + elevM * 0.14) * 0.5 + 0.5;
            float detailVar = 0.84 + grimeFine.r * 0.30;

            // Fresh muted PS1 alpine grass in 4 natural shades (bright, olive, deep green, sparse yellow-green)
            vec3 grassBase = sampleMeadowGrassLayered(vBiomeWorldPos.xz, tileUv * 1.15, camDist);
            vec3 deepAlp = grassBase * vec3(0.76, 0.78, 0.72);
            vec3 oliveAlp = mix(grassBase * vec3(0.88, 0.89, 0.78), vec3(0.22, 0.28, 0.16), 0.34);
            vec3 brightAlp = mix(grassBase * vec3(0.96, 0.96, 0.82), vec3(0.28, 0.34, 0.18), 0.28);
            vec3 yGreenTuft = vec3(0.32, 0.36, 0.18) * detailVar;
            float gShade = nMacro * 0.58 + nPatch * 0.42;
            vec3 alpCol = mix(deepAlp, oliveAlp, smoothstep(0.20, 0.68, gShade));
            alpCol = mix(alpCol, brightAlp, smoothstep(0.48, 0.86, nPatch * 0.6 + (1.0 - nMacro) * 0.4) * 0.55);
            float ygTuft = smoothstep(0.76, 0.94, nMacro * 0.55 + nPatch * 0.45);
            alpCol = mix(alpCol, yGreenTuft, ygTuft * 0.36);
            float mossPocket = smoothstep(0.56, 0.86, (1.0 - nMacro) * 0.55 + nFine * 0.45);
            alpCol = mix(alpCol, vec3(0.20, 0.32, 0.16) * detailVar, mossPocket * 0.44);

            // Darker subalpine dwarf mountain pine, juniper & blueberry shrub patches (cool green, subtle heather accent)
            float shrubRaw = nMacro * 0.58 + nPatch * 0.42;
            float shrubMask = smoothstep(0.38, 0.72, shrubRaw) * clamp(subW + alpW * 0.20, 0.0, 1.0);
            float heatherT = smoothstep(0.72, 0.94, nPatch * 0.6 + nFine * 0.4);
            vec3 shrubCol = mix(vec3(0.14, 0.25, 0.14), vec3(0.21, 0.24, 0.18), heatherT) * (0.86 + grime.g * 0.28);
            alpCol = mix(alpCol, shrubCol, shrubMask * 0.72);

            // Cool grey rock & scree only on steep slopes, convex ridge crests, and concave gullies — gentle summits stay green
            float slopeSteep = smoothstep(0.13, 0.28, slope); // ~30° -> ~44°
            float crestRock = smoothstep(0.24, 0.72, ridgeCurv) * smoothstep(0.025, 0.095, slope) * smoothstep(0.28, 0.72, nStreak);
            float gullyRock = smoothstep(0.22, 0.68, -ridgeCurv) * smoothstep(0.035, 0.12, slope) * smoothstep(0.24, 0.68, nStreak);
            float screeRock = clamp(max(slopeSteep, max(crestRock * 0.88, gullyRock * 0.82)), 0.0, 1.0);
            // Break rock with mossy green ledges on moderate slopes
            float ledgeBreak = smoothstep(0.23, 0.06, slope) * smoothstep(0.36, 0.74, nPatch * 0.65 + nFine * 0.35) * 0.48;
            float rockExp = clamp(screeRock * (1.0 - ledgeBreak), 0.0, 1.0);
            if (rockExp > 0.01) {
              vec3 rkTex = sampleMainGround(vec2(0.0, 0.0), tileUv * 0.78);
              float slateVar = smoothstep(0.32, 0.76, nStreak);
              vec3 rkTint = mix(vec3(0.84, 0.88, 0.92), vec3(0.96, 0.98, 1.00), slateVar);
              float crackShade = 0.82 + nFine * 0.30;
              alpCol = mix(alpCol, rkTex * rkTint * crackShade, rockExp);
            }

            // Faint cool grey lichen-stone speckle on alpine flats for near & mid detail
            float stoneHint = smoothstep(0.82, 0.95, nFine * 0.65 + nPatch * 0.35) * alpW * (1.0 - rockExp);
            alpCol = mix(alpCol, vec3(0.42, 0.45, 0.44) * detailVar, stoneHint * 0.24);

            // Subtle ridge highlight & gully shadow so mountain silhouette reads crisply at distance
            float reliefShade = clamp(1.0 + ridgeCurv * 0.14, 0.82, 1.16);
            alpCol *= reliefShade;

            // Keep steep cliff texture dominant where sheer cliff already took over
            col = mix(col, alpCol, zoneW * (1.0 - cliffMask * 0.78));
          }
        }

        // Unified 3-zone procedural snow (dusting -> light -> deep over ~300 m, matching src/world/snowZones.ts)
        if (uSnowEnabled > 0.5 && bankFactor < 0.85) {
          float sSeed = uSnowSeed * 0.0173;
          vec2 swPos = vBiomeWorldPos.xz;
          float swX = swPos.x + sin(swPos.y * 0.0016 + sSeed) * 130.0;
          float swZ = swPos.y + cos(swPos.x * 0.0016 - sSeed * 0.7) * 130.0;
          float sMacro = sin(swX * 0.0028 + cos(swZ * 0.0025 + sSeed)) * cos(swZ * 0.0030 - sin(swX * 0.0021)) * 0.5 + 0.5;
          float sDetail = sin(swPos.x * 0.011 + cos(swPos.y * 0.009) - sSeed * 1.3) * cos(swPos.y * 0.010 - sin(swPos.x * 0.008) + sSeed * 0.9) * 0.5 + 0.5;
          float snowWave = ((sMacro - 0.5) * 1.7 + (sDetail - 0.5) * 0.7) * 95.0;
          float northFacing = clamp(-hfNorm.z, -1.0, 1.0);
          float localSnowLine = uSnowLineM + snowWave - northFacing * 78.0 + ridgeCurvShared * 68.0;
          float heightAbove = elevM - localSnowLine;

          if (heightAbove > -45.0) {
            float rawT = clamp(heightAbove / 300.0, 0.0, 1.35);
            float snowFineFade = 1.0 - smoothstep(140.0, 280.0, camDist);
            float patchN = sin(swPos.x * 0.017 + cos(swPos.y * 0.019 + sSeed)) * cos(swPos.y * 0.016 - sSeed) * 0.5 + 0.5;
            float fineN = sin(swPos.x * 0.052 + swPos.y * 0.047 + sSeed) * cos(swPos.y * 0.055 - swPos.x * 0.043) * 0.5 + 0.5;
            float edgeBreak = (patchN - 0.5) * 0.36 + (fineN - 0.5) * 0.16 * snowFineFade;

            float slopeDeg = degrees(acos(clamp(hfNorm.y, 0.0, 1.0)));
            float flatBonus = smoothstep(26.0, 4.0, slopeDeg) * 0.14;
            float gullyBonus = smoothstep(0.05, 0.72, -ridgeCurvShared) * 0.18;
            float crestShed = smoothstep(0.18, 0.85, ridgeCurvShared) * smoothstep(8.0, 26.0, slopeDeg) * 0.34;
            float cliffShed = smoothstep(29.0, 48.0, slopeDeg);
            float ledgeHold = smoothstep(0.55, 0.88, fineN) * 0.18 * mix(0.4, 1.0, snowFineFade);
            float slopeKeep = clamp(1.0 - cliffShed * (1.0 - ledgeHold), 0.0, 1.0);

            float covRaw = clamp(rawT + edgeBreak + flatBonus + gullyBonus - crestShed, 0.0, 1.0);
            float snowBottomFade = smoothstep(-45.0, -10.0, heightAbove);
            float snowCov = clamp(smoothstep(0.06, 0.94, covRaw) * slopeKeep, 0.0, 1.0) * snowBottomFade * (1.0 - smoothstep(0.42, 0.85, bankFactor));
            if (snowCov > 0.005) {
              snowMask = snowCov;
              snowDeep = smoothstep(0.62, 0.88, snowCov);

              // Sample mipmapped low-res procedural snow tile & smooth micro-contrast at distance
              vec3 snowTexRaw = sampleExtraGround(vec2(0.5, 0.0), tileUv * 0.82);
              float snowSmoothDist = smoothstep(160.0, 420.0, camDist);
              vec3 snowTex = mix(snowTexRaw, vec3(0.58, 0.63, 0.69), snowSmoothDist * 0.62);

              // Subtle wind-ripple faded out past 80..220 m so distant snow slopes never alias
              float rippleFade = 1.0 - smoothstep(80.0, 220.0, camDist);
              float ripple = mix(0.5, sin((swPos.y * 0.19 + swPos.x * 0.05) + sMacro * 3.1) * 0.5 + 0.5, rippleFade);
              float blueShadow = clamp(smoothstep(0.0, 0.75, -ridgeCurvShared) * 0.52 + (1.0 - ripple) * 0.24 * rippleFade, 0.0, 1.0);
              vec3 snowCol = mix(snowTex, snowTex * vec3(0.76, 0.85, 0.98), blueShadow * 0.58);

              // Subtle low-res sparkle glint pixels strictly up close (faded completely by 90 m)
              float glintFade = 1.0 - smoothstep(25.0, 90.0, camDist);
              if (glintFade > 0.01) {
                vec2 gUv = swPos * 1.15;
                vec2 gCell = floor(gUv);
                vec2 gRand = hash22Floor(gCell);
                float gSeed = fract(gRand.x * 23.17 + gRand.y * 53.71);
                if (gSeed > 0.94) {
                  vec2 gd = (gUv - gCell) - (0.20 + gRand * 0.60);
                  float gDot = step(dot(gd, gd), 0.0045);
                  float glint = gDot * snowDeep * smoothstep(0.35, 0.85, ripple) * glintFade;
                  snowCol += vec3(0.055, 0.060, 0.068) * glint;
                }
              }

              // Relief highlight/shadow so snowy ridges and gullies read sharply at distance
              snowCol *= clamp(1.0 + ridgeCurvShared * 0.11, 0.85, 1.09);

              // Hard cap well below pure white (never blows out under any exposure or time of day)
              snowCol = clamp(snowCol, vec3(0.14, 0.18, 0.24), vec3(0.74, 0.77, 0.81));

              // Ragged dusting lets grass tips & rocky patches poke through naturally
              float dustBreak = mix(smoothstep(0.24, 0.74, patchN * 0.65 + fineN * 0.35 * snowFineFade + 0.175 * (1.0 - snowFineFade)), 1.0, smoothstep(0.28, 0.68, snowCov));
              float snowBlend = clamp(smoothstep(0.04, 0.90, snowCov) * mix(0.65, 1.0, dustBreak), 0.0, 1.0);
              col = mix(col, snowCol, snowBlend);
            }
          }
        }

        // Moving ground cloud shadow multiply
        if (uCloudShadowsOn > 0.5) {
          vec2 cUv = vBiomeWorldPos.xz * uCloudShadowScale + uCloudShadowOffset;
          float cDen = texture2D(uCloudShadowTex, cUv).r;
          float cThresh = mix(0.76, 0.24, clamp(uCloudCoverage, 0.0, 1.0));
          float cMask = smoothstep(cThresh, cThresh + 0.22, cDen);
          col *= mix(1.0, 0.80, cMask);
        }

        // Underwater-only animated caustics on the bed (zero cost & zero change above water)
        if (uUnderwater > 0.5) {
          float bedDepth = uWaterSurfaceY - vBiomeWorldPos.y;
          if (bedDepth > 0.0) {
            float t = uUnderwaterTime;
            vec2 cp = vBiomeWorldPos.xz * 0.42;
            float c1 = sin(cp.x * 1.9 + sin(cp.y * 1.7 + t * 1.45) + t * 0.9);
            float c2 = sin(cp.y * 2.1 + cos(cp.x * 1.6 - t * 1.25) - t * 0.8);
            float c3 = sin((cp.x + cp.y) * 1.4 + t * 1.15);
            float caustic = pow(clamp((c1 * c2 + c3 * 0.35 + 0.55) * 0.65, 0.0, 1.0), 3.0);
            float depthFade = exp(-bedDepth * 0.22);
            float slopeFade = smoothstep(0.15, 0.72, max(0.0, hfNorm.y));
            float dayMult = mix(1.0, 0.18, clamp(uUnderwaterNight, 0.0, 1.0));
            col += vec3(0.24, 0.52, 0.50) * caustic * depthFade * slopeFade * dayMult * 0.95;
          }
        }

        // Sunny Glade Golden Hour transformation (strictly dormant outside Golden Hour)
        if (uGladeGolden > 0.005 && uGladeCount > 0.5 && bW < 0.35 && cliffMask < 0.35) {
          float gClear = 0.0;
          float gRim = 0.0;
          for (int gi = 0; gi < 4; gi++) {
            vec4 g = uGladeCenters[gi];
            if (g.w < 0.5) continue;
            vec2 gd = vBiomeWorldPos.xz - g.xy;
            float ga = atan(gd.y, gd.x);
            float gwob = clamp(1.0 + 0.12 * sin(ga * 3.0 + float(gi + 1) * 1.7) + 0.08 * cos(ga * 5.0 - float(gi + 1) * 2.9), 0.74, 1.30);
            float nd = length(gd) / max(12.0, g.z * gwob);
            gClear = max(gClear, 1.0 - smoothstep(0.60, 1.08, nd));
            float rimA = smoothstep(0.62, 0.94, nd);
            float rimB = 1.0 - smoothstep(1.06, 1.46, nd);
            gRim = max(gRim, rimA * rimB);
          }
          if (gClear > 0.01 || gRim > 0.01) {
            float mPatch = sin(vBiomeWorldPos.x * 0.075 + cos(vBiomeWorldPos.z * 0.068)) * cos(vBiomeWorldPos.z * 0.071) * 0.5 + 0.5;
            vec3 brightEmerald = vec3(0.24, 0.31, 0.14);
            vec3 sunlitChartreuse = vec3(0.32, 0.36, 0.17);
            vec3 gladeGrass = mix(brightEmerald, sunlitChartreuse, mPatch) * (0.86 + grimeFine.g * 0.28);
            vec3 mossyRim = mix(vec3(0.20, 0.27, 0.14), vec3(0.27, 0.33, 0.17), mPatch) * (0.88 + grime.g * 0.24);
            float maskClear = gClear * uGladeGolden * (1.0 - bW) * (1.0 - cliffMask);
            float maskRim = gRim * uGladeGolden * (1.0 - bW) * (1.0 - cliffMask);
            col = mix(col, gladeGrass, maskClear * 0.68);
            col = mix(col, mossyRim, maskRim * 0.16);
          }
        }

        // Baked-tree leaf litter, needle litter, and damp moss: TEXTURED blend (never overwrites floor with flat RGB!)
        float litterStrength = 0.0;
        if (uHasLitterMap > 0.5 && cliffMask < 0.99 && bankFactor < 0.99 && snowMask < 0.99) {
          vec4 lit = texture2D(uLitterMap, worldUv);
          float envKeep = (1.0 - cliffMask) * (1.0 - bankFactor) * (1.0 - snowMask);
          float litA = lit.a * envKeep;
          if (litA > 0.01) {
            float nearFloorFade = 1.0 - smoothstep(280.0, 700.0, camDist) * 0.55;
            float dithLit = (bayer4Floor(gl_FragCoord.xy) - 0.5) * 0.20 * (1.0 - smoothstep(60.0, 130.0, camDist));
            vec2 litRot = vec2(vBiomeWorldPos.x * 0.80 - vBiomeWorldPos.z * 0.60, vBiomeWorldPos.x * 0.60 + vBiomeWorldPos.z * 0.80);
            vec3 baseFloor = sampleMainGround(vec2(0.0, 0.5), litRot * 0.145) * 1.15;
            vec3 humusSoil = sampleMainGround(vec2(0.5, 0.0), vBiomeWorldPos.xz * 0.125) * 1.05;
            vec3 mossCarpet = sampleMainGround(vec2(0.5, 0.5), vBiomeWorldPos.xz * 0.13) * vec3(0.72, 0.78, 0.62);

            float mossNoise = texture2D(uGrimeTex, litRot * 0.042 + vec2(0.19, 0.61)).r;
            float wLeaf = max(0.0, lit.r);
            float wNeedle = max(0.0, lit.g);
            float wMoss = max(0.0, lit.b) * smoothstep(0.24, 0.78, mossNoise + dithLit);
            float wSum = wLeaf + wNeedle + wMoss;

            if (wSum > 0.01) {
              vec3 leafTex = mix(baseFloor, humusSoil, 0.34) * vec3(1.18, 0.90, 0.62);
              vec3 needleTex = mix(baseFloor, humusSoil, 0.42) * vec3(0.96, 0.78, 0.54);
              vec3 mossTex = mossCarpet * vec3(0.70, 0.90, 0.54) * (0.90 + grimeFine.g * 0.30);
              vec3 litCombined = (leafTex * wLeaf + needleTex * wNeedle + mossTex * wMoss) / wSum;
              // Visible irregular leaf-litter / needle-bed / moss ring around real tree trunks
              float litBlend = clamp((smoothstep(0.20, 0.80, litA + dithLit)) * 0.68, 0.0, 0.68) * envKeep * nearFloorFade;
              col = mix(col, litCombined, litBlend);
            }
            litterStrength = litA;
          }
        }

        // Far-distance meadow grass colour hints beyond the ~60-80 m instanced ring
        // (layered emerald valleys -> sage midground -> bright sunlit yellow-green rolling crests)
        // Suppressed in hot desert & dry savanna so distant dunes stay warm gold/terracotta!
        float farHint = smoothstep(28.0, 92.0, camDist) * (1.0 - smoothstep(640.0, 1450.0, camDist));
        float savDrySuppress = mix(0.95, 0.70, clamp(uSavannaWetness, 0.0, 1.0));
        float greenFarKeep = 1.0 - clamp(warmDesert * 1.0 + warmSavanna * savDrySuppress + warmPalm * 0.75 + tpMask * 0.92, 0.0, 1.0);
        if (farHint > 0.01 && greenFarKeep > 0.02 && litterStrength < 0.68 && cliffMask < 0.99 && bankFactor < 0.99 && snowMask < 0.20) {
          float patchMask = 1.0 - smoothstep(0.28, 0.68, litterStrength);
          float altMeadow = 1.0 - smoothstep(uTreeLineM * 0.78, uTreeLineM * 1.06, elevM);
          float snowFade = 1.0 - smoothstep(0.05, 0.20, snowMask);
          float nMacro = texture2D(uGrimeTex, dwA * 0.0058 + vec2(0.37, 0.13)).r;
          float nSub = texture2D(uGrimeTex, rotSurf * 0.019 + vec2(0.71, 0.29)).r;
          float ygPatch = smoothstep(0.56, 0.88, nMacro * 0.68 + nSub * 0.32);
          float lushPatch = smoothstep(0.32, 0.74, (1.0 - nMacro) * 0.65 + nSub * 0.35);
          float ridgeBright = smoothstep(0.18, 0.72, clamp((elevM - uMinElev) / max(32.0, uMaxElev - uMinElev), 0.0, 1.0));
          float mGain = farHint * greenFarKeep * patchMask * altMeadow * snowFade * (1.0 - cliffMask) * (1.0 - bankFactor);
          col = mix(col, col * vec3(0.96, 1.00, 0.72), ygPatch * mGain * 0.28);
          col = mix(col, col * vec3(0.72, 0.92, 0.68), lushPatch * mGain * 0.28);
          col = mix(col, mix(col, vec3(0.34, 0.46, 0.22), 0.34), ridgeBright * mGain * smoothstep(140.0, 620.0, camDist) * 0.28);
        }

        // Blend distant ecology forest zones into rich canopy tone matching far clump impostors
        if (uHasEcoMap > 0.5) {
          float ecoFarCanopy = smoothstep(520.0, 1400.0, camDist);
          float desertFarSuppress = 1.0 - smoothstep(0.15, 0.68, warmDesert);
          if (ecoFarCanopy > 0.01 && desertFarSuppress > 0.02 && cliffMask < 0.95 && bankFactor < 0.85) {
            float ecoWFar = texture2D(uEcoMap, worldUv).a;
            vec3 savCanopyFar = mix(vec3(0.34, 0.24, 0.10), vec3(0.24, 0.20, 0.08), clamp(uSavannaWetness, 0.0, 1.0));
            vec3 baseCanopyTone = mix(vec3(0.032, 0.062, 0.028), savCanopyFar, warmSavanna * 0.88);
            baseCanopyTone = mix(baseCanopyTone, vec3(0.24, 0.30, 0.14), warmPalm * 0.85);
            vec3 forestFarTone = mix(baseCanopyTone, vec3(0.095, 0.125, 0.145), clamp(uSnowEnabled * snowMask * 0.55, 0.0, 1.0));
            float maskFar = ecoWFar * ecoFarCanopy * desertFarSuppress * (1.0 - cliffMask) * (1.0 - bankFactor) * (1.0 - snowDeep * 0.65);
            col = mix(col, forestFarTone, maskFar * 0.38);
          }
        }

        // Rain wetness: dampens and deepens rock, soil, bark litter & grass; snow stays softly crisp
        if (uWetness > 0.01) {
          float nonSnow = 1.0 - smoothstep(0.20, 0.78, snowMask);
          float wAmt = clamp(uWetness, 0.0, 1.0) * nonSnow;
          float dampDark = mix(0.76, 0.64, clamp(cliffMask + bankFactor * 0.6, 0.0, 1.0));
          col *= mix(1.0, dampDark, wAmt * 0.78);
          float wetUp = smoothstep(0.55, 0.96, max(0.0, hfNorm.y));
          float dampSheen = pow(max(0.0, dot(normalize(cameraPosition - vBiomeWorldPos), vec3(0.0, 1.0, 0.0))), 2.4);
          col += vec3(0.032, 0.042, 0.052) * wetUp * dampSheen * wAmt * (1.0 - smoothstep(40.0, 180.0, camDist));
        }

        diffuseColor.rgb *= max(col, vec3(0.03));`,
      );
  };

  return mat;
}
