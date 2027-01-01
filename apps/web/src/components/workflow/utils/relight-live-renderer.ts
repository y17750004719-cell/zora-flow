// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import {
  type LightPosition3D,
  type LightingSettings,
  brightnessToIntensity,
  kelvinToHex,
} from "./relight-math";

/** 低分辨率几何边长。和参考预览一样，先在小图上估法线，再上采样到预览尺寸。 */
export const RELIGHT_GEOM_LONG_EDGE = 160;

export interface RelightGeometry {
  width: number;
  height: number;
  /** RGBA8：nx、ny 编码到 0..1，b = 近远度，a = 原图明暗 */
  packed: Uint8Array;
  shadeMean: number;
  bgNear: number;
  delight: number;
}

function boxBlur(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const horizontal = new Float32Array(src.length);
  const vertical = new Float32Array(src.length);
  const prefix = new Float32Array(Math.max(width, height) + 1);

  for (let y = 0; y < height; y += 1) {
    prefix[0] = 0;
    const row = y * width;
    for (let x = 0; x < width; x += 1)
      prefix[x + 1] = (prefix[x] ?? 0) + (src[row + x] ?? 0);
    for (let x = 0; x < width; x += 1) {
      const left = Math.max(0, x - r);
      const right = Math.min(width - 1, x + r);
      horizontal[row + x] =
        ((prefix[right + 1] ?? 0) - (prefix[left] ?? 0)) / (right - left + 1);
    }
  }

  for (let x = 0; x < width; x += 1) {
    prefix[0] = 0;
    for (let y = 0; y < height; y += 1)
      prefix[y + 1] = (prefix[y] ?? 0) + (horizontal[y * width + x] ?? 0);
    for (let y = 0; y < height; y += 1) {
      const top = Math.max(0, y - r);
      const bottom = Math.min(height - 1, y + r);
      vertical[y * width + x] =
        ((prefix[bottom + 1] ?? 0) - (prefix[top] ?? 0)) / (bottom - top + 1);
    }
  }

  return vertical;
}

function blur(
  src: Float32Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  const radius = Math.max(1, sigma);
  let current = src;
  for (let pass = 0; pass < 3; pass += 1)
    current = boxBlur(current, width, height, radius);
  return current;
}

function slope(
  left: number,
  center: number,
  right: number,
  epsilon: number,
): number {
  const before = center - left;
  const after = right - center;
  if (Math.abs(before - after) < epsilon) return (before + after) * 0.5;
  return Math.abs(before) < Math.abs(after) ? before : after;
}

/**
 * 没有深度模型时的几何：亮度归一化加径向暗角，当成朝向镜头的凸面。
 * 拖动光源时只重绘这一份几何，不重新分析图片。
 */
