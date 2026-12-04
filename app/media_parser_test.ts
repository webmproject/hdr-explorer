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

import {makeAgtmPayload} from './agtm_muxer';
import {AgtmMetadata} from './color_helpers/agtm';
import {
  ContainerBox,
  HdlrBox,
  It35PayloadBox,
  KeydBox,
  KeysBox,
  MdatBox,
  MdhdBox,
  MdiaBox,
  MetaBox,
  MinfBox,
  MoovBox,
  parseIsobmff,
  SampleEntryBox,
  StblBox,
  StcoBox,
  StscBox,
  StsdBox,
  StszBox,
  SttsBox,
  TkhdBox,
  TrakBox,
  writeIsobmff,
} from './isobmff';
import {
  DecodedMedia,
  decodeMedia,
  getMediaInfoString,
  isImageFilename,
} from './load_media';
import {
  findFrameMetadataForTime,
  findSampleIndexForTime,
  findTrackSampleIndexForTime,
  FrameMetadata,
  getAgtmMetadata,
  getAverageFramerate,
  getCicp,
  getFirstVideoTrack,
  getLastMp4ParseError,
  getLastWebmParseError,
  getSmpte209440Metadata,
  isKeyframe,
  OBU,
  parseMp4,
  parseT35,
  parseWebm,
  removeTrack,
} from './media_parser';
import {
  EbmlMasterElement,
  elementIsOfType,
  findEbmlElement,
  ID_BLOCK_GROUP,
  ID_CLUSTER,
  ID_SEGMENT,
  parseEbml,
  writeEbml,
} from './webm';

