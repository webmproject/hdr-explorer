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

import {getAgtm} from './agtm_generator';
import {AgtmMetadataType} from './agtm_metadata_types';
import {makeAgtmPayload} from './agtm_muxer';
import {parseAgtm} from './agtm_parser';
import {Bitstream, ByteWriter} from './bitstream';
import {AgtmMetadata, Point2} from './color_helpers/agtm';
import {
  isAgtmMetadataValid,
  validateAgtmMetadata,
} from './color_helpers/agtm_validator';
import {
  CHROMATICITIES_REC2020,
  PRIMARIES_REC2020,
  PRIMARIES_XYZ,
  TRANSFER_SRGB,
} from './color_helpers/color_functions';
import {PiecewiseCubic} from './color_helpers/piecewise_cubic';
import {ComputedStats} from './image_stats';
import {jsonToMetadata, jsonToMetadataOrList, metadataToJson} from './json';

function makeValidMetadata(): AgtmMetadata {
  return {
    hdr_reference_white: 203,
    baseline_hdr_headroom: 2.0,
    gain_application_space_primaries: PRIMARIES_REC2020,
    altr: [
      {
        headroom: 0.0,
        mix: {rgb: [0, 0, 0], max: 1, min: 0, channel: 0},
        curve: [
          {x: 1.0, y: 0.0, m: 0.0},
          {x: 4.0, y: -2.0, m: -0.5},
        ],
      },
    ],
  };
}