export function buildHeuristicGeometry(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): RelightGeometry {
  const count = width * height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    pixels.length !== count * 4
  ) {
    throw new Error("打光预览像素尺寸无效。");
  }
  const luma = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const red = (pixels[i * 4] ?? 0) / 255;
    const green = (pixels[i * 4 + 1] ?? 0) / 255;
    const blue = (pixels[i * 4 + 2] ?? 0) / 255;
    luma[i] =
      0.2126 * red * red + 0.7152 * green * green + 0.0722 * blue * blue;
  }

  const longEdge = Math.max(width, height, 1);
  const fine = blur(luma, width, height, longEdge * 0.03);
  const shade = blur(luma, width, height, longEdge * 0.12);

  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < fine.length; i += 1) {
    low = Math.min(low, fine[i] ?? 0);
    high = Math.max(high, fine[i] ?? 0);
  }
  const span = Math.max(1e-4, high - low);
  const near = new Float32Array(count);
  const xDenom = Math.max(1, width - 1);
  const yDenom = Math.max(1, height - 1);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const nx = (x / xDenom - 0.5) / 0.55;
      const ny = (y / yDenom - 0.45) / 0.6;
      const vignette = Math.exp(-(nx * nx + ny * ny));
      const index = y * width + x;
      near[index] =
        0.15 * (((fine[index] ?? 0) - low) / span) + 0.85 * vignette;
    }
  }

  const strength = 0.6;
  const epsilon = 2.5 / Math.max(1, width);
  const slopeLimit = 2.2;
  const packed = new Uint8Array(count * 4);
  let shadeMax = 1e-6;
  let shadeSum = 0;
  for (let i = 0; i < count; i += 1)
    shadeMax = Math.max(shadeMax, shade[i] ?? 0);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const center = near[index] ?? 0;
      const gx = slope(
        near[y * width + Math.max(0, x - 1)] ?? center,
        center,
        near[y * width + Math.min(width - 1, x + 1)] ?? center,
        epsilon,
      );
      const gy = slope(
        near[Math.max(0, y - 1) * width + x] ?? center,
        center,
        near[Math.min(height - 1, y + 1) * width + x] ?? center,
        epsilon,
      );
      let dx = -gx * strength * width;
      let dy = gy * strength * width;
      const slopeLength = Math.hypot(dx, dy);
      if (slopeLength > slopeLimit) {
        dx *= slopeLimit / slopeLength;
        dy *= slopeLimit / slopeLength;
      }
      const length = Math.hypot(dx, dy, 1);
      const normalX = dx / length;
      const normalY = dy / length;
      const normalZ = Math.max(0, 1 / length);
      const unit = Math.hypot(normalX, normalY, normalZ) || 1;
      const shading = Math.max(0, Math.min(1, (shade[index] ?? 0) / shadeMax));
      shadeSum += shading;
      const offset = index * 4;
      packed[offset] = Math.round(((normalX / unit) * 0.5 + 0.5) * 255);
      packed[offset + 1] = Math.round(((normalY / unit) * 0.5 + 0.5) * 255);
      packed[offset + 2] = Math.round(Math.max(0, Math.min(1, center)) * 255);
      packed[offset + 3] = Math.round(shading * 255);
    }
  }

  const histogram = new Uint32Array(256);
  for (let i = 0; i < count; i += 1) {
    const depth = packed[i * 4 + 2] ?? 0;
    histogram[depth] = (histogram[depth] ?? 0) + 1;
  }
  const cutoff = count * 0.2;
  let seen = 0;
  let bucket = 0;
  for (let i = 0; i < 256; i += 1) {
    seen += histogram[i] ?? 0;
    if (seen >= cutoff) {
      bucket = i;
      break;
    }
  }

  return {
    width,
    height,
    packed,
    shadeMean: Math.max(0.05, shadeSum / count),
    bgNear: bucket / 255,
    delight: 0.3,
  };
}

export interface RelightLightUniforms {
  lightDir: [number, number, number];
  lightColor: [number, number, number];
  key: number;
  fillDir: [number, number, number];
  fillColor: [number, number, number];
  fill: number;
  ambient: number;
  wrap: number;
  specular: number;
  shadowStrength: number;
  rim: number;
  rimColor: [number, number, number];
  rimDir: [number, number];
  rimOmni: number;
}

function lightDirection(light: LightPosition3D): [number, number, number] {
  const length = Math.hypot(light.x, light.y, light.z) || 1;
  return [light.x / length, -light.y / length, light.z / length];
}

export function resolveRelightLightUniforms(
  settings: LightingSettings,
): RelightLightUniforms {
  const hex = kelvinToHex(settings.temperature);
  const linear = (start: number) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const rim = lightDirection(settings.rim);
  const planar = Math.hypot(rim[0], rim[1]);
  const hard = settings.hardness === "hard";
  return {
    lightDir: lightDirection(settings.main),
    lightColor: [linear(1), linear(3), linear(5)],
    key: 0.45 + brightnessToIntensity(settings.brightness) * 0.9,
    fillDir: [0, 0, 1],
    fillColor: [1, 1, 1],
    fill: 0,
    ambient: 0.32,
    wrap: hard ? 0.08 : 0.25,
    specular: hard ? 0.2 : 0.12,
    shadowStrength: hard ? 0.95 : 0.85,
    rim: settings.rimEnabled ? 0.54 : 0,
    rimColor: [0.92, 0.92, 0.92],
    rimDir: planar > 0.001 ? [rim[0] / planar, rim[1] / planar] : [0, 1],
    rimOmni: 1 - Math.min(1, planar * 1.4),
  };
}

