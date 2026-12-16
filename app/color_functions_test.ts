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

import {
  kColorFunctionGlsl,
  PRIMARIES_P3,
  PRIMARIES_REC2020,
  TRANSFER_SRGB,
} from './color_helpers/color_functions';

interface EvalOptions {
  rgb: [number, number, number];
  texturePrimaries?: number;
  framebufferPrimaries?: number;
  framebufferTransfer?: number;
  targetLog2Headroom?: number;
  linearScale?: number;
  showClamped?: boolean;
  showHdr?: boolean;
}

const VERTEX_SHADER = `#version 300 es
  in vec2 position;
  void main() {
    gl_Position = vec4(position, 0.0, 1.0);
  }`;

const FRAGMENT_SHADER = `#version 300 es
  precision highp float;
  uniform vec3 u_rgb;
  uniform int u_texture_primaries;
  uniform int u_framebuffer_primaries;
  uniform int u_framebuffer_trfn;
  uniform float u_target_log2_headroom;
  uniform float u_linear_scale;
  uniform bool u_show_clamped;
  uniform bool u_show_hdr;
  out vec4 fragColor;
  ${kColorFunctionGlsl}
  void main() {
    fragColor = vec4(
      ToDisplayWithClamping(
        u_rgb,
        u_texture_primaries,
        u_framebuffer_primaries,
        u_framebuffer_trfn,
        u_target_log2_headroom,
        u_linear_scale,
        u_show_clamped,
        u_show_hdr
      ),
      1.0
    );
  }`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Failed to create shader');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed: ${log}`);
  }
  return shader;
}

