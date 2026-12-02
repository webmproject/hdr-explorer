/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @fileoverview Utility for parsing AGTM metadata.
 */

import {AgtmMetadata, Altr, ComponentMix, Point2} from './color_helpers/agtm';
import {
  PRIMARIES_P3,
  PRIMARIES_REC2020,
  PRIMARIES_SRGB,
} from './color_helpers/color_functions';
import {clamp} from './color_helpers/math_helpers';
import {pchipInterpolationSlopes} from './color_helpers/pchip';

import {Bitstream} from './bitstream';

/** Reads a scaled U16 from the bitstream. */
export function readScaledU16(
  stream: Bitstream,
  scale = 1,
  shift = 0,
  min = 0,
  max = 65535,
) {
  const value = stream.readBits(16);
  if (value === -1) return 0;
  return (clamp(value, min, max) - shift) / scale;
}

/** Parses AGTM metadata from a bitstream. */
export function parseAgtm(stream: Bitstream): AgtmMetadata | null {
  let truncated = false;
  const readBits = (n: number): number => {
    if (truncated) return 0;
    const val = stream.readBits(n);
    if (val === -1) {
      truncated = true;
      return 0;
    }
    return val;
  };
  const readU16 = (scale = 1, shift = 0, min = 0, max = 65535): number => {
    const value = readBits(16);
    if (truncated) return 0;
    return (clamp(value, min, max) - shift) / scale;
  };

  const kApplicationVersion = 0;
  readBits(3); // application_version
  const minimumApplicationVersion = readBits(3);
  if (truncated) {
    return {
      altr: [],
      hdr_reference_white: 203,
      baseline_hdr_headroom: 0,
      parse_errors: [
        'Unexpected end of SMPTE ST 2094-50 bitstream while reading header.',
      ],
    };
  }
  if (minimumApplicationVersion > kApplicationVersion) {
    const message =
      `Unsupported SMPTE ST 2094-50 minimum_application_version: ` +
      `${minimumApplicationVersion} (this parser only supports up to version ${kApplicationVersion}).`;
    return {
      altr: [],
      hdr_reference_white: 203,
      baseline_hdr_headroom: 0,
      parse_errors: [message],
    };
  }
  readBits(2); // reserved

  const hasCustomHdrReferenceWhiteFlag = readBits(1) === 1;
  const hasAdaptiveToneMapFlag = readBits(1) === 1;
  readBits(6); // reserved bits
  let hdrReferenceWhite = 203;
  if (hasCustomHdrReferenceWhiteFlag) {
    hdrReferenceWhite = readU16(5, 0, 1, 50000);
  }

  if (!hasAdaptiveToneMapFlag) {
    const result: AgtmMetadata = {
      altr: [],
      has_adaptive_tone_map_flag: false,
      hdr_reference_white: hdrReferenceWhite,
      baseline_hdr_headroom: 0,
    };
    if (truncated) {
      result.parse_errors = ['Unexpected end of SMPTE ST 2094-50 bitstream.'];
    }
    return result;
  }

  const baselineHdrHeadroom = readU16(10000, 0, 0, 60000);

  const useReferenceWhiteToneMapping = readBits(1) === 1;
  // SMPTE ST 2094-50 Annex C.3.8.
  if (useReferenceWhiteToneMapping) {
    readBits(7); // reserved
    const mix: ComponentMix = {rgb: [0, 0, 0], max: 1, min: 0, channel: 0};
    const altrList: Altr[] = [];
    if (!truncated && baselineHdrHeadroom > 0) {
      for (let i = 0; i < 2; ++i) {
        const headroom =
          i === 0
            ? 0
            : Math.log2(8 / 3) *
              Math.min(baselineHdrHeadroom / Math.log2(1000 / 203), 1);
        const yWhite =
          i === 0
            ? 1 - 0.5 * Math.min(baselineHdrHeadroom / Math.log2(1000 / 203), 1)
            : 1;

        const kappa = 0.65;
        const xKnee = 1.0;
        const yKnee = yWhite;
        const xMax = Math.pow(2, baselineHdrHeadroom);
        const yMax = Math.pow(2, headroom);
        const xMid = (1 - kappa) * xKnee + (kappa * xKnee * yMax) / yKnee;
        const yMid = (1 - kappa) * yKnee + kappa * yMax;

        const xA = xKnee - 2 * xMid + xMax;
        const yA = yKnee - 2 * yMid + yMax;
        const xB = 2 * xMid - 2 * xKnee;
        const yB = 2 * yMid - 2 * yKnee;
        const xC = xKnee;
        const yC = yKnee;

        const curve: Point2[] = [];
        const numControlPoints = 8;
        for (let c = 0; c < numControlPoints; ++c) {
          const t = c / (numControlPoints - 1);
          const x = xC + t * (xB + t * xA);
          const y = yC + t * (yB + t * yA);
          const m = (2 * yA * t + yB) / (2 * xA * t + xB);

          curve.push({
            x,
            y: Math.log2(y / x),
            m: (x * m - y) / (Math.LN2 * x * y),
          });
        }
        altrList.push({
          headroom,
          curve,
          mix: {
            rgb: [...mix.rgb],
            max: mix.max,
            min: mix.min,
            channel: mix.channel,
          },
        });
      }
    }
    const result: AgtmMetadata = {
      altr: altrList,
      has_adaptive_tone_map_flag: true,
      gain_application_space_primaries: PRIMARIES_REC2020,
      hdr_reference_white: hdrReferenceWhite,
      baseline_hdr_headroom: baselineHdrHeadroom,
    };
    if (truncated) {
      result.parse_errors = ['Unexpected end of SMPTE ST 2094-50 bitstream.'];
    }
    return result;
  }

  // SMPTE ST 2094-50 Table C.3 / Clause C.3.4: NumAlternateImages = min(num_alternate_images, 4).
  const numAltr = Math.min(readBits(3), 4);
  const gainApplicationChromaticitiesMode = readBits(2);
  const hasCommonMixParamsFlag = readBits(1) === 1;
  const hasCommonCurveParamsFlag = readBits(1) === 1;

  let primaries: number | undefined;
  let chromaticities: number[] | undefined;
  if (gainApplicationChromaticitiesMode === 0) {
    primaries = PRIMARIES_SRGB;
  } else if (gainApplicationChromaticitiesMode === 1) {
    primaries = PRIMARIES_P3;
  } else if (gainApplicationChromaticitiesMode === 2) {
    primaries = PRIMARIES_REC2020;
  } else {
    chromaticities = [];
    for (let i = 0; i < 8; ++i) {
      chromaticities.push(readU16(50000, 0, 0, 50000));
    }
  }

  const altrList: Altr[] = [];
  let commonMix: ComponentMix = {rgb: [0, 0, 0], max: 1, min: 0, channel: 0};
  let commonCurve: Point2[] = [];
  let commonCurveLength = 0;
  let commonUsePchipSlope = false;

  for (let i = 0; i < numAltr && !truncated; ++i) {
    const headroom = readU16(10000, 0, 0, 60000);
    let mix: ComponentMix = {rgb: [0, 0, 0], max: 1, min: 0, channel: 0};
    if (i === 0 || !hasCommonMixParamsFlag) {
      const componentMixingType = readBits(2);
      switch (componentMixingType) {
        case 0:
          mix = {
            rgb: [0, 0, 0],
            max: 1,
            min: 0,
            channel: 0,
          };
          break;
        case 1:
          mix = {
            rgb: [0, 0, 0],
            max: 0,
            min: 0,
            channel: 1,
          };
          break;
        case 2:
          mix = {
            rgb: [1 / 6, 1 / 6, 1 / 6],
            max: 1 / 2,
            min: 0,
            channel: 0,
          };
          break;
        case 3: {
          const coeffs = [0, 0, 0, 0, 0, 0];
          const coeffsPresent: boolean[] = [];
          for (let c = 0; c < 6; ++c) {
            coeffsPresent.push(readBits(1) === 1);
          }
          for (let c = 0; c < 6; ++c) {
            if (coeffsPresent[c]) {
              coeffs[c] = readU16(50000, 0, 0, 50000);
            }
          }
          mix = {
            rgb: [coeffs[0], coeffs[1], coeffs[2]],
            max: coeffs[3],
            min: coeffs[4],
            channel: coeffs[5],
          };
          break;
        }
        default:
          break;
      }
      // Normalize the weights to sum to 1.
      const weightSum =
        mix.rgb[0] + mix.rgb[1] + mix.rgb[2] + mix.max + mix.min + mix.channel;
      if (weightSum > 0) {
        for (let c = 0; c < 3; ++c) {
          mix.rgb[c] /= weightSum;
        }
        mix.max /= weightSum;
        mix.min /= weightSum;
        mix.channel /= weightSum;
      }

      if (componentMixingType !== 3) {
        readBits(6); // reserved
      }
      if (i === 0) {
        commonMix = mix;
      }
    } else {
      mix = {
        rgb: [commonMix.rgb[0], commonMix.rgb[1], commonMix.rgb[2]],
        max: commonMix.max,
        min: commonMix.min,
        channel: commonMix.channel,
      };
    }

    let curveLength = 0;
    let usePchipSlope = false;
    let curve: Point2[] = [];
    if (i === 0 || !hasCommonCurveParamsFlag) {
      curveLength = readBits(5) + 1;
      usePchipSlope = readBits(1) === 1;
      readBits(2); // reserved
      for (let j = 0; j < curveLength; ++j) {
        curve.push({x: readU16(1000, 0, 0, 64000), y: 0});
      }
      if (i === 0) {
        commonCurve = curve;
        commonCurveLength = curveLength;
        commonUsePchipSlope = usePchipSlope;
      }
    } else {
      curve = commonCurve.map((p) => ({x: p.x, y: 0}));
      curveLength = commonCurveLength;
      usePchipSlope = commonUsePchipSlope;
    }

    const sign = baselineHdrHeadroom < headroom ? 1 : -1;
    for (let j = 0; j < curveLength; ++j) {
      curve[j].y = readU16(10000, 0, 0, 60000) * sign;
    }

    if (usePchipSlope) {
      const slopes = pchipInterpolationSlopes(
        curve.map((p) => p.x),
        curve.map((p) => p.y),
      );
      for (let j = 0; j < curveLength; ++j) {
        curve[j].m = slopes[j];
      }
    } else {
      for (let j = 0; j < curveLength; ++j) {
        const theta = readU16(36000 / Math.PI, 18000, 1, 35999);
        curve[j].m = Math.tan(theta);
      }
    }
    const altr: Altr = {
      headroom,
      curve,
      mix,
    };
    altrList.push(altr);
  }

  const result: AgtmMetadata = {
    altr: altrList,
    has_adaptive_tone_map_flag: true,
    gain_application_space_primaries: primaries,
    gain_application_space_chromaticities: chromaticities,
    hdr_reference_white: hdrReferenceWhite,
    baseline_hdr_headroom: baselineHdrHeadroom,
  };
  if (truncated) {
    result.parse_errors = ['Unexpected end of SMPTE ST 2094-50 bitstream.'];
  }
  return result;
}