export function renderFallback2D(
  canvas: HTMLCanvasElement,
  image: ImageBitmap,
  settings: LightingSettings,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器无法绘制打光预览。");
  const { width, height } = image;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const [dx, dy, dz] = lightDirection(settings.main);
  const size = Math.max(width, height);
  const x = width * (0.5 + dx * 0.46);
  const y = height * (0.5 - dy * 0.46);
  const radius = size * (settings.hardness === "hard" ? 0.55 : 0.9);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "source-atop";
  const key = ctx.createRadialGradient(x, y, 0, x, y, radius);
  key.addColorStop(
    0,
    `${kelvinToHex(settings.temperature)}${settings.brightness >= 100 ? "9a" : settings.brightness >= 50 ? "58" : "20"}`,
  );
  key.addColorStop(1, dz < -0.5 ? "#00000094" : "#00000046");
  ctx.fillStyle = key;
  ctx.fillRect(0, 0, width, height);
  if (settings.rimEnabled) {
    const [rx, ry] = lightDirection(settings.rim);
    const edge = ctx.createRadialGradient(
      width * (0.5 + rx * 0.3),
      height * (0.5 - ry * 0.3),
      size * 0.25,
      width * (0.5 + rx * 0.3),
      height * (0.5 - ry * 0.3),
      size * 0.6,
    );
    edge.addColorStop(0, "#ffffff00");
    edge.addColorStop(1, "#ffffff60");
    ctx.fillStyle = edge;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}

const VERT = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const PREPARE = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outGeom;
uniform sampler2D uImage;
uniform sampler2D uGeomLow;
uniform vec2 uGeomSize;
uniform float uGuideLod;
uniform float uRangeSigma;

void main() {
  vec3 ref = texture(uImage, vUv).rgb;
  vec2 g = vUv * uGeomSize - 0.5;
  vec2 base = floor(g);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int j = -1; j <= 2; j++) {
    for (int i = -1; i <= 2; i++) {
      vec2 cell = base + vec2(float(i), float(j));
      vec2 t = (cell + 0.5) / uGeomSize;
      vec2 dp = g - cell;
      float ws = exp(-dot(dp, dp) / 1.28);
      vec3 c = textureLod(uImage, t, uGuideLod).rgb - ref;
      float wr = exp(-dot(c, c) / (2.0 * uRangeSigma * uRangeSigma));
      float w = ws * wr + 1e-4 * ws;
      acc += texture(uGeomLow, t) * w;
      wsum += w;
    }
  }
  vec4 geo = acc / max(wsum, 1e-4);
  vec2 nxy = geo.xy * 2.0 - 1.0;
  float nz = sqrt(max(0.0, 1.0 - dot(nxy, nxy)));
  vec3 n = normalize(vec3(nxy, nz));
  outGeom = vec4(n.xy * 0.5 + 0.5, clamp(geo.zw, 0.0, 1.0));
}
`;

const RELIGHT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uImage;
uniform sampler2D uGeom;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform float uKey;
uniform vec3 uFillDir;
uniform vec3 uFillColor;
uniform float uFill;
uniform float uAmbient;
uniform float uWrap;
uniform float uSpecular;
uniform float uDelight;
uniform float uShadeMean;
uniform int uShadowSteps;
uniform float uShadowStrength;
uniform float uDepthScale;
uniform float uMarchLength;
uniform float uAspect;
uniform float uRim;
uniform vec3 uRimColor;
uniform vec2 uRimDir;
uniform float uRimOmni;
uniform float uBgNear;

vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 toSrgb(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 softClip(vec3 c) {
  const float knee = 0.8;
  vec3 over = max(c - knee, 0.0);
  return min(c, vec3(knee)) + (1.0 - knee) * (1.0 - exp(-over / (1.0 - knee)));
}
float heightAt(vec2 uv) {
  return texture(uGeom, uv).z * uDepthScale;
}
float softShadow(vec2 uv, float h0, vec3 L) {
  float planar = length(L.xy);
  if (uShadowSteps <= 0 || planar < 0.02 || L.z < 0.0) return 1.0;
  vec2 dir = L.xy / planar;
  float stepLen = uMarchLength / float(uShadowSteps);
  vec2 stepUv = dir * vec2(1.0, uAspect) * stepLen;
  float slope = L.z / planar;
  float res = 1.0;
  for (int i = 1; i <= 40; i++) {
    if (i > uShadowSteps) break;
    float t = float(i) * stepLen;
    vec2 p = uv + stepUv * float(i);
    if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) break;
    float gap = h0 + t * slope + 0.004 - heightAt(p);
    res = min(res, clamp(10.0 * gap / t, 0.0, 1.0));
    if (res <= 0.0) break;
  }
  return res * res * (3.0 - 2.0 * res);
}
float silhouette(vec2 uv) {
  float s = 0.0;
  for (int r = 0; r < 3; r++) {
    float radius = 0.005 * float(1 << r);
    float weight = 1.0 - 0.3 * float(r);
    for (int k = 0; k < 8; k++) {
      float a = float(k) * 0.7853982;
      vec2 d = vec2(cos(a), sin(a));
      float other = texture(uGeom, uv + d * vec2(1.0, uAspect) * radius).z;
      float bg = 1.0 - smoothstep(uBgNear + 0.02, uBgNear + 0.1, other);
      float w = mix(max(dot(d, uRimDir), 0.0), 1.0, uRimOmni);
      s = max(s, bg * w * weight);
    }
  }
  return s;
}
void main() {
  vec4 srcTexel = texture(uImage, vUv);
  vec4 g = texture(uGeom, vUv);
  vec2 nxy = g.xy * 2.0 - 1.0;
  vec3 n = normalize(vec3(nxy, sqrt(max(0.0, 1.0 - dot(nxy, nxy)))));
  float near = g.z;
  float shade = g.w;
  float fg = smoothstep(uBgNear, uBgNear + 0.12, near);
  n = normalize(mix(vec3(0.0, 0.0, 1.0), n, 0.3 + 0.7 * fg));
  vec3 src = toLinear(srcTexel.rgb);
  float shadeRel = clamp(shade / max(uShadeMean, 1e-3), 0.3, 2.5);
  vec3 albedo = src / mix(1.0, shadeRel, uDelight);
  vec3 L = normalize(uLightDir);
  float ndl = dot(n, L);
  float diffuse = clamp((ndl + uWrap) / (1.0 + uWrap), 0.0, 1.0);
  float shadow = diffuse > 0.0 ? softShadow(vUv, near * uDepthScale, L) : 1.0;
  float lit = diffuse * mix(1.0, shadow, uShadowStrength);
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = uSpecular * pow(max(dot(n, H), 0.0), 32.0) * lit;
  float rim = 0.0;
  if (uRim > 0.0) {
    float fresnel = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.0);
    rim = uRim * silhouette(vUv) * (0.4 + 0.6 * fresnel) * fg;
  }
  float fillLit = 0.0;
  if (uFill > 0.0) {
    vec3 F = normalize(uFillDir);
    fillLit = clamp((dot(n, F) + uWrap) / (1.0 + uWrap), 0.0, 1.0);
  }
  vec3 light = vec3(uAmbient) + uKey * uLightColor * lit + uFill * uFillColor * fillLit;
  float albedoLum = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  spec *= fg * (0.25 + albedoLum);
  vec3 col = albedo * light + uLightColor * spec + uRimColor * rim * (2.0 * albedo + 0.06);
  outColor = vec4(toSrgb(softClip(col)), srcTexel.a);
}
`;

