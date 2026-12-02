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

import {AgtmMetadata, Altr, Point2} from './color_helpers/agtm';
import {
  CHROMATICITIES_REC2020,
  getChromaticities,
  isValidPrimariesEnum,
  PRIMARIES_REC2020,
} from './color_helpers/color_functions';

/**
 * Converts an AGTM metadata object to a JSON string.
 */
export function metadataToJson(metadata: AgtmMetadata): string {
  return standardMetadataToJsonImpl(mapToStandardFormat(metadata));
}

/**
 * Converts a list of AGTM metadata objects to a JSON string.
 */
export function metadataListToJson(
  metadataList: Array<AgtmMetadata | null>,
): string {
  const mappedList = metadataList.map((m) =>
    m ? mapToStandardFormat(m) : null,
  );
  return standardMetadataToJsonImpl(mappedList);
}

declare interface StandardAgtmFormat {
  hdrReferenceWhite: number;
  headroomAdaptiveToneMap?: {
    baselineHdrHeadroom: number;
    gainApplicationChromaticities: number[];
    alternateImages: Array<{
      hdrHeadroom: number;
      colorGainFunction: {
        componentMix: {
          red?: number;
          green?: number;
          blue?: number;
          max?: number;
          min?: number;
          component?: number;
        };
        gainCurve: {
          controlPoints: Array<{
            x: number;
            y: number;
            m: number;
          }>;
        };
      };
    }>;
  };
}

function mapToStandardFormat(metadata: AgtmMetadata): StandardAgtmFormat {
  const standard: StandardAgtmFormat = {
    hdrReferenceWhite: metadata.hdr_reference_white,
  };

  if (metadata.has_adaptive_tone_map_flag === false) {
    return standard;
  }

  let chromaticities: number[];
  if (metadata.gain_application_space_chromaticities !== undefined) {
    chromaticities = metadata.gain_application_space_chromaticities;
  } else if (metadata.gain_application_space_primaries !== undefined) {
    chromaticities = isValidPrimariesEnum(
      metadata.gain_application_space_primaries,
    )
      ? getChromaticities(metadata.gain_application_space_primaries)
      : [];
  } else {
    chromaticities = getChromaticities(PRIMARIES_REC2020);
  }

  const altrList = Array.isArray(metadata.altr) ? metadata.altr : [];
  standard.headroomAdaptiveToneMap = {
    baselineHdrHeadroom: metadata.baseline_hdr_headroom,
    gainApplicationChromaticities: chromaticities,
    alternateImages: altrList.map((altr) => {
      const rgb = Array.isArray(altr?.mix?.rgb) ? altr.mix.rgb : [0, 0, 0];
      const curve = Array.isArray(altr?.curve) ? altr.curve : [];
      return {
        hdrHeadroom: altr?.headroom,
        colorGainFunction: {
          componentMix: {
            red: rgb[0],
            green: rgb[1],
            blue: rgb[2],
            max: altr?.mix?.max,
            min: altr?.mix?.min,
            component: altr?.mix?.channel,
          },
          gainCurve: {
            controlPoints: curve.map((cp) => ({
              x: cp?.x,
              y: cp?.y,
              m: cp?.m ?? 0,
            })),
          },
        },
      };
    }),
  };

  return standard;
}