describe('SMPTE ST 2094-50 validation', () => {
  describe('valid metadata', () => {
    it('accepts standard valid metadata', () => {
      const result = validateAgtmMetadata(makeValidMetadata());
      expect(result.valid).toBeTrue();
      expect(result.errors).toEqual([]);
      expect(isAgtmMetadataValid(makeValidMetadata())).toBeTrue();
    });

    it('accepts zero alternate images (Annex B.4)', () => {
      const meta = makeValidMetadata();
      meta.altr = [];
      expect(validateAgtmMetadata(meta).valid).toBeTrue();
    });

    it('accepts reference-white-only metadata (has_adaptive_tone_map_flag = false)', () => {
      const meta: AgtmMetadata = {
        hdr_reference_white: 300,
        has_adaptive_tone_map_flag: false,
        baseline_hdr_headroom: 0,
        altr: [],
      };
      expect(validateAgtmMetadata(meta).valid).toBeTrue();
    });

    it('accepts boundary values and 4 strictly ordered alternates', () => {
      const curve32: Point2[] = Array.from({length: 32}, (_, i) => ({
        x: (i / 31) * 64,
        y: -6 + (i / 31) * 12,
        m: 0,
      }));
      const meta: AgtmMetadata = {
        hdr_reference_white: 10000,
        baseline_hdr_headroom: 3.0,
        gain_application_space_primaries: PRIMARIES_XYZ,
        altr: [0, 1.5, 4.5, 6].map((headroom) => ({
          headroom,
          mix: {rgb: [0, 0, 0], max: 1, min: 0, channel: 0},
          curve: curve32,
        })),
      };
      expect(validateAgtmMetadata(meta).valid).toBeTrue();
    });

    it('accepts duplicate x control points when y values are equal', () => {
      const meta = makeValidMetadata();
      meta.altr[0].curve = [
        {x: 1.0, y: -0.5, m: 0},
        {x: 2.0, y: -1.0, m: -0.2},
        {x: 2.0, y: -1.0, m: -0.4},
        {x: 4.0, y: -2.0, m: -0.5},
      ];
      expect(validateAgtmMetadata(meta).valid).toBeTrue();

      const cubic = new PiecewiseCubic(meta.altr[0].curve);
      const evaluated = cubic.evaluate(2.0);
      expect(Number.isFinite(evaluated.y)).toBeTrue();
      expect(evaluated.y).toBeCloseTo(-1.0, 5);
    });
  });

  describe('Clause 6.1.2 (hdrReferenceWhite)', () => {
    it('rejects hdr_reference_white <= 0, > 10000, or NaN', () => {
      for (const badWhite of [
        0,
        -10,
        10000.1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        const meta = makeValidMetadata();
        meta.hdr_reference_white = badWhite;
        const result = validateAgtmMetadata(meta);
        expect(result.valid).toBeFalse();
        expect(
          result.errors.some((e) => e.includes('hdrReferenceWhite')),
        ).toBeTrue();
      }
    });
  });

  describe('Clause 6.2.2 (headrooms, alternate count, chromaticities)', () => {
    it('rejects baseline_hdr_headroom outside [0, 6]', () => {
      for (const bad of [-0.01, 6.01, Number.NaN]) {
        const meta = makeValidMetadata();
        meta.baseline_hdr_headroom = bad;
        const result = validateAgtmMetadata(meta);
        expect(result.valid).toBeFalse();
        expect(
          result.errors.some((e) => e.includes('baselineHdrHeadroom')),
        ).toBeTrue();
      }
    });

    it('rejects alternate headroom equal to baseline headroom', () => {
      const meta = makeValidMetadata();
      meta.altr[0].headroom = meta.baseline_hdr_headroom;
      const result = validateAgtmMetadata(meta);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) =>
          e.includes('must not equal baselineHdrHeadroom'),
        ),
      ).toBeTrue();
    });

    it('rejects alternate headroom equal to baseline headroom when both are 0', () => {
      const meta = makeValidMetadata();
      meta.baseline_hdr_headroom = 0;
      meta.altr[0].headroom = 0;
      const result = validateAgtmMetadata(meta);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) =>
          e.includes('must not equal baselineHdrHeadroom'),
        ),
      ).toBeTrue();
    });

    it('rejects duplicate or decreasing alternate headrooms', () => {
      const dup = makeValidMetadata();
      dup.altr.push(structuredClone(dup.altr[0]));
      expect(validateAgtmMetadata(dup).valid).toBeFalse();

      const dec = makeValidMetadata();
      dec.altr[0].headroom = 1.5;
      dec.altr.push({...structuredClone(dec.altr[0]), headroom: 0.5});
      const decResult = validateAgtmMetadata(dec);
      expect(decResult.valid).toBeFalse();
      expect(
        decResult.errors.some((e) => e.includes('strictly greater')),
      ).toBeTrue();
    });

    it('rejects more than 4 alternate images', () => {
      const meta = makeValidMetadata();
      meta.baseline_hdr_headroom = 5.5;
      meta.altr = [0, 1, 2, 3, 4].map((headroom) => ({
        headroom,
        mix: {rgb: [0, 0, 0], max: 1, min: 0, channel: 0},
        curve: [{x: 1, y: 0, m: 0}],
      }));
      const result = validateAgtmMetadata(meta);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) => e.includes('alternateImages count')),
      ).toBeTrue();
    });

    it('rejects alternate headroom outside [0, 6]', () => {
      for (const bad of [-0.1, 6.1, Number.NaN]) {
        const meta = makeValidMetadata();
        meta.altr[0].headroom = bad;
        expect(validateAgtmMetadata(meta).valid).toBeFalse();
      }
    });

    it('rejects invalid chromaticities (missing, wrong length, out of range, degenerate triangle, white outside)', () => {
      // Missing both primaries and chromaticities.
      const missing = makeValidMetadata();
      missing.gain_application_space_primaries = undefined;
      missing.gain_application_space_chromaticities = undefined;
      expect(validateAgtmMetadata(missing).valid).toBeFalse();

      // Unknown primaries enum.
      const badPrimaries = makeValidMetadata();
      badPrimaries.gain_application_space_primaries = 99;
      expect(validateAgtmMetadata(badPrimaries).valid).toBeFalse();

      // Unknown primaries enum even when valid chromaticities are also set
      // (consumers give precedence to primaries over chromaticities).
      const badPrimariesWithChroma = makeValidMetadata();
      badPrimariesWithChroma.gain_application_space_primaries = 99;
      badPrimariesWithChroma.gain_application_space_chromaticities = [
        ...CHROMATICITIES_REC2020,
      ];
      const badPrimariesWithChromaResult = validateAgtmMetadata(
        badPrimariesWithChroma,
      );
      expect(badPrimariesWithChromaResult.valid).toBeFalse();
      expect(
        badPrimariesWithChromaResult.errors.some((e) =>
          e.includes('gain_application_space_primaries'),
        ),
      ).toBeTrue();

      // Invalid chromaticities even when valid primaries are also set.
      const badChromaWithPrimaries = makeValidMetadata();
      badChromaWithPrimaries.gain_application_space_primaries =
        PRIMARIES_REC2020;
      badChromaWithPrimaries.gain_application_space_chromaticities = [0.6, 0.3];
      expect(validateAgtmMetadata(badChromaWithPrimaries).valid).toBeFalse();

      // Wrong length.
      const shortChroma = makeValidMetadata();
      shortChroma.gain_application_space_primaries = undefined;
      shortChroma.gain_application_space_chromaticities = [
        0.64, 0.33, 0.3, 0.6,
      ];
      expect(validateAgtmMetadata(shortChroma).valid).toBeFalse();

      // Out of [0, 1].
      const outOfRange = makeValidMetadata();
      outOfRange.gain_application_space_primaries = undefined;
      outOfRange.gain_application_space_chromaticities = [
        ...CHROMATICITIES_REC2020,
      ];
      outOfRange.gain_application_space_chromaticities[0] = 1.2;
      expect(validateAgtmMetadata(outOfRange).valid).toBeFalse();

      // Collinear RGB primaries (zero-area triangle).
      const collinear = makeValidMetadata();
      collinear.gain_application_space_primaries = undefined;
      collinear.gain_application_space_chromaticities = [
        0.1, 0.1, 0.5, 0.5, 0.9, 0.9, 0.3, 0.3,
      ];
      const collinearResult = validateAgtmMetadata(collinear);
      expect(collinearResult.valid).toBeFalse();
      expect(
        collinearResult.errors.some((e) => e.includes('non-zero area')),
      ).toBeTrue();

      // White point outside triangle.
      const whiteOutside = makeValidMetadata();
      whiteOutside.gain_application_space_primaries = undefined;
      whiteOutside.gain_application_space_chromaticities = [
        0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.05, 0.05,
      ];
      const outsideResult = validateAgtmMetadata(whiteOutside);
      expect(outsideResult.valid).toBeFalse();
      expect(
        outsideResult.errors.some((e) => e.includes('strictly inside')),
      ).toBeTrue();

      // White point on triangle edge (not strictly in interior).
      const whiteOnEdge = makeValidMetadata();
      whiteOnEdge.gain_application_space_primaries = undefined;
      whiteOnEdge.gain_application_space_chromaticities = [
        0.6, 0.2, 0.2, 0.6, 0.2, 0.2, 0.4, 0.4,
      ];
      expect(validateAgtmMetadata(whiteOnEdge).valid).toBeFalse();
    });
  });

  describe('Clause 6.4.2 (component mixing)', () => {
    it('rejects weights outside [0, 1] or summing to 0', () => {
      const zeroSum = makeValidMetadata();
      zeroSum.altr[0].mix = {rgb: [0, 0, 0], max: 0, min: 0, channel: 0};
      const zeroResult = validateAgtmMetadata(zeroSum);
      expect(zeroResult.valid).toBeFalse();
      expect(
        zeroResult.errors.some((e) => e.includes('sum to > 0')),
      ).toBeTrue();

      const negative = makeValidMetadata();
      negative.altr[0].mix = {rgb: [-0.1, 0, 0], max: 1, min: 0, channel: 0};
      expect(validateAgtmMetadata(negative).valid).toBeFalse();

      const aboveOne = makeValidMetadata();
      aboveOne.altr[0].mix = {rgb: [0, 0, 0], max: 1.5, min: 0, channel: 0};
      expect(validateAgtmMetadata(aboveOne).valid).toBeFalse();
    });
  });

  describe('Clause 6.5.2 (gain curve)', () => {
    it('rejects empty curves or curves with more than 32 control points', () => {
      const empty = makeValidMetadata();
      empty.altr[0].curve = [];
      expect(validateAgtmMetadata(empty).valid).toBeFalse();

      const tooMany = makeValidMetadata();
      tooMany.altr[0].curve = Array.from({length: 33}, (_, i) => ({
        x: i,
        y: 0,
        m: 0,
      }));
      expect(validateAgtmMetadata(tooMany).valid).toBeFalse();
    });

    it('rejects control points with out-of-range x, y, or non-finite m', () => {
      const badX = makeValidMetadata();
      badX.altr[0].curve[0].x = -0.1;
      expect(validateAgtmMetadata(badX).valid).toBeFalse();

      const highX = makeValidMetadata();
      highX.altr[0].curve[1].x = 64.1;
      expect(validateAgtmMetadata(highX).valid).toBeFalse();

      const lowY = makeValidMetadata();
      lowY.altr[0].curve[0].y = -6.1;
      expect(validateAgtmMetadata(lowY).valid).toBeFalse();

      const highY = makeValidMetadata();
      highY.altr[0].curve[0].y = 6.1;
      expect(validateAgtmMetadata(highY).valid).toBeFalse();

      const badM = makeValidMetadata();
      badM.altr[0].curve[0].m = Number.POSITIVE_INFINITY;
      expect(validateAgtmMetadata(badM).valid).toBeFalse();
    });

    it('rejects decreasing x or duplicate x with mismatched y', () => {
      const decreasing = makeValidMetadata();
      decreasing.altr[0].curve = [
        {x: 3.0, y: -1.0, m: 0},
        {x: 2.0, y: -1.5, m: 0},
      ];
      expect(validateAgtmMetadata(decreasing).valid).toBeFalse();

      const mismatchY = makeValidMetadata();
      mismatchY.altr[0].curve = [
        {x: 2.0, y: -1.0, m: 0},
        {x: 2.0, y: -1.5, m: 0},
      ];
      const result = validateAgtmMetadata(mismatchY);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) => e.includes('when x values are equal')),
      ).toBeTrue();
    });
  });

  describe('binary parser and muxer integration', () => {
    it('preserves and flags alt headroom equal to baseline headroom from binary', () => {
      const invalid = makeValidMetadata();
      invalid.altr[0].headroom = invalid.baseline_hdr_headroom;
      const payload = makeAgtmPayload(invalid);
      const parsed = parseAgtm(new Bitstream(payload));
      expect(parsed).not.toBeNull();
      const result = validateAgtmMetadata(parsed);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) =>
          e.includes('must not equal baselineHdrHeadroom'),
        ),
      ).toBeTrue();
    });

    it('flags unsupported minimum_application_version as invalid with parse_errors', () => {
      const byte0 = new ByteWriter()
        .addBits(1, 3) // application_version
        .addBits(1, 3) // minimum_application_version = 1 (unsupported)
        .addBits(0, 2).value;
      const parsed = parseAgtm(new Bitstream(new Uint8Array([byte0, 0])));
      expect(parsed).not.toBeNull();
      const result = validateAgtmMetadata(parsed);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) => e.includes('minimum_application_version')),
      ).toBeTrue();
    });

    it('flags truncated binary bitstreams as invalid with parse_errors', () => {
      const validPayload = makeAgtmPayload(makeValidMetadata());
      const truncated = validPayload.slice(0, 4);
      const parsed = parseAgtm(new Bitstream(truncated));
      expect(parsed).not.toBeNull();
      const result = validateAgtmMetadata(parsed);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) => e.includes('Unexpected end')),
      ).toBeTrue();
    });

    it('round-trips reference-white-only metadata (has_adaptive_tone_map_flag = false)', () => {
      const refWhiteOnly: AgtmMetadata = {
        hdr_reference_white: 350,
        has_adaptive_tone_map_flag: false,
        baseline_hdr_headroom: 0,
        altr: [],
      };
      const payload = makeAgtmPayload(refWhiteOnly);
      const parsed = parseAgtm(new Bitstream(payload));
      expect(parsed).not.toBeNull();
      expect(parsed?.has_adaptive_tone_map_flag).toBeFalse();
      expect(parsed?.hdr_reference_white).toBeCloseTo(350, 2);
      expect(validateAgtmMetadata(parsed).valid).toBeTrue();
    });

    it('flags custom component mixing with all-zero coefficients from binary', () => {
      // Build a minimal binary payload with 1 alternate and custom mix type=3 with all 6 flags=0.
      const bytes: number[] = [];
      // Byte 0: app_ver=0, min_app_ver=0, reserved=0
      bytes.push(0x00);
      // Byte 1: has_custom_ref_white=0, has_adaptive_tone_map=1, reserved=0
      bytes.push(0x40);
      // Bytes 2-3: baseline_hdr_headroom = 2.0 (20000 = 0x4e20)
      bytes.push(0x4e, 0x20);
      // Byte 4: use_rwtm=0, num_altr=1 (001), chroma_mode=2 (10), common_mix=1, common_curve=1
      bytes.push(
        new ByteWriter()
          .addBit(false)
          .addBits(1, 3)
          .addBits(2, 2)
          .addBit(true)
          .addBit(true).value,
      );
      // Bytes 5-6: altr[0].headroom = 0.0
      bytes.push(0x00, 0x00);
      // Byte 7: component_mixing_type=3 (11), all 6 coeff present flags = 0
      bytes.push(0xc0);
      // Byte 8: num_points_minus_1=0 (1 point), use_pchip=1, reserved=0
      bytes.push(0x04);
      // Bytes 9-10: x[0] = 1.0 (1000 = 0x03e8)
      bytes.push(0x03, 0xe8);
      // Bytes 11-12: y[0] = 0.0
      bytes.push(0x00, 0x00);

      const parsed = parseAgtm(new Bitstream(new Uint8Array(bytes)));
      expect(parsed).not.toBeNull();
      const result = validateAgtmMetadata(parsed);
      expect(result.valid).toBeFalse();
      expect(result.errors.some((e) => e.includes('sum to > 0'))).toBeTrue();
    });
  });

  describe('JSON conversion', () => {
    it('preserves invalid values for validation instead of masking them', () => {
      const parsed = jsonToMetadata(
        JSON.stringify({
          hdrReferenceWhite: null,
          headroomAdaptiveToneMap: {
            baselineHdrHeadroom: 2,
            gainApplicationChromaticities: CHROMATICITIES_REC2020,
            alternateImages: [
              {
                hdrHeadroom: 2,
                colorGainFunction: {
                  componentMix: {},
                  gainCurve: {controlPoints: []},
                },
              },
            ],
          },
        }),
      );
      const result = validateAgtmMetadata(parsed);
      expect(result.valid).toBeFalse();
      expect(
        result.errors.some((e) => e.includes('hdrReferenceWhite')),
      ).toBeTrue();
      expect(
        result.errors.some((e) =>
          e.includes('must not equal baselineHdrHeadroom'),
        ),
      ).toBeTrue();
      expect(result.errors.some((e) => e.includes('sum to > 0'))).toBeTrue();
      expect(
        result.errors.some((e) => e.includes('controlPoints count')),
      ).toBeTrue();
    });

    it('round-trips reference-white-only JSON without headroomAdaptiveToneMap', () => {
      const parsed = jsonToMetadata('{"hdrReferenceWhite": 250}');
      expect(parsed.has_adaptive_tone_map_flag).toBeFalse();
      expect(validateAgtmMetadata(parsed).valid).toBeTrue();
      const roundTripped = JSON.parse(metadataToJson(parsed)) as Record<
        string,
        unknown
      >;
      expect(roundTripped['hdrReferenceWhite']).toBe(250);
      expect(roundTripped['headroomAdaptiveToneMap']).toBeUndefined();
    });

    it('parses per-frame arrays with jsonToMetadataOrList', () => {
      const validJson = JSON.parse(metadataToJson(makeValidMetadata()));
      const list = jsonToMetadataOrList(JSON.stringify([validJson, null]));
      expect(Array.isArray(list)).toBeTrue();
      if (Array.isArray(list)) {
        expect(list.length).toBe(2);
        expect(isAgtmMetadataValid(list[0])).toBeTrue();
        expect(list[1]).toBeNull();
      }
    });

    it('serializes invalid metadata with metadataToJson without throwing', () => {
      const bad = makeValidMetadata();
      bad.hdr_reference_white = Number.NaN;
      bad.altr[0].headroom = bad.baseline_hdr_headroom;
      expect(() => metadataToJson(bad)).not.toThrow();
    });

    it('rejects empty, mis-cased, or unrelated JSON objects instead of fabricating defaults', () => {
      for (const raw of [
        '{}',
        '{"HdrReferenceWhite": -100}',
        '{"foo": "bar"}',
      ]) {
        const parsed = jsonToMetadata(raw);
        const result = validateAgtmMetadata(parsed);
        expect(result.valid).toBeFalse();
        expect(
          result.errors.some((e) => e.includes('Missing SMPTE ST 2094-50')),
        ).toBeTrue();
      }
    });

    it('clears altr in legacy JSON when has_adaptive_tone_map_flag is false and rejects non-boolean flag', () => {
      const refWhiteOnly = jsonToMetadata(
        JSON.stringify({
          'hdr_reference_white': 300,
          'has_adaptive_tone_map_flag': false,
          'altr': [{headroom: 0, curve: []}],
        }),
      );
      expect(refWhiteOnly.has_adaptive_tone_map_flag).toBeFalse();
      expect(refWhiteOnly.altr).toEqual([]);
      expect(refWhiteOnly.baseline_hdr_headroom).toBe(0);
      expect(validateAgtmMetadata(refWhiteOnly).valid).toBeTrue();

      const nonBoolFlag = jsonToMetadata(
        JSON.stringify({
          'hdr_reference_white': 300,
          'has_adaptive_tone_map_flag': 'false',
        }),
      );
      expect(validateAgtmMetadata(nonBoolFlag).valid).toBeFalse();
    });

    it('rejects legacy JSON mix.rgb with invalid type or wrong length', () => {
      for (const badRgb of ['bad', [0.5, 0.5], [0.25, 0.25, 0.25, 0.25]]) {
        const parsed = jsonToMetadata(
          JSON.stringify({
            'hdr_reference_white': 203,
            'baseline_hdr_headroom': 2.0,
            'altr': [
              {
                headroom: 0,
                mix: {rgb: badRgb, max: 1, min: 0, channel: 0},
                curve: [{x: 1, y: 0, m: 0}],
              },
            ],
          }),
        );
        const result = validateAgtmMetadata(parsed);
        expect(result.valid).toBeFalse();
        expect(result.errors.some((e) => e.includes('mix.rgb'))).toBeTrue();
      }
    });
  });

  describe('generator produces valid metadata across headroom boundaries', () => {
    const sampleStats: ComputedStats = {
      bins: [
        {
          binMin: 0,
          binMax: 203,
          count: [100, 100, 100, 100],
          freq: [1, 1, 1, 1],
          density: [1 / 203, 1 / 203, 1 / 203, 1 / 203],
          maxDensity: 1 / 203,
          cdfMin: [0, 0, 0, 0],
          cdfMax: [1, 1, 1, 1],
        },
      ],
      percentileBins: [
        {
          cdfMin: 0,
          cdfMax: 1,
          valueMin: [0, 0, 0, 0],
          valueMax: [203, 203, 203, 203],
        },
      ],
      maxPerChannel: [203, 203, 203, 203],
      avgPerChannel: [100, 100, 100, 100],
      maxMaxRgb: 203,
      minMaxRgb: 0,
      avgMaxRgb: 100,
    };

    it('emits no duplicate-headroom alternates when baseline headroom is 0', async () => {
      for (const type of [
        AgtmMetadataType.DEFAULT_ADJUSTED,
        AgtmMetadataType.RWTMO,
        AgtmMetadataType.CHROME,
        AgtmMetadataType.HISTOGRAM_BASED_CHROME,
      ]) {
        const generated = await getAgtm(
          type,
          TRANSFER_SRGB,
          sampleStats,
          203,
          1.0,
        );
        expect(generated.baseline_hdr_headroom).toBe(0);
        expect(generated.altr.length).toBe(0);
        expect(validateAgtmMetadata(generated).valid).toBeTrue();
      }
    });

    it('emits valid control points within [0, 64] at and above max baseline headroom', async () => {
      for (const baselineHeadroomLinear of [64, 100]) {
        for (const type of [
          AgtmMetadataType.DEFAULT_ADJUSTED,
          AgtmMetadataType.CHROME,
          AgtmMetadataType.LINEAR,
          AgtmMetadataType.LINEAR_PQ,
          AgtmMetadataType.RWTMO,
        ]) {
          const generated = await getAgtm(
            type,
            TRANSFER_SRGB,
            sampleStats,
            203,
            baselineHeadroomLinear,
          );
          const result = validateAgtmMetadata(generated);
          expect(result.valid)
            .withContext(
              `type=${type}, baseline=${baselineHeadroomLinear}, errors=${result.errors.join('; ')}`,
            )
            .toBeTrue();
        }
      }
    });
  });
});
