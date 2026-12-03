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
 * Computes the clamped three-point finite difference endpoint slope per SMPTE
 * ST 2094-50 Annex C Formulas (C.9) and (C.10).
 */
function threePointFiniteDifference(
  h0: number,
  h1: number,
  s0: number,
  s1: number,
): number {
  const den = h0 + h1;
  if (den === 0) {
    return 0;
  }
  let m = ((2 * h0 + h1) * s0 - h0 * s1) / den;
  if (Math.sign(m) !== Math.sign(s0)) {
    m = 0;
  } else if (
    Math.sign(s0) !== Math.sign(s1) &&
    Math.abs(m) > 3 * Math.abs(s0)
  ) {
    m = 3 * s0;
  }
  return m;
}

/**
 * Computes PCHIP interpolation slopes for a given set of points per SMPTE ST
 * 2094-50 Annex C.
 * @param x The x-coordinates of the points (monotonically non-decreasing).
 * @param y The y-coordinates of the points.
 * @return The slopes at each point.
 */
export function pchipInterpolationSlopes(x: number[], y: number[]): number[] {
  if (x.length !== y.length) {
    throw new Error('x and y must have the same length.');
  }

  const sampleCount = x.length;
  if (sampleCount < 2) {
    // PCHIP interpolation requires at least two points.
    return new Array<number>(sampleCount).fill(0);
  }

  const h: number[] = [];
  const s: number[] = [];
  for (let i = 0; i < sampleCount - 1; ++i) {
    const dx = x[i + 1] - x[i];
    h.push(dx);
    s.push(dx === 0 ? 0 : (y[i + 1] - y[i]) / dx);
  }

  const slopes = new Array<number>(sampleCount).fill(0);
  if (sampleCount === 2) {
    slopes[0] = s[0];
    slopes[1] = s[0];
    return slopes;
  }

  for (let i = 0; i < sampleCount; ++i) {
    if (i > 0 && i < sampleCount - 1 && h[i - 1] > 0 && h[i] > 0) {
      // Interior point (Formula C.8).
      if (
        s[i - 1] === 0 ||
        s[i] === 0 ||
        Math.sign(s[i - 1]) !== Math.sign(s[i])
      ) {
        slopes[i] = 0;
      } else {
        const num = 3 * (h[i - 1] + h[i]) * s[i - 1] * s[i];
        const den =
          (2 * h[i - 1] + h[i]) * s[i - 1] + (h[i - 1] + 2 * h[i]) * s[i];
        slopes[i] = den === 0 ? 0 : num / den;
      }
    } else if (i < sampleCount - 1 && h[i] > 0) {
      // Left endpoint of a non-zero interval (Formula C.9).
      if (i + 1 < sampleCount - 1 && h[i + 1] > 0) {
        slopes[i] = threePointFiniteDifference(h[i], h[i + 1], s[i], s[i + 1]);
      } else {
        slopes[i] = s[i];
      }
    } else if (i > 0 && h[i - 1] > 0) {
      // Right endpoint of a non-zero interval (Formula C.10).
      if (i > 1 && h[i - 2] > 0) {
        slopes[i] = threePointFiniteDifference(
          h[i - 1],
          h[i - 2],
          s[i - 1],
          s[i - 2],
        );
      } else {
        slopes[i] = s[i - 1];
      }
    } else {
      slopes[i] = 0;
    }
  }
  return slopes;
}