function standardMetadataToJsonImpl(
  metadata: StandardAgtmFormat | Array<StandardAgtmFormat | null>,
): string {
  const kNumDecimalPlaces = 5; // limit precision of floats
  return (
    JSON.stringify(
      metadata,
      (key, value) => {
        if (typeof value === 'number' && Number.isFinite(value)) {
          return Number(value.toFixed(kNumDecimalPlaces));
        }
        return value;
      },
      2,
    )
      // Make each curve point object a single line.
      .replace(
        /(\s*){\n\s*"x": ([\d\.\-]+),\n\s*"y": ([\d\.\-]+),\n\s*"m": ([\d\.\-]+)\n\s*}/g,
        (match, indent: string, x: string, y: string, m: string) =>
          `${indent}{ "x": ${x}, "y": ${y}, "m": ${m} }`,
      )
      // Make the componentMix object more compact.
      .replace(
        /(componentMix": \{)([^}]+)/g,
        (match, a: string, b: string) => a + b.replace(/\s+/g, ' '),
      )
      // Make the gainApplicationChromaticities array more compact.
      .replace(
        /(gainApplicationChromaticities": \[)([^\]]+)(\])/g,
        (match, a: string, b: string, c: string) =>
          a + b.replace(/\s+/g, ' ') + c,
      )
  );
}

type RecursivePartial<T> = T extends object
  ? T extends Array<infer U>
    ? Array<RecursivePartial<U>>
    : {[P in keyof T]?: RecursivePartial<T[P]>}
  : T;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parsedObjectToMetadata(parsed: unknown): AgtmMetadata {
  if (!isPlainObject(parsed)) {
    throw new Error(
      'Expected a JSON object representing SMPTE ST 2094-50 metadata.',
    );
  }
  const obj = parsed as RecursivePartial<StandardAgtmFormat> &
    RecursivePartial<AgtmMetadata>;
  if (
    obj.hdrReferenceWhite !== undefined ||
    obj.headroomAdaptiveToneMap !== undefined
  ) {
    return standardJsonToMetadata(obj);
  }
  if (
    obj.hdr_reference_white !== undefined ||
    obj.has_adaptive_tone_map_flag !== undefined ||
    obj.baseline_hdr_headroom !== undefined ||
    obj.gain_application_space_primaries !== undefined ||
    obj.gain_application_space_chromaticities !== undefined ||
    obj.altr !== undefined
  ) {
    return jsonToMetadataOld(obj);
  }
  return {
    hdr_reference_white: 203,
    baseline_hdr_headroom: 0,
    altr: [],
    parse_errors: [
      'Missing SMPTE ST 2094-50 metadata fields (expected hdrReferenceWhite or headroomAdaptiveToneMap).',
    ],
  };
}

/**
 * Converts a JSON string to an AGTM metadata object.
 * Missing fields are set to default values, while explicit invalid values are
 * preserved so validation can flag them.
 */
export function jsonToMetadata(json: string): AgtmMetadata {
  const parsedJson: unknown = JSON.parse(json);
  return parsedObjectToMetadata(parsedJson);
}

/**
 * Converts a JSON string to either a single AGTM metadata object or an array
 * of per-frame AGTM metadata objects (where elements may be null).
 */
export function jsonToMetadataOrList(
  json: string,
): AgtmMetadata | Array<AgtmMetadata | null> {
  const parsedJson: unknown = JSON.parse(json);
  if (Array.isArray(parsedJson)) {
    return parsedJson.map((item) =>
      item === null ? null : parsedObjectToMetadata(item),
    );
  }
  return parsedObjectToMetadata(parsedJson);
}

function standardJsonToMetadata(
  parsedJson: RecursivePartial<StandardAgtmFormat>,
): AgtmMetadata {
  const parseErrors: string[] = [];
  const metadata: AgtmMetadata = {
    hdr_reference_white:
      parsedJson.hdrReferenceWhite === undefined
        ? 203
        : (parsedJson.hdrReferenceWhite as number),
    baseline_hdr_headroom: 0,
    altr: [],
  };

  if (parsedJson.headroomAdaptiveToneMap === undefined) {
    metadata.has_adaptive_tone_map_flag = false;
    return metadata;
  }

  if (!isPlainObject(parsedJson.headroomAdaptiveToneMap)) {
    metadata.has_adaptive_tone_map_flag = true;
    metadata.parse_errors = ['headroomAdaptiveToneMap must be an object.'];
    return metadata;
  }

  const atm = parsedJson.headroomAdaptiveToneMap;
  metadata.has_adaptive_tone_map_flag = true;
  metadata.baseline_hdr_headroom =
    atm.baselineHdrHeadroom === undefined
      ? 0
      : (atm.baselineHdrHeadroom as number);
  metadata.gain_application_space_chromaticities =
    atm.gainApplicationChromaticities === undefined
      ? [...CHROMATICITIES_REC2020]
      : (atm.gainApplicationChromaticities as number[]);

  if (atm.alternateImages !== undefined) {
    if (!Array.isArray(atm.alternateImages)) {
      parseErrors.push(
        'headroomAdaptiveToneMap.alternateImages must be an array.',
      );
    } else {
      for (let i = 0; i < atm.alternateImages.length; ++i) {
        const altImage = atm.alternateImages[i];
        if (!isPlainObject(altImage)) {
          parseErrors.push(`alternateImages[${i}] must be an object.`);
          continue;
        }
        const rule: Altr = {
          headroom:
            altImage.hdrHeadroom === undefined
              ? 0
              : (altImage.hdrHeadroom as number),
          mix: {
            max: 0,
            min: 0,
            channel: 0,
            rgb: [0, 0, 0],
          },
          curve: [],
        };

        const cgf = altImage.colorGainFunction;
        if (cgf !== undefined) {
          if (!isPlainObject(cgf)) {
            parseErrors.push(
              `alternateImages[${i}].colorGainFunction must be an object.`,
            );
          } else {
            if (cgf.componentMix !== undefined) {
              if (!isPlainObject(cgf.componentMix)) {
                parseErrors.push(
                  `alternateImages[${i}].colorGainFunction.componentMix must be an object.`,
                );
              } else {
                rule.mix = {
                  max:
                    cgf.componentMix.max === undefined
                      ? 0
                      : (cgf.componentMix.max as number),
                  min:
                    cgf.componentMix.min === undefined
                      ? 0
                      : (cgf.componentMix.min as number),
                  channel:
                    cgf.componentMix.component === undefined
                      ? 0
                      : (cgf.componentMix.component as number),
                  rgb: [
                    cgf.componentMix.red === undefined
                      ? 0
                      : (cgf.componentMix.red as number),
                    cgf.componentMix.green === undefined
                      ? 0
                      : (cgf.componentMix.green as number),
                    cgf.componentMix.blue === undefined
                      ? 0
                      : (cgf.componentMix.blue as number),
                  ],
                };
              }
            }
            if (cgf.gainCurve !== undefined) {
              if (!isPlainObject(cgf.gainCurve)) {
                parseErrors.push(
                  `alternateImages[${i}].colorGainFunction.gainCurve must be an object.`,
                );
              } else if (cgf.gainCurve.controlPoints !== undefined) {
                if (!Array.isArray(cgf.gainCurve.controlPoints)) {
                  parseErrors.push(
                    `alternateImages[${i}].colorGainFunction.gainCurve.controlPoints must be an array.`,
                  );
                } else {
                  for (let c = 0; c < cgf.gainCurve.controlPoints.length; ++c) {
                    const cp = cgf.gainCurve.controlPoints[c];
                    if (!isPlainObject(cp)) {
                      parseErrors.push(
                        `alternateImages[${i}].colorGainFunction.gainCurve.controlPoints[${c}] must be an object.`,
                      );
                      continue;
                    }
                    const point: Point2 = {
                      x: cp.x === undefined ? 0 : (cp.x as number),
                      y: cp.y === undefined ? 0 : (cp.y as number),
                      m: cp.m === undefined ? 0 : (cp.m as number),
                    };
                    rule.curve.push(point);
                  }
                }
              }
            }
          }
        }
        metadata.altr.push(rule);
      }
    }
  }

  if (parseErrors.length > 0) {
    metadata.parse_errors = parseErrors;
  }
  return metadata;
}

function jsonToMetadataOld(
  parsedJson: RecursivePartial<AgtmMetadata>,
): AgtmMetadata {
  const parseErrors: string[] = [];
  const metadata: AgtmMetadata = {
    hdr_reference_white:
      parsedJson.hdr_reference_white === undefined
        ? 203
        : (parsedJson.hdr_reference_white as number),
    has_adaptive_tone_map_flag:
      parsedJson.has_adaptive_tone_map_flag === undefined
        ? undefined
        : (parsedJson.has_adaptive_tone_map_flag as boolean),
    gain_application_space_primaries:
      parsedJson.gain_application_space_primaries !== undefined
        ? (parsedJson.gain_application_space_primaries as number)
        : parsedJson.gain_application_space_chromaticities === undefined
          ? PRIMARIES_REC2020
          : undefined,
    gain_application_space_chromaticities:
      parsedJson.gain_application_space_chromaticities as number[] | undefined,
    baseline_hdr_headroom:
      parsedJson.baseline_hdr_headroom === undefined
        ? 0
        : (parsedJson.baseline_hdr_headroom as number),
    altr: [],
  };
  if (
    parsedJson.has_adaptive_tone_map_flag !== undefined &&
    typeof parsedJson.has_adaptive_tone_map_flag !== 'boolean'
  ) {
    parseErrors.push('has_adaptive_tone_map_flag must be a boolean.');
  }
  if (parsedJson.has_adaptive_tone_map_flag === false) {
    metadata.baseline_hdr_headroom = 0;
    metadata.gain_application_space_primaries = undefined;
    metadata.gain_application_space_chromaticities = undefined;
    return metadata;
  }
  if (parsedJson.altr !== undefined) {
    if (!Array.isArray(parsedJson.altr)) {
      parseErrors.push('altr must be an array.');
    } else {
      for (let i = 0; i < parsedJson.altr.length; ++i) {
        const altr = parsedJson.altr[i];
        if (!isPlainObject(altr)) {
          parseErrors.push(`altr[${i}] must be an object.`);
          continue;
        }
        const entry: Altr = {
          headroom: altr.headroom === undefined ? 0 : (altr.headroom as number),
          mix: {max: 1, min: 0, channel: 0, rgb: [0, 0, 0]},
          curve: [],
        };
        if (altr.mix !== undefined) {
          if (!isPlainObject(altr.mix)) {
            parseErrors.push(`altr[${i}].mix must be an object.`);
          } else {
            if (
              altr.mix.rgb !== undefined &&
              (!Array.isArray(altr.mix.rgb) || altr.mix.rgb.length !== 3)
            ) {
              parseErrors.push(
                `altr[${i}].mix.rgb must be an array of 3 numbers.`,
              );
            }
            const rgb = Array.isArray(altr.mix.rgb) ? altr.mix.rgb : undefined;
            entry.mix = {
              max: altr.mix.max === undefined ? 0 : (altr.mix.max as number),
              min: altr.mix.min === undefined ? 0 : (altr.mix.min as number),
              channel:
                altr.mix.channel === undefined
                  ? 0
                  : (altr.mix.channel as number),
              rgb: [
                rgb?.[0] === undefined ? 0 : (rgb[0] as number),
                rgb?.[1] === undefined ? 0 : (rgb[1] as number),
                rgb?.[2] === undefined ? 0 : (rgb[2] as number),
              ],
            };
          }
        }
        if (altr.curve !== undefined) {
          if (!Array.isArray(altr.curve)) {
            parseErrors.push(`altr[${i}].curve must be an array.`);
          } else {
            for (let c = 0; c < altr.curve.length; ++c) {
              const cp = altr.curve[c];
              if (!isPlainObject(cp)) {
                parseErrors.push(`altr[${i}].curve[${c}] must be an object.`);
                continue;
              }
              entry.curve.push({
                x: cp.x === undefined ? 0 : (cp.x as number),
                y: cp.y === undefined ? 0 : (cp.y as number),
                m: cp.m === undefined ? 0 : (cp.m as number),
              });
            }
          }
        }
        metadata.altr.push(entry);
      }
    }
  }

  if (parseErrors.length > 0) {
    metadata.parse_errors = parseErrors;
  }
  return metadata;
}