function compile(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("relight: shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "relight: shader compile failed";
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, source: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("relight: program");
  let vertex: WebGLShader | null = null;
  let fragment: WebGLShader | null = null;
  try {
    vertex = compile(gl, gl.VERTEX_SHADER, VERT);
    fragment = compile(gl, gl.FRAGMENT_SHADER, source);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(
        gl.getProgramInfoLog(program) || "relight: program link failed",
      );
    }
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
  }
}

function texture2d(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("relight: texture");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return texture;
}

export class RelightLiveRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly prepareProgram: WebGLProgram;
  private readonly relightProgram: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly imageTex: WebGLTexture;
  private readonly geomLowTex: WebGLTexture;
  private geomTex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private preparedSize = { width: 0, height: 0 };
  private prepared = false;
  private directLow = false;
  private geometry: RelightGeometry | null = null;
  private imageSize = { width: 1, height: 1 };
  private guideLod = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) throw new Error("relight: WebGL2 unavailable");
    this.gl = gl;
    let prepare: WebGLProgram | undefined;
    let relight: WebGLProgram | undefined;
    let vao: WebGLVertexArrayObject | null = null;
    let image: WebGLTexture | undefined;
    try {
      this.prepareProgram = prepare = link(gl, PREPARE);
      this.relightProgram = relight = link(gl, RELIGHT);
      vao = gl.createVertexArray();
      if (!vao) throw new Error("relight: vao");
      this.vao = vao;
      this.imageTex = image = texture2d(gl);
      this.geomLowTex = texture2d(gl);
    } catch (error) {
      gl.deleteTexture(image ?? null);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(relight ?? null);
      gl.deleteProgram(prepare ?? null);
      throw error;
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }

  setSource(bitmap: ImageBitmap, geometry: RelightGeometry): void {
    const gl = this.gl;
    this.geometry = geometry;
    this.imageSize = { width: bitmap.width || 1, height: bitmap.height || 1 };
    // ImageBitmap 上传会忽略 UNPACK_FLIP_Y，预览会上下颠倒。先画到 canvas 再上传，翻转才生效。
    const image = document.createElement("canvas");
    image.width = this.imageSize.width;
    image.height = this.imageSize.height;
    try {
      const ctx = image.getContext("2d");
      if (!ctx) throw new Error("relight: 2d");
      ctx.drawImage(bitmap, 0, 0);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        image,
      );
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.bindTexture(gl.TEXTURE_2D, this.geomLowTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        geometry.width,
        geometry.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        geometry.packed,
      );
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      image.width = image.height = 1;
    }
    this.guideLod = Math.max(
      0,
      Math.log2(
        Math.max(bitmap.width, bitmap.height) /
          Math.max(geometry.width, geometry.height),
      ),
    );
    this.prepared = false;
  }

  render(
    width: number,
    height: number,
    lights: RelightLightUniforms,
    quality: "interactive" | "final",
  ): void {
    const geometry = this.geometry;
    if (!geometry || width < 2 || height < 2) return;
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.prepared = false;
    }
    if (
      this.preparedSize.width !== width ||
      this.preparedSize.height !== height
    ) {
      this.allocateTarget(width, height);
      this.prepared = false;
    }
    if (!this.prepared) this.prepare(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.relightProgram);
    const loc = (name: string) =>
      gl.getUniformLocation(this.relightProgram, name);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.uniform1i(loc("uImage"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(
      gl.TEXTURE_2D,
      this.directLow ? this.geomLowTex : this.geomTex,
    );
    gl.uniform1i(loc("uGeom"), 1);
    gl.uniform3f(
      loc("uLightDir"),
      lights.lightDir[0],
      lights.lightDir[1],
      lights.lightDir[2],
    );
    gl.uniform3f(
      loc("uLightColor"),
      lights.lightColor[0],
      lights.lightColor[1],
      lights.lightColor[2],
    );
    gl.uniform1f(loc("uKey"), lights.key);
    gl.uniform3f(
      loc("uFillDir"),
      lights.fillDir[0],
      lights.fillDir[1],
      lights.fillDir[2],
    );
    gl.uniform3f(
      loc("uFillColor"),
      lights.fillColor[0],
      lights.fillColor[1],
      lights.fillColor[2],
    );
    gl.uniform1f(loc("uFill"), lights.fill);
    gl.uniform1f(loc("uAmbient"), lights.ambient);
    gl.uniform1f(loc("uWrap"), lights.wrap);
    gl.uniform1f(loc("uSpecular"), lights.specular);
    gl.uniform1f(loc("uDelight"), geometry.delight);
    gl.uniform1f(loc("uShadeMean"), geometry.shadeMean);
    gl.uniform1i(loc("uShadowSteps"), quality === "final" ? 28 : 10);
    gl.uniform1f(loc("uShadowStrength"), lights.shadowStrength);
    gl.uniform1f(loc("uDepthScale"), 0.18);
    gl.uniform1f(loc("uMarchLength"), 0.3);
    gl.uniform1f(loc("uAspect"), this.imageSize.width / this.imageSize.height);
    gl.uniform1f(loc("uRim"), lights.rim);
    gl.uniform3f(
      loc("uRimColor"),
      lights.rimColor[0],
      lights.rimColor[1],
      lights.rimColor[2],
    );
    gl.uniform2f(loc("uRimDir"), lights.rimDir[0], lights.rimDir[1]);
    gl.uniform1f(loc("uRimOmni"), lights.rimOmni);
    gl.uniform1f(loc("uBgNear"), geometry.bgNear);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.imageTex);
    gl.deleteTexture(this.geomLowTex);
    if (this.geomTex) gl.deleteTexture(this.geomTex);
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    gl.deleteProgram(this.prepareProgram);
    gl.deleteProgram(this.relightProgram);
    gl.deleteVertexArray(this.vao);
    this.geometry = null;
  }

  private allocateTarget(width: number, height: number): void {
    const gl = this.gl;
    if (!this.geomTex) this.geomTex = texture2d(gl);
    if (!this.fbo) {
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error("relight: framebuffer");
      this.fbo = fbo;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.geomTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.geomTex,
      0,
    );
    this.preparedSize = { width, height };
  }

  private prepare(width: number, height: number): void {
    const geometry = this.geometry;
    if (!geometry || !this.fbo) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.directLow = true;
      this.prepared = true;
      return;
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.prepareProgram);
    const loc = (name: string) =>
      gl.getUniformLocation(this.prepareProgram, name);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.uniform1i(loc("uImage"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.geomLowTex);
    gl.uniform1i(loc("uGeomLow"), 1);
    gl.uniform2f(loc("uGeomSize"), geometry.width, geometry.height);
    gl.uniform1f(loc("uGuideLod"), this.guideLod);
    gl.uniform1f(loc("uRangeSigma"), 0.1);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.directLow = false;
    this.prepared = true;
  }
}