describe('media_parser', () => {
  describe('parseMp4', () => {
    it('parses MP4 file (lego_hlg.mp4)', async () => {
      const response = await fetch('/data/lego_hlg.mp4');
      expect(response.ok).toBeTrue();
      const arrayBuffer = await response.arrayBuffer();
      const parsed = parseMp4(arrayBuffer);
      expect(parsed).not.toBeNull();
      expect(parsed!.containerType).toBe('mp4');
      expect(parsed!.boxes.length).toBeGreaterThan(0);

      const videoTrack = getFirstVideoTrack(parsed!.tracks);
      expect(videoTrack).toBeDefined();
      expect(videoTrack!.handlerType).toBe('vide');
      expect(videoTrack!.codec).toBe('av01');

      const track1Metadata = parsed!.hdrMetadata[videoTrack!.id];
      expect(track1Metadata).toBeDefined();

      // Check CICP (BT.2020 / HLG)
      const cicp = track1Metadata['CICP'];
      expect(cicp).toBeDefined();
      expect(cicp.name).toBe('CICP');
      expect(cicp.colourPrimaries).toBe(9);
      expect(cicp.transferCharacteristics).toBe(18);
      expect(cicp.matrixCoefficients).toBe(9);

      // Check helper getCicp
      const extractedCicp = getCicp(parsed!);
      expect(extractedCicp).not.toBeNull();
      expect(extractedCicp!.colourPrimaries).toBe(9);
      expect(extractedCicp!.transferCharacteristics).toBe(18);
      expect(extractedCicp!.matrixCoefficients).toBe(9);

      // Check samples
      expect(parsed!.samples.length).toBeGreaterThan(0);
      expect(parsed!.numKeyframes).toBeGreaterThan(0);

      // Check framerate calculation
      const framerate = getAverageFramerate(parsed!);
      expect(framerate).not.toBeNull();
      expect(framerate!).toBeCloseTo(30, 0.01);

      // Check sample time search
      expect(findTrackSampleIndexForTime(videoTrack!, 0.0)).toBe(0);
      expect(findTrackSampleIndexForTime(videoTrack!, 0.1)).toBe(2);
      expect(findTrackSampleIndexForTime(videoTrack!, 1.0)).toBe(29);

      const times = [0.0, 0.0333, 0.0667, 0.1];
      expect(findSampleIndexForTime(times, 0.033, 1e-3)).toBe(1);
      expect(findSampleIndexForTime(times, 0.033, 1e-6)).toBe(0);
    });

    it('parses HDR10+ metadata in MP4 (indoor_av1_hdr10p.mp4)', async () => {
      const response = await fetch('/data/indoor_av1_hdr10p.mp4');
      expect(response.ok).toBeTrue();
      const arrayBuffer = await response.arrayBuffer();
      const parsed = parseMp4(arrayBuffer);
      expect(parsed).not.toBeNull();
      expect(parsed!.containerType).toBe('mp4');

      const videoTrack = getFirstVideoTrack(parsed!.tracks);
      expect(videoTrack).toBeDefined();
      const trackMetadata = parsed!.hdrMetadata[videoTrack!.id];
      expect(trackMetadata).toBeDefined();

      // Check HDR10+ is present
      const hdr10p = trackMetadata['HDR10+'];
      expect(hdr10p).toBeDefined();
      expect(hdr10p.frames.length).toBeGreaterThan(0);
      expect(hdr10p.frames.length).toBe(videoTrack!.samples.length);

      // Check first frame of HDR10+ metadata
      const firstFrame = hdr10p.frames[0];
      expect(firstFrame.presentationTimeSec).toBeCloseTo(0, 2);
      expect(firstFrame.hdr10p).toBeDefined();
      expect(firstFrame.hdr10p!.application_identifier).toBe(4);
      expect(firstFrame.hdr10p!.num_windows).toBe(1);
    });

    it('handles empty buffer gracefully', () => {
      const parsed = parseMp4(new ArrayBuffer(0));
      expect(parsed).not.toBeNull();
      expect(parsed!.boxes.length).toBe(0);
      expect(Object.keys(parsed!.tracks).length).toBe(0);
      expect(parsed!.samples.length).toBe(0);
    });

    it('returns null and exposes error for corrupted buffer', () => {
      const corrupted = new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]); // 'ftyp' with no content
      const parsed = parseMp4(corrupted.buffer);
      expect(parsed).toBeNull();
      expect(getLastMp4ParseError()).not.toBeNull();
    });

    it('removes track correctly', async () => {
      const response = await fetch('/data/lego_hlg.mp4');
      const arrayBuffer = await response.arrayBuffer();
      const parsed = parseMp4(arrayBuffer);
      expect(parsed).not.toBeNull();
      const videoTrack = getFirstVideoTrack(parsed!.tracks);
      expect(videoTrack).toBeDefined();

      const trackId = videoTrack!.id;
      removeTrack(parsed!, trackId);
      expect(parsed!.tracks[trackId]).toBeUndefined();
      expect(parsed!.hdrMetadata[trackId]).toBeUndefined();
    });

    it('returns null and exposes error for invalid box size', () => {
      const buffer = new ArrayBuffer(16);
      const view = new DataView(buffer);
      view.setUint32(0, 1000);
      view.setUint8(4, 'f'.charCodeAt(0));
      view.setUint8(5, 't'.charCodeAt(0));
      view.setUint8(6, 'y'.charCodeAt(0));
      view.setUint8(7, 'p'.charCodeAt(0));
      const parsed = parseMp4(buffer);
      expect(parsed).toBeNull();
      const err = getLastMp4ParseError();
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('Invalid box size');
    });
  });

  describe('parseWebm', () => {
    it('parses WebM file (motion_floor_to_sky_vp9_hdr10p.webm)', async () => {
      const response = await fetch('/data/motion_floor_to_sky_vp9_hdr10p.webm');
      expect(response.ok).toBeTrue();
      const arrayBuffer = await response.arrayBuffer();
      const parsed = parseWebm(arrayBuffer);
      expect(parsed).not.toBeNull();
      expect(parsed!.containerType).toBe('webm');
      expect(parsed!.ebmlElements.length).toBeGreaterThan(0);

      const videoTrack = getFirstVideoTrack(parsed!.tracks);
      expect(videoTrack).toBeDefined();
      expect(videoTrack!.handlerType).toBe('vide');
      expect(videoTrack!.codec).toBe('vp09');

      const track1Metadata = parsed!.hdrMetadata[videoTrack!.id];
      expect(track1Metadata).toBeDefined();

      // Check CICP (BT.2020 / PQ)
      const cicp = track1Metadata['CICP'];
      expect(cicp).toBeDefined();
      expect(cicp.name).toBe('CICP');
      expect(cicp.colourPrimaries).toBe(9);
      expect(cicp.transferCharacteristics).toBe(16);
      expect(cicp.matrixCoefficients).toBe(9);
      expect(cicp.frames.length).toBe(0);

      // Check HDR10+
      const hdr10p = track1Metadata['HDR10+'];
      expect(hdr10p).toBeDefined();
      expect(hdr10p.name).toBe('HDR10+');
      expect(hdr10p.frames.length).toBeGreaterThan(0);
      expect(hdr10p.frames.length).toBe(videoTrack!.samples.length);

      // Check samples
      expect(parsed!.samples.length).toBeGreaterThan(0);
      expect(parsed!.numKeyframes).toBeGreaterThan(0);
    });

    it('returns null and exposes error for empty buffer', () => {
      const parsed = parseWebm(new ArrayBuffer(0));
      expect(parsed).toBeNull();
      expect(getLastWebmParseError()).not.toBeNull();
    });

    it('returns null and exposes error for invalid buffer', () => {
      const corrupted = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
      const parsed = parseWebm(corrupted.buffer);
      expect(parsed).toBeNull();
      expect(getLastWebmParseError()).not.toBeNull();
    });
  });

  describe('parseT35', () => {
    it('handles short payload without error', () => {
      const shortData = new Uint8Array([0xb5]);
      const result = parseT35(shortData);
      expect(result.countryCode).toBe(0xb5);
      expect(result.metadataType).toBeUndefined();
    });
  });

  describe('isKeyframe', () => {
    it('identifies keyframe OBU correctly', () => {
      const obuKeyframe = {
        size: 10,
        header: {
          forbiddenBit: 0,
          type: 3, // OBU_FRAME_HEADER
          typeName: 'OBU_FRAME_HEADER',
          extensionFlag: 0,
          hasSizeField: 0,
          reserved1bit: 0,
        },
        payload: {
          isKeyframe: true,
          showFrame: 1,
          showExistingFrame: 0,
          frameType: 0,
        },
      } as unknown as OBU;
      expect(isKeyframe(obuKeyframe)).toBeTrue();

      const obuNonKeyframe = {
        size: 10,
        header: {
          forbiddenBit: 0,
          type: 3, // OBU_FRAME_HEADER
          typeName: 'OBU_FRAME_HEADER',
          extensionFlag: 0,
          hasSizeField: 0,
          reserved1bit: 0,
        },
        payload: {
          isKeyframe: false,
          showFrame: 1,
          showExistingFrame: 0,
          frameType: 1,
        },
      } as unknown as OBU;
      expect(isKeyframe(obuNonKeyframe)).toBeFalse();

      const obuOther = {
        size: 10,
        header: {
          forbiddenBit: 0,
          type: 1, // OBU_SEQUENCE_HEADER
          typeName: 'OBU_SEQUENCE_HEADER',
          extensionFlag: 0,
          hasSizeField: 0,
          reserved1bit: 0,
        },
        payload: null,
      } as unknown as OBU;
      expect(isKeyframe(obuOther)).toBeFalse();
    });
  });

  describe('MetaBox', () => {
    it('parses QTFF meta box without version and flags (isQtff = true)', () => {
      // In QTFF, meta box content starts directly with child boxes.
      const hdlrBox = new HdlrBox('hdlr');
      hdlrBox.handlerType = 'mdir';
      hdlrBox.name = 'appl';
      hdlrBox.updateSize();

      const metaBox = new MetaBox('meta');
      metaBox.isQtff = true;
      metaBox.children.push(hdlrBox);
      metaBox.updateSize();

      // Write to buffer and re-parse.
      const buffer = writeIsobmff([metaBox]);
      const parsedBoxes = parseIsobmff(buffer);

      expect(parsedBoxes.length).toBe(1);
      const parsedMeta = parsedBoxes[0] as MetaBox;
      expect(parsedMeta instanceof MetaBox).toBeTrue();
      expect(parsedMeta.isQtff).toBeTrue();
      expect(parsedMeta.children.length).toBe(1);
      const parsedHdlr = parsedMeta.children[0] as HdlrBox;
      expect(parsedHdlr instanceof HdlrBox).toBeTrue();
      expect(parsedHdlr.handlerType).toBe('mdir');
      expect(parsedHdlr.name).toBe('appl');
    });

    it('parses MPEG-4 ISOBMFF meta box with version and flags (isQtff = false)', () => {
      // In ISOBMFF, meta box has 4 bytes for version and flags before child boxes.
      const hdlrBox = new HdlrBox('hdlr');
      hdlrBox.handlerType = 'mdir';
      hdlrBox.name = 'appl';
      hdlrBox.updateSize();

      const metaBox = new MetaBox('meta');
      metaBox.isQtff = false;
      metaBox.version = 0;
      metaBox.flags = 0;
      metaBox.children.push(hdlrBox);
      metaBox.updateSize();

      // Write to buffer and re-parse.
      const buffer = writeIsobmff([metaBox]);
      const parsedBoxes = parseIsobmff(buffer);

      expect(parsedBoxes.length).toBe(1);
      const parsedMeta = parsedBoxes[0] as MetaBox;
      expect(parsedMeta instanceof MetaBox).toBeTrue();
      expect(parsedMeta.isQtff).toBeFalse();
      expect(parsedMeta.version).toBe(0);
      expect(parsedMeta.flags).toBe(0);
      expect(parsedMeta.children.length).toBe(1);
      const parsedHdlr = parsedMeta.children[0] as HdlrBox;
      expect(parsedHdlr instanceof HdlrBox).toBeTrue();
      expect(parsedHdlr.handlerType).toBe('mdir');
      expect(parsedHdlr.name).toBe('appl');
    });

    it('identifies QTFF meta box when first 32 bits of content are non-zero', () => {
      const childType = 'hdlr';
      // Construct a raw buffer: 8-byte meta header + child box header (33 bytes for hdlr)
      const childSize = 33;
      const totalSize = 8 + childSize;
      const buffer = new ArrayBuffer(totalSize);
      const view = new DataView(buffer);
      // meta box header
      view.setUint32(0, totalSize);
      view.setUint8(4, 'm'.charCodeAt(0));
      view.setUint8(5, 'e'.charCodeAt(0));
      view.setUint8(6, 't'.charCodeAt(0));
      view.setUint8(7, 'a'.charCodeAt(0));
      // child box header
      view.setUint32(8, childSize);
      for (let i = 0; i < 4; i++) {
        view.setUint8(12 + i, childType.charCodeAt(i));
      }

      const boxes = parseIsobmff(buffer);
      expect(boxes.length).toBe(1);
      const meta = boxes[0] as MetaBox;
      expect(meta instanceof MetaBox).toBeTrue();
      expect(meta.isQtff).toBeTrue();
      expect(meta.children.length).toBe(1);
      expect(meta.children[0].type).toBe(childType);
    });
  });

  describe('getMediaInfoString', () => {
    it('includes parseError when media parsing failed for video', () => {
      const media: DecodedMedia = {
        imageBitmap: {} as ImageBitmap,
        type: 'video',
        imageBitmapSource: {} as HTMLVideoElement,
        metadata: null,
        arrayBuffer: null,
        parsedMedia: null,
        parseError:
          "Failed to parse MP4 metadata: Invalid box size 1000 for box 'ftyp'",
      };
      const info = getMediaInfoString(media);
      expect(info).toContain(
        "Error: Failed to parse MP4 metadata: Invalid box size 1000 for box 'ftyp'",
      );
    });

    it('includes parseError when media parsing failed for image', () => {
      const media: DecodedMedia = {
        imageBitmap: {} as ImageBitmap,
        type: 'image',
        imageBitmapSource: {} as HTMLImageElement,
        metadata: null,
        arrayBuffer: null,
        parsedMedia: null,
        parseError:
          "Failed to parse MP4 metadata: Invalid box size 1000 for box 'ftyp'",
      };
      const info = getMediaInfoString(media);
      expect(info).toContain('Image File.');
      expect(info).toContain(
        "Error: Failed to parse MP4 metadata: Invalid box size 1000 for box 'ftyp'",
      );
    });

    it('returns default message when no parsed media and no error', () => {
      const media: DecodedMedia = {
        imageBitmap: {} as ImageBitmap,
        type: 'video',
        imageBitmapSource: {} as HTMLVideoElement,
        metadata: null,
        arrayBuffer: null,
        parsedMedia: null,
      };
      const info = getMediaInfoString(media);
      expect(info).toBe('No parsed media info available.');
    });
  });

  describe('isImageFilename', () => {
    it('identifies image filenames correctly', () => {
      expect(isImageFilename('image.jpg')).toBeTrue();
      expect(isImageFilename('image.jpeg')).toBeTrue();
      expect(isImageFilename('image.PNG')).toBeTrue();
      expect(isImageFilename('image.avif')).toBeTrue();
      expect(isImageFilename('image.webp')).toBeTrue();
      expect(isImageFilename('image.gif')).toBeTrue();
      expect(isImageFilename('image.bmp')).toBeTrue();
      expect(isImageFilename('image.heic')).toBeTrue();
      expect(isImageFilename('image.heif')).toBeTrue();
      expect(isImageFilename('video.mp4')).toBeFalse();
      expect(isImageFilename('video.webm')).toBeFalse();
      expect(isImageFilename('data.json')).toBeFalse();
      expect(isImageFilename('no_ext')).toBeFalse();
    });
  });

  describe('decodeMedia', () => {
    it('defaults standard SDR images to sRGB transfer and primaries', async () => {
      const response = await fetch(
        '/data/sdr_bloat/livia-NEFZEwCTyb0-unsplash.jpg',
      );
      expect(response.ok).toBeTrue();
      const blob = await response.blob();
      const decoded = await decodeMedia('livia-NEFZEwCTyb0-unsplash.jpg', blob);
      expect(decoded.type).toBe('image');
      expect(decoded.metadata).not.toBeNull();
      expect(decoded.metadata!.transferCharacteristics).toBe(13); // sRGB
      expect(decoded.metadata!.colourPrimaries).toBe(1); // sRGB / BT.709
    });

    it('preserves signaled transfer and primaries for HDR images', async () => {
      const response = await fetch('/data/pigeon-pq.avif');
      expect(response.ok).toBeTrue();
      const blob = await response.blob();
      const decoded = await decodeMedia('pigeon-pq.avif', blob);
      expect(decoded.type).toBe('image');
      expect(decoded.metadata).not.toBeNull();
      expect(decoded.metadata!.transferCharacteristics).toBe(16); // PQ
      expect(decoded.metadata!.colourPrimaries).toBe(1); // BT.709

      const response2020 = await fetch('/data/1px_pq_max.avif');
      expect(response2020.ok).toBeTrue();
      const blob2020 = await response2020.blob();
      const decoded2020 = await decodeMedia('1px_pq_max.avif', blob2020);
      expect(decoded2020.type).toBe('image');
      expect(decoded2020.metadata).not.toBeNull();
      expect(decoded2020.metadata!.transferCharacteristics).toBe(16); // PQ
      expect(decoded2020.metadata!.colourPrimaries).toBe(9); // Rec. 2020
    });

    it('does not mutate default metadata across decodeMedia calls', async () => {
      // Decode an HDR image first.
      const hdrResponse = await fetch('/data/pigeon-pq.avif');
      expect(hdrResponse.ok).toBeTrue();
      const hdrBlob = await hdrResponse.blob();
      const hdrDecoded = await decodeMedia('pigeon-pq.avif', hdrBlob);
      expect(hdrDecoded.metadata!.transferCharacteristics).toBe(16);

      // Decoding an SDR image afterwards must still default to sRGB (13 / 1).
      const sdrResponse = await fetch(
        '/data/sdr_bloat/livia-NEFZEwCTyb0-unsplash.jpg',
      );
      expect(sdrResponse.ok).toBeTrue();
      const sdrBlob = await sdrResponse.blob();
      const sdrDecoded = await decodeMedia(
        'livia-NEFZEwCTyb0-unsplash.jpg',
        sdrBlob,
      );
      expect(sdrDecoded.metadata!.transferCharacteristics).toBe(13);
      expect(sdrDecoded.metadata!.colourPrimaries).toBe(1);
    });
  });

  describe('missing metadata frame handling', () => {
    const makeAgtm = (refWhite: number): AgtmMetadata => ({
      hdr_reference_white: refWhite,
      baseline_hdr_headroom: 1.0,
      gain_application_space_primaries: 9,
      altr: [
        {
          headroom: 2.0,
          curve: [
            {x: 0, y: 0, m: 1},
            {x: 64, y: 1, m: 1},
          ],
          mix: {rgb: [0, 0, 0], max: 1, min: 0, channel: 0},
        },
      ],
    });

    it('matches multi-frame durations and rejects gaps in findFrameMetadataForTime', () => {
      const frames: FrameMetadata[] = [
        {
          presentationTimeSec: 0.1,
          presentationDurationSec: 0.1, // Covers [0.1, 0.2)
          agtm: makeAgtm(100),
        },
        // Gap at [0.2, 0.3)
        {
          presentationTimeSec: 0.3,
          presentationDurationSec: 0.05, // Covers [0.3, 0.35)
          agtm: makeAgtm(300),
        },
        {
          presentationTimeSec: 0.5,
          presentationDurationSec: 0, // Zero-duration exact match only
          agtm: makeAgtm(500),
        },
      ];

      expect(findFrameMetadataForTime(frames, 0.05)).toBeNull();
      expect(
        findFrameMetadataForTime(frames, 0.1)?.agtm?.hdr_reference_white,
      ).toBe(100);
      expect(
        findFrameMetadataForTime(frames, 0.15)?.agtm?.hdr_reference_white,
      ).toBe(100);
      expect(findFrameMetadataForTime(frames, 0.2)).toBeNull();
      expect(findFrameMetadataForTime(frames, 0.25)).toBeNull();
      expect(
        findFrameMetadataForTime(frames, 0.3)?.agtm?.hdr_reference_white,
      ).toBe(300);
      expect(findFrameMetadataForTime(frames, 0.35)).toBeNull();
      expect(
        findFrameMetadataForTime(frames, 0.5)?.agtm?.hdr_reference_white,
      ).toBe(500);
      expect(findFrameMetadataForTime(frames, 0.51)).toBeNull();
    });

    it('does not carry over previous AGTM metadata on missing MP4 frames', async () => {
      const response = await fetch('/data/lego_hlg.mp4');
      expect(response.ok).toBeTrue();
      const parsed = parseMp4(await response.arrayBuffer());
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      const videoTrack = getFirstVideoTrack(parsed.tracks);
      expect(videoTrack).toBeDefined();
      if (!videoTrack) return;

      const samples = videoTrack.samplesSortedByPresentationTime;
      expect(samples.length).toBeGreaterThan(4);

      const lastSample = samples[samples.length - 1];
      parsed.hdrMetadata[videoTrack.id]['AGTM'] = {
        name: 'AGTM',
        source: 'bitstream (metadata OBU)',
        sourceTrackId: videoTrack.id,
        frames: [
          {
            presentationTimeSec: samples[0].presentationTimeSec,
            presentationDurationSec: samples[0].presentationDurationSec,
            agtm: makeAgtm(100),
          },
          // Frame 1 intentionally missing.
          {
            presentationTimeSec: samples[2].presentationTimeSec,
            presentationDurationSec: samples[2].presentationDurationSec,
            agtm: makeAgtm(300),
          },
          {
            presentationTimeSec: lastSample.presentationTimeSec,
            presentationDurationSec: lastSample.presentationDurationSec,
            agtm: makeAgtm(400),
          },
        ],
      };

      const frame0Meta = getAgtmMetadata(
        parsed,
        samples[0].presentationTimeSec,
      );
      expect(typeof frame0Meta).not.toBe('string');
      expect((frame0Meta as AgtmMetadata).hdr_reference_white).toBe(100);

      // Mid-frame timestamp still snaps to frame 0.
      const frame0MidMeta = getAgtmMetadata(
        parsed,
        samples[0].presentationTimeSec +
          samples[0].presentationDurationSec * 0.5,
      );
      expect(typeof frame0MidMeta).not.toBe('string');
      expect((frame0MidMeta as AgtmMetadata).hdr_reference_white).toBe(100);

      // Missing frame 1 must not reuse frame 0 metadata.
      const frame1Meta = getAgtmMetadata(
        parsed,
        samples[1].presentationTimeSec,
      );
      expect(typeof frame1Meta).toBe('string');

      const frame2Meta = getAgtmMetadata(
        parsed,
        samples[2].presentationTimeSec,
      );
      expect(typeof frame2Meta).not.toBe('string');
      expect((frame2Meta as AgtmMetadata).hdr_reference_white).toBe(300);

      // Missing frame 3 must not reuse frame 2 metadata.
      const frame3Meta = getAgtmMetadata(
        parsed,
        samples[3].presentationTimeSec,
      );
      expect(typeof frame3Meta).toBe('string');

      // End-of-video timestamp snaps to the final video frame.
      const endOfVideoMeta = getAgtmMetadata(
        parsed,
        lastSample.presentationTimeSec + lastSample.presentationDurationSec,
      );
      expect(typeof endOfVideoMeta).not.toBe('string');
      expect((endOfVideoMeta as AgtmMetadata).hdr_reference_white).toBe(400);

      const info = getMediaInfoString({
        imageBitmap: {} as ImageBitmap,
        type: 'video',
        imageBitmapSource: {} as HTMLVideoElement,
        metadata: null,
        arrayBuffer: null,
        parsedMedia: parsed,
      });
      expect(info).toContain(
        `[${samples.length - 3} frame(s) missing metadata, clamped]`,
      );
    });

    it('populates WebM frame durations and rejects missing frames', async () => {
      const response = await fetch('/data/motion_floor_to_sky_vp9_hdr10p.webm');
      expect(response.ok).toBeTrue();
      const parsed = parseWebm(await response.arrayBuffer());
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      const videoTrack = getFirstVideoTrack(parsed.tracks);
      expect(videoTrack).toBeDefined();
      if (!videoTrack) return;

      const hdr10p = parsed.hdrMetadata[videoTrack.id]['HDR10+'];
      expect(hdr10p.frames.length).toBeGreaterThan(2);
      for (const frame of hdr10p.frames) {
        expect(frame.presentationDurationSec).toBeGreaterThan(0);
      }

      // Drop frame 1 metadata to verify no carry-over from frame 0.
      const samples = videoTrack.samplesSortedByPresentationTime;
      hdr10p.frames.splice(1, 1);

      expect(
        typeof getSmpte209440Metadata(parsed, samples[0].presentationTimeSec),
      ).not.toBe('string');
      expect(
        typeof getSmpte209440Metadata(parsed, samples[1].presentationTimeSec),
      ).toBe('string');
      expect(
        typeof getSmpte209440Metadata(parsed, samples[2].presentationTimeSec),
      ).not.toBe('string');
    });

    it('skips empty mebx it35 sub-box payloads and ignores malformed sub-box headers', () => {
      const makeMebxSubBox = (
        size: number,
        type: string,
        payload: Uint8Array,
      ): Uint8Array => {
        const bytes = new Uint8Array(8 + payload.length);
        const view = new DataView(bytes.buffer);
        view.setUint32(0, size);
        for (let i = 0; i < 4; i++) {
          view.setUint8(4 + i, type.charCodeAt(i));
        }
        bytes.set(payload, 8);
        return bytes;
      };

      const agtmPayload = makeAgtmPayload(makeAgtm(250));
      const validSample = makeMebxSubBox(
        8 + agtmPayload.length,
        'k001',
        agtmPayload,
      );
      const emptyPayloadSample = makeMebxSubBox(8, 'k001', new Uint8Array(0));
      // Malformed sub-box whose declared size is smaller than the 8-byte header.
      const malformedSample = makeMebxSubBox(4, 'k001', new Uint8Array(0));

      const mdatData = new Uint8Array(
        validSample.length + emptyPayloadSample.length + malformedSample.length,
      );
      mdatData.set(validSample, 0);
      mdatData.set(emptyPayloadSample, validSample.length);
      mdatData.set(
        malformedSample,
        validSample.length + emptyPayloadSample.length,
      );

      const moov = new MoovBox('moov');
      const trak = new TrakBox('trak');
      const tkhd = new TkhdBox('tkhd');
      tkhd.trackId = 1;
      const mdia = new MdiaBox('mdia');
      const mdhd = new MdhdBox('mdhd');
      mdhd.timescale = 30;
      const hdlr = new HdlrBox('hdlr');
      hdlr.handlerType = 'meta';
      const minf = new MinfBox('minf');
      const stbl = new StblBox('stbl');
      const stsd = new StsdBox('stsd');
      const mebx = new SampleEntryBox('mebx');
      mebx.dataReferenceIndex = 1;
      const keys = new KeysBox('keys');
      const localKey = new ContainerBox('k001');
      const keyd = new KeydBox('keyd');
      keyd.keyNamespace = 'me4c';
      keyd.keyValue = 'it35';
      const setu = new It35PayloadBox('setu');
      setu.t35Identifier = new Uint8Array([0xb5, 0x00, 0x90, 0x00, 0x01]);
      localKey.children.push(keyd, setu);
      keys.children.push(localKey);
      mebx.children.push(keys);
      stsd.children.push(mebx);

      const stts = new SttsBox('stts');
      stts.entries = [{sampleCount: 3, sampleDelta: 1}];
      const stsc = new StscBox('stsc');
      stsc.entries = [
        {firstChunk: 1, samplesPerChunk: 3, sampleDescriptionIndex: 1},
      ];
      const stsz = new StszBox('stsz');
      stsz.sampleCount = 3;
      stsz.sampleSizes = [
        validSample.length,
        emptyPayloadSample.length,
        malformedSample.length,
      ];
      const stco = new StcoBox('stco');
      stco.chunkOffsets = [0];

      stbl.children.push(stsd, stts, stsc, stsz, stco);
      minf.children.push(stbl);
      mdia.children.push(mdhd, hdlr, minf);
      trak.children.push(tkhd, mdia);
      moov.children.push(trak);
      moov.updateSize();
      stco.chunkOffsets = [moov.size + 8];
      moov.updateSize();

      const mdat = new MdatBox('mdat');
      mdat.data = mdatData;
      mdat.updateSize();

      const parsed = parseMp4(writeIsobmff([moov, mdat]));
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      const agtmTrack = parsed.hdrMetadata[1]?.['AGTM'];
      expect(agtmTrack).toBeDefined();
      expect(agtmTrack?.frames.length).toBe(1);
      expect(agtmTrack?.frames[0].agtm?.hdr_reference_white).toBe(250);
      expect(agtmTrack?.frames[0].agtm?.parse_errors).toBeUndefined();
    });

    it('assigns positive duration to out-of-order WebM final presentation frame', async () => {
      const response = await fetch('/data/motion_floor_to_sky_vp9_hdr10p.webm');
      expect(response.ok).toBeTrue();
      const elements = parseEbml(await response.arrayBuffer());
      const segment = findEbmlElement(elements, ID_SEGMENT, EbmlMasterElement);
      expect(segment).not.toBeNull();
      if (!segment) return;

      const clusters = segment.children.filter((el): el is EbmlMasterElement =>
        elementIsOfType(el, ID_CLUSTER, EbmlMasterElement),
      );
      expect(clusters.length).toBeGreaterThan(0);
      const lastCluster = clusters[clusters.length - 1];
      const blockGroupIndices: number[] = [];
      for (let i = 0; i < lastCluster.children.length; i++) {
        if (
          elementIsOfType(
            lastCluster.children[i],
            ID_BLOCK_GROUP,
            EbmlMasterElement,
          )
        ) {
          blockGroupIndices.push(i);
        }
      }
      expect(blockGroupIndices.length).toBeGreaterThanOrEqual(2);

      // Swap the final two BlockGroups so the last presentation-order frame
      // precedes the last decode-order frame (simulating B-frame reordering).
      const secondLastIdx = blockGroupIndices[blockGroupIndices.length - 2];
      const lastIdx = blockGroupIndices[blockGroupIndices.length - 1];
      const tmp = lastCluster.children[secondLastIdx];
      lastCluster.children[secondLastIdx] = lastCluster.children[lastIdx];
      lastCluster.children[lastIdx] = tmp;

      const parsed = parseWebm(writeEbml(elements));
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      const videoTrack = getFirstVideoTrack(parsed.tracks);
      expect(videoTrack).toBeDefined();
      if (!videoTrack) return;

      const hdr10p = parsed.hdrMetadata[videoTrack.id]['HDR10+'];
      const lastFrame = hdr10p.frames[hdr10p.frames.length - 1];
      expect(lastFrame.presentationDurationSec).toBeGreaterThan(0);
      expect(
        findFrameMetadataForTime(
          hdr10p.frames,
          lastFrame.presentationTimeSec +
            (lastFrame.presentationDurationSec ?? 0) * 0.5,
        ),
      ).toBe(lastFrame);
    });
  });
});
