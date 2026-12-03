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

import {pchipInterpolationSlopes} from './color_helpers/pchip';
import {PiecewiseCubic} from './color_helpers/piecewise_cubic';

describe('pchipInterpolationSlopes', () => {
  it('handles small point counts', () => {
    expect(pchipInterpolationSlopes([], [])).toEqual([]);
    expect(pchipInterpolationSlopes([1.0], [5.0])).toEqual([0.0]);
    expect(pchipInterpolationSlopes([0.0, 2.0], [0.0, 4.0])).toEqual([
      2.0, 2.0,
    ]);
  });

  it('clamps endpoint slope to zero when three-point formula flips sign', () => {
    const x = [0.05, 0.5, 1.0, 4.0, 16.0];
    const y = [0.0, -0.2, -0.8, -2.4, -4.0];
    const slopes = pchipInterpolationSlopes(x, y);

    expect(slopes.length).toBe(5);
    expect(slopes[0]).toBeCloseTo(-0.0865497, 5);
    expect(slopes[1]).toBeCloseTo(-0.6434619, 5);
    expect(slopes[2]).toBeCloseTo(-0.8129032, 5);
    expect(slopes[3]).toBeCloseTo(-0.2424242, 5);
    // Unclamped three-point finite difference yields +0.1867; Formula (C.10)
    // clamps it to 0 because its sign opposes the last segment slope (-0.1333).
    expect(slopes[4]).toBe(0);

    // Verify the resulting tone-mapping curve stays monotonic across [4, 16].
    const curve = new PiecewiseCubic(
      x.map((xi, i) => ({x: xi, y: y[i], m: slopes[i]})),
    );
    let prevOut = 0;
    for (let xi = 4.0; xi <= 16.0; xi += 0.25) {
      const out = xi * Math.pow(2, curve.evaluate(xi).y);
      expect(out).toBeGreaterThanOrEqual(prevOut - 1e-6);
      prevOut = out;
    }
  });

  it('caps endpoint slope at 3 * s0 when adjacent segment slopes oppose', () => {
    const x = [0.0, 1.0, 2.0];
    const y = [0.0, 1.0, -10.0];
    const slopes = pchipInterpolationSlopes(x, y);

    // Unclamped left slope is (3 * 1 - 1 * (-11)) / 2 = 7, capped to 3 * 1.
    expect(slopes[0]).toBeCloseTo(3.0, 5);
    expect(slopes[1]).toBe(0.0);
    expect(slopes[2]).toBeCloseTo(-17.0, 5);
  });

  it('computes three-point boundary slopes matching SMPTE ST 2094-50', () => {
    const slopes = pchipInterpolationSlopes([0.0, 1.0, 2.0], [0.0, 1.0, 4.0]);
    expect(slopes[0]).toBeCloseTo(0.0, 5);
    expect(slopes[1]).toBeCloseTo(1.5, 5);
    expect(slopes[2]).toBeCloseTo(4.0, 5);
  });

  it('handles plateaus and interior zero slopes', () => {
    const slopes = pchipInterpolationSlopes(
      [0.0, 1.0, 2.0, 3.0, 4.0],
      [0.0, 1.0, 1.0, 1.0, 2.0],
    );
    expect(slopes[0]).toBeCloseTo(1.5, 5);
    expect(slopes[1]).toBe(0.0);
    expect(slopes[2]).toBe(0.0);
    expect(slopes[3]).toBe(0.0);
    expect(slopes[4]).toBeCloseTo(1.5, 5);
  });

  it('handles duplicate consecutive control points without corrupting slopes', () => {
    const slopes = pchipInterpolationSlopes(
      [0.0, 1.0, 1.0, 2.0],
      [0.0, 1.0, 1.0, 2.0],
    );
    expect(slopes[0]).toBeCloseTo(1.0, 5);
    expect(slopes[1]).toBeCloseTo(1.0, 5);
    expect(slopes[2]).toBeCloseTo(1.0, 5);
    expect(slopes[3]).toBeCloseTo(1.0, 5);
  });

  it('sets slope to zero for a middle point surrounded by zero-width intervals', () => {
    const slopes = pchipInterpolationSlopes(
      [0.0, 1.0, 1.0, 1.0, 2.0],
      [0.0, 1.0, 1.0, 1.0, 2.0],
    );
    expect(slopes[0]).toBeCloseTo(1.0, 5);
    expect(slopes[1]).toBeCloseTo(1.0, 5);
    expect(slopes[2]).toBe(0.0);
    expect(slopes[3]).toBeCloseTo(1.0, 5);
    expect(slopes[4]).toBeCloseTo(1.0, 5);
  });

  it('applies three-point endpoint formulas independently across a duplicate gap', () => {
    // Left sub-curve [0, 1, 2] -> [0, 1, 4] has slopes s = [1, 3];
    // right sub-curve [2, 3, 4] -> [4, 6, 7] has slopes s = [2, 1].
    const slopes = pchipInterpolationSlopes(
      [0.0, 1.0, 2.0, 2.0, 3.0, 4.0],
      [0.0, 1.0, 4.0, 4.0, 6.0, 7.0],
    );
    expect(slopes[0]).toBeCloseTo(0.0, 5);
    expect(slopes[1]).toBeCloseTo(1.5, 5);
    // Formula (C.10) with (h[1], h[0]) and (s[1], s[0]): (3 * 3 - 1) / 2 = 4.
    expect(slopes[2]).toBeCloseTo(4.0, 5);
    // Formula (C.9) with (h[3], h[4]) and (s[3], s[4]): (3 * 2 - 1) / 2 = 2.5.
    expect(slopes[3]).toBeCloseTo(2.5, 5);
    expect(slopes[4]).toBeCloseTo(4.0 / 3.0, 5);
    expect(slopes[5]).toBeCloseTo(0.5, 5);
  });
});