describe('ToDisplayWithClamping', () => {
  let gl: WebGL2RenderingContext;
  let program: WebGLProgram;
  let vertexBuffer: WebGLBuffer;
  let framebuffer: WebGLFramebuffer;
  let targetTexture: WebGLTexture;

  beforeAll(() => {
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext('webgl2');
    if (!context) {
      throw new Error('Failed to create WebGL2 context');
    }
    if (!context.getExtension('EXT_color_buffer_float')) {
      throw new Error('EXT_color_buffer_float is not supported');
    }
    gl = context;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const linked = gl.createProgram();
    if (!linked) {
      throw new Error('Failed to create WebGL program');
    }
    gl.attachShader(linked, vs);
    gl.attachShader(linked, fs);
    gl.linkProgram(linked);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(linked) ?? 'Program link failed');
    }
    program = linked;

    const buffer = gl.createBuffer();
    if (!buffer) {
      throw new Error('Failed to create vertex buffer');
    }
    vertexBuffer = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );

    const texture = gl.createTexture();
    if (!texture) {
      throw new Error('Failed to create render target texture');
    }
    targetTexture = texture;
    gl.bindTexture(gl.TEXTURE_2D, targetTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      1,
      1,
      0,
      gl.RGBA,
      gl.FLOAT,
      null,
    );

    const fb = gl.createFramebuffer();
    if (!fb) {
      throw new Error('Failed to create framebuffer');
    }
    framebuffer = fb;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      targetTexture,
      0,
    );
    gl.viewport(0, 0, 1, 1);
  });

  afterAll(() => {
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(targetTexture);
    gl.deleteBuffer(vertexBuffer);
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  });

  function evaluate(options: EvalOptions): [number, number, number] {
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    const positionLoc = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(positionLoc);
    gl.vertexAttribPointer(positionLoc, 2, gl.FLOAT, false, 0, 0);

    gl.uniform3f(
      gl.getUniformLocation(program, 'u_rgb'),
      options.rgb[0],
      options.rgb[1],
      options.rgb[2],
    );
    gl.uniform1i(
      gl.getUniformLocation(program, 'u_texture_primaries'),
      options.texturePrimaries ?? PRIMARIES_P3,
    );
    gl.uniform1i(
      gl.getUniformLocation(program, 'u_framebuffer_primaries'),
      options.framebufferPrimaries ?? PRIMARIES_P3,
    );
    gl.uniform1i(
      gl.getUniformLocation(program, 'u_framebuffer_trfn'),
      options.framebufferTransfer ?? TRANSFER_SRGB,
    );
    gl.uniform1f(
      gl.getUniformLocation(program, 'u_target_log2_headroom'),
      options.targetLog2Headroom ?? 1.0,
    );
    gl.uniform1f(
      gl.getUniformLocation(program, 'u_linear_scale'),
      options.linearScale ?? 1.0,
    );
    gl.uniform1i(
      gl.getUniformLocation(program, 'u_show_clamped'),
      options.showClamped ? 1 : 0,
    );
    gl.uniform1i(
      gl.getUniformLocation(program, 'u_show_hdr'),
      options.showHdr ? 1 : 0,
    );

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const out = new Float32Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, out);
    return [out[0], out[1], out[2]];
  }

  function expectColorCloseTo(
    actual: [number, number, number],
    expected: [number, number, number],
  ) {
    expect(actual[0]).toBeCloseTo(expected[0], 3);
    expect(actual[1]).toBeCloseTo(expected[1], 3);
    expect(actual[2]).toBeCloseTo(expected[2], 3);
  }

  it('leaves HDR pixels unhighlighted when show_hdr is false', () => {
    const out = evaluate({
      rgb: [2.0, 0.5, 0.2],
      targetLog2Headroom: 1.0,
      showHdr: false,
    });
    expect(out[0]).toBeGreaterThan(1.0);
    expect(out[1]).toBeLessThan(0.8);
    expect(out[2]).toBeGreaterThan(0.4);
  });

  it('does not highlight SDR pixels or pure SDR white with rounding error', () => {
    expectColorCloseTo(
      evaluate({rgb: [1.0, 1.0, 1.0], showHdr: true}),
      [1.0, 1.0, 1.0],
    );
    expectColorCloseTo(
      evaluate({rgb: [1.0 + 1e-5, 1.0, 1.0], showHdr: true}),
      [1.0, 1.0, 1.0],
    );
    expectColorCloseTo(
      evaluate({
        rgb: [1.0, 1.0, 1.0],
        texturePrimaries: PRIMARIES_REC2020,
        framebufferPrimaries: PRIMARIES_P3,
        showHdr: true,
      }),
      [1.0, 1.0, 1.0],
    );
  });

  it('does not highlight wide-gamut SDR colors that exceed display-P3', () => {
    const out = evaluate({
      rgb: [1.0, 0.0, 0.0],
      texturePrimaries: PRIMARIES_REC2020,
      framebufferPrimaries: PRIMARIES_P3,
      targetLog2Headroom: 1.0,
      showHdr: true,
    });
    expect(out[0]).toBeGreaterThan(1.0);
    expect(out[1]).toBeCloseTo(0.0, 3);
  });

  it('highlights pixels with any channel above SDR white in bright green', () => {
    expectColorCloseTo(
      evaluate({rgb: [1.0002, 0.0, 0.0], showHdr: true}),
      [0.0, 1.0, 0.0],
    );
    expectColorCloseTo(
      evaluate({rgb: [0.0, 1.05, 0.0], showHdr: true}),
      [0.0, 1.0, 0.0],
    );
    expectColorCloseTo(
      evaluate({rgb: [0.0, 0.0, 1.05], showHdr: true}),
      [0.0, 1.0, 0.0],
    );
    expectColorCloseTo(
      evaluate({rgb: [1.5, 1.5, 1.5], linearScale: 0.25, showHdr: true}),
      [0.0, 1.0, 0.0],
    );
    expectColorCloseTo(
      evaluate({
        rgb: [3.0, 3.0, 3.0],
        targetLog2Headroom: 1.0,
        showClamped: false,
        showHdr: true,
      }),
      [0.0, 1.0, 0.0],
    );
  });

  it('gives show_clamped precedence over show_hdr when both are enabled', () => {
    expectColorCloseTo(
      evaluate({
        rgb: [2.5, 0.5, 0.5],
        targetLog2Headroom: 1.0,
        showClamped: true,
        showHdr: true,
      }),
      [1.0, 0.0, 1.0],
    );
    expectColorCloseTo(
      evaluate({
        rgb: [1.8, 0.0, 0.0],
        texturePrimaries: PRIMARIES_REC2020,
        framebufferPrimaries: PRIMARIES_P3,
        targetLog2Headroom: 1.0,
        showClamped: true,
        showHdr: true,
      }),
      [0.0, 1.0, 1.0],
    );
    expectColorCloseTo(
      evaluate({
        rgb: [1.5, 1.0, 1.0],
        targetLog2Headroom: 1.0,
        showClamped: true,
        showHdr: true,
      }),
      [0.0, 1.0, 0.0],
    );
  });
});
