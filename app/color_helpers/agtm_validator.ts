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

// Validates AGTM metadata against the normative parameter constraints in
// SMPTE ST 2094-50:2026-08.

import {AgtmMetadata} from './agtm';
import {getChromaticities, isValidPrimariesEnum} from './color_functions';

/** Result of validating SMPTE ST 2094-50 metadata. */
export interface AgtmValidationResult {
  valid: boolean;
  errors: string[];
}

const GEOMETRY_EPSILON = 1e-12;

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function formatValue(v: unknown): string {
  if (typeof v === 'number') {
    return Number.isFinite(v) ? String(v) : String(v);
  }
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/**
 * Validates AGTM metadata against the normative ("shall") parameter constraints
 * defined in SMPTE ST 2094-50 (Clauses 6.1.2, 6.2.2, 6.4.2, 6.5.2, and Annex C).
 */
export function validateAgtmMetadata(
  metadata: AgtmMetadata | null | undefined,
): AgtmValidationResult {
  if (!metadata) {
    return {valid: false, errors: ['Metadata is missing.']};
  }

  // If binary or JSON decoding recorded structural/version errors, report them
  // directly rather than emitting secondary errors on partially decoded fields.
  if (metadata.parse_errors && metadata.parse_errors.length > 0) {
    return {valid: false, errors: [...metadata.parse_errors]};
  }

  const errors: string[] = [];

  // Clause 6.1.2: Color volume transform parameter constraints.
  // L_white shall be in (0, 10000].
  if (
    !isFiniteNumber(metadata.hdr_reference_white) ||
    metadata.hdr_reference_white <= 0 ||
    metadata.hdr_reference_white > 10000
  ) {
    errors.push(
      `hdrReferenceWhite must be in (0, 10000] (got ${formatValue(metadata.hdr_reference_white)}).`,
    );
  }

  // Clause 6.1.1 / 7.1 / C.3.3: HeadroomAdaptiveToneMap is optional.
  if (
    metadata.has_adaptive_tone_map_flag !== undefined &&
    typeof metadata.has_adaptive_tone_map_flag !== 'boolean'
  ) {
    errors.push(
      `has_adaptive_tone_map_flag must be a boolean (got ${formatValue(metadata.has_adaptive_tone_map_flag)}).`,
    );
  }
  if (metadata.has_adaptive_tone_map_flag === false) {
    return {valid: errors.length === 0, errors};
  }

  // Clause 6.2.2: Headroom-adaptive tone mapping parameter constraints.
  // H_baseline shall be in [0, 6].
  const baselineValid =
    isFiniteNumber(metadata.baseline_hdr_headroom) &&
    metadata.baseline_hdr_headroom >= 0 &&
    metadata.baseline_hdr_headroom <= 6;
  if (!baselineValid) {
    errors.push(
      `baselineHdrHeadroom must be in [0, 6] (got ${formatValue(metadata.baseline_hdr_headroom)}).`,
    );
  }

  // Gain application color space chromaticities:
  // 4 vectors of 2 components each (8 numbers total), each in [0, 1],
  // RGB primaries triangle has non-zero area, white point strictly inside.
  let chromaticities: unknown[] | null = null;
  const hasChromaticities =
    metadata.gain_application_space_chromaticities !== undefined;
  const hasPrimaries = metadata.gain_application_space_primaries !== undefined;
  if (!hasChromaticities && !hasPrimaries) {
    errors.push('gainApplicationChromaticities must be specified.');
  }
  if (hasPrimaries) {
    if (
      !isFiniteNumber(metadata.gain_application_space_primaries) ||
      !isValidPrimariesEnum(metadata.gain_application_space_primaries)
    ) {
      errors.push(
        `gain_application_space_primaries is not a valid CICP primaries enum (got ${formatValue(metadata.gain_application_space_primaries)}).`,
      );
    } else if (!hasChromaticities) {
      chromaticities = getChromaticities(
        metadata.gain_application_space_primaries,
      );
    }
  }
  if (hasChromaticities) {
    if (!Array.isArray(metadata.gain_application_space_chromaticities)) {
      errors.push(
        'gainApplicationChromaticities must be an array of 8 numbers.',
      );
    } else {
      chromaticities = metadata.gain_application_space_chromaticities;
    }
  }

  if (chromaticities !== null) {
    if (chromaticities.length !== 8) {
      errors.push(
        `gainApplicationChromaticities must have 8 components (got ${chromaticities.length}).`,
      );
    } else {
      let allComponentsValid = true;
      for (let i = 0; i < 8; ++i) {
        const c = chromaticities[i];
        if (!isFiniteNumber(c) || c < 0 || c > 1) {
          errors.push(
            `gainApplicationChromaticities[${i}] must be in [0, 1] (got ${formatValue(c)}).`,
          );
          allComponentsValid = false;
        }
      }
      if (allComponentsValid) {
        const [xr, yr, xg, yg, xb, yb, xw, yw] = chromaticities as number[];
        const det = (yg - yb) * (xr - xb) + (xb - xg) * (yr - yb);
        if (Math.abs(det) <= GEOMETRY_EPSILON) {
          errors.push(
            'gainApplicationChromaticities RGB primaries must form a triangle with non-zero area.',
          );
        } else {
          const l1 = ((yg - yb) * (xw - xb) + (xb - xg) * (yw - yb)) / det;
          const l2 = ((yb - yr) * (xw - xb) + (xr - xb) * (yw - yb)) / det;
          const l3 = 1 - l1 - l2;
          if (
            l1 <= GEOMETRY_EPSILON ||
            l2 <= GEOMETRY_EPSILON ||
            l3 <= GEOMETRY_EPSILON
          ) {
            errors.push(
              'gainApplicationChromaticities white point must be strictly inside the RGB primaries triangle.',
            );
          }
        }
      }
    }
  }

  // Alternate images: N_alt in [0, 4].
  if (!Array.isArray(metadata.altr)) {
    errors.push('alternateImages must be an array.');
    return {valid: false, errors};
  }

  if (metadata.altr.length > 4) {
    errors.push(
      `alternateImages count must be in [0, 4] (got ${metadata.altr.length}).`,
    );
  }

  for (let i = 0; i < metadata.altr.length; ++i) {
    const altr = metadata.altr[i];
    const prefix = `alternateImages[${i}]`;
    if (!altr || typeof altr !== 'object') {
      errors.push(`${prefix} must be an object.`);
      continue;
    }

    // Clause 6.2.2: H_alt,i in [0, 6], H_alt,i != H_baseline, strictly increasing.
    const h = altr.headroom;
    const hValid = isFiniteNumber(h) && h >= 0 && h <= 6;
    if (!hValid) {
      errors.push(
        `${prefix}.hdrHeadroom must be in [0, 6] (got ${formatValue(h)}).`,
      );
    } else {
      if (baselineValid && h === metadata.baseline_hdr_headroom) {
        errors.push(
          `${prefix}.hdrHeadroom (${h}) must not equal baselineHdrHeadroom (${metadata.baseline_hdr_headroom}).`,
        );
      }
      if (i > 0) {
        const prevAltr = metadata.altr[i - 1];
        if (
          prevAltr &&
          isFiniteNumber(prevAltr.headroom) &&
          h <= prevAltr.headroom
        ) {
          errors.push(
            `${prefix}.hdrHeadroom (${h}) must be strictly greater than alternateImages[${i - 1}].hdrHeadroom (${prevAltr.headroom}).`,
          );
        }
      }
    }

    // Clause 6.4.2: Component mixing function parameter constraints.
    const mix = altr.mix;
    if (!mix || typeof mix !== 'object') {
      errors.push(`${prefix}.colorGainFunction.componentMix is missing.`);
    } else {
      const mixPrefix = `${prefix}.colorGainFunction.componentMix`;
      const rgbValid = Array.isArray(mix.rgb) && mix.rgb.length === 3;
      if (!rgbValid) {
        errors.push(`${mixPrefix} RGB weights must have 3 components.`);
      } else {
        const weights: Array<[string, unknown]> = [
          ['red', mix.rgb[0]],
          ['green', mix.rgb[1]],
          ['blue', mix.rgb[2]],
          ['max', mix.max],
          ['min', mix.min],
          ['component', mix.channel],
        ];
        let allWeightsValid = true;
        let sum = 0;
        for (const [name, weight] of weights) {
          if (!isFiniteNumber(weight) || weight < 0 || weight > 1) {
            errors.push(
              `${mixPrefix}.${name} must be in [0, 1] (got ${formatValue(weight)}).`,
            );
            allWeightsValid = false;
          } else {
            sum += weight;
          }
        }
        if (allWeightsValid && sum <= 0) {
          errors.push(`${mixPrefix} weights must sum to > 0 (got ${sum}).`);
        }
      }
    }

    // Clause 6.5.2: Gain curve parameter constraints.
    const curve = altr.curve;
    const curvePrefix = `${prefix}.colorGainFunction.gainCurve.controlPoints`;
    if (!Array.isArray(curve)) {
      errors.push(`${curvePrefix} must be an array.`);
    } else if (curve.length < 1 || curve.length > 32) {
      errors.push(
        `${curvePrefix} count must be in [1, 32] (got ${curve.length}).`,
      );
    } else {
      for (let c = 0; c < curve.length; ++c) {
        const cp = curve[c];
        const cpPrefix = `${curvePrefix}[${c}]`;
        if (!cp || typeof cp !== 'object') {
          errors.push(`${cpPrefix} must be an object.`);
          continue;
        }
        const xValid = isFiniteNumber(cp.x) && cp.x >= 0 && cp.x <= 64;
        if (!xValid) {
          errors.push(
            `${cpPrefix}.x must be in [0, 64] (got ${formatValue(cp.x)}).`,
          );
        }
        const yValid = isFiniteNumber(cp.y) && cp.y >= -6 && cp.y <= 6;
        if (!yValid) {
          errors.push(
            `${cpPrefix}.y must be in [-6, 6] (got ${formatValue(cp.y)}).`,
          );
        }
        if (cp.m !== undefined && !isFiniteNumber(cp.m)) {
          errors.push(
            `${cpPrefix}.m must be a finite number (got ${formatValue(cp.m)}).`,
          );
        }
        if (c > 0 && xValid) {
          const prev = curve[c - 1];
          if (prev && isFiniteNumber(prev.x)) {
            if (cp.x < prev.x) {
              errors.push(
                `${cpPrefix}.x (${cp.x}) must be >= ${curvePrefix}[${c - 1}].x (${prev.x}).`,
              );
            } else if (
              cp.x === prev.x &&
              yValid &&
              isFiniteNumber(prev.y) &&
              cp.y !== prev.y
            ) {
              errors.push(
                `${cpPrefix}.y (${cp.y}) must equal ${curvePrefix}[${c - 1}].y (${prev.y}) when x values are equal (${cp.x}).`,
              );
            }
          }
        }
      }
    }
  }

  return {valid: errors.length === 0, errors};
}

/** Returns true if `metadata` satisfies all normative SMPTE ST 2094-50 constraints. */
export function isAgtmMetadataValid(
  metadata: AgtmMetadata | null | undefined,
): metadata is AgtmMetadata {
  return validateAgtmMetadata(metadata).valid;
}
