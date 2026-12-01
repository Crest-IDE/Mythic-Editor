/**
 * WGSL Shaders for Mythic Editor's WebGPU Renderer.
 * - Rect Pipeline: selection highlights, active line, cursor, gutter background, indent guides.
 * - Glyph Pipeline: atlas-sampled text & colored emojis with sub-pixel positioning.
 */

export const UNIFORM_STRUCT_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewportWidth: f32,
  viewportHeight: f32,
  scrollX: f32,
  scrollY: f32,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
`;

export const RECT_SHADER_WGSL = /* wgsl */ `
${UNIFORM_STRUCT_WGSL}

struct RectInstance {
  @location(0) rect: vec4<f32>,   // x, y, w, h (CSS px)
  @location(1) color: u32,        // packed 0xAABBGGRR
};

struct RectVSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec4<f32>,
};

const QUAD = array<vec2<f32>, 6>(
  vec2<f32>(0.0, 0.0),
  vec2<f32>(1.0, 0.0),
  vec2<f32>(0.0, 1.0),
  vec2<f32>(0.0, 1.0),
  vec2<f32>(1.0, 0.0),
  vec2<f32>(1.0, 1.0)
);

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  inst: RectInstance
) -> RectVSOut {
  let corner = QUAD[vid];
  let px = inst.rect.xy + corner * inst.rect.zw - vec2<f32>(frame.scrollX, frame.scrollY);
  let ndcX = (px.x / frame.viewportWidth) * 2.0 - 1.0;
  let ndcY = 1.0 - (px.y / frame.viewportHeight) * 2.0;

  var out: RectVSOut;
  out.pos = vec4<f32>(ndcX, ndcY, 0.0, 1.0);
  out.color = unpack4x8unorm(inst.color);
  return out;
}

@fragment
fn fs_main(in: RectVSOut) -> @location(0) vec4<f32> {
  return in.color;
}
`;

export const GLYPH_SHADER_WGSL = /* wgsl */ `
${UNIFORM_STRUCT_WGSL}

@group(0) @binding(1) var atlasTex: texture_2d<f32>;
@group(0) @binding(2) var atlasSampler: sampler;

struct GlyphInstance {
  @location(0) rect: vec4<f32>,   // x, y, w, h (CSS px)
  @location(1) uv: vec4<f32>,     // u0, v0, u1, v1 (normalized 0..1)
  @location(2) color: u32,        // packed 0xAABBGGRR
  @location(3) flags: u32,        // bit 0: 1 = colored emoji, 0 = tinted glyph
};

struct GlyphVSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
  @location(2) @interpolate(flat) colored: u32,
};

const QUAD = array<vec2<f32>, 6>(
  vec2<f32>(0.0, 0.0),
  vec2<f32>(1.0, 0.0),
  vec2<f32>(0.0, 1.0),
  vec2<f32>(0.0, 1.0),
  vec2<f32>(1.0, 0.0),
  vec2<f32>(1.0, 1.0)
);

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  inst: GlyphInstance
) -> GlyphVSOut {
  let corner = QUAD[vid];
  let px = inst.rect.xy + corner * inst.rect.zw - vec2<f32>(frame.scrollX, frame.scrollY);
  let ndcX = (px.x / frame.viewportWidth) * 2.0 - 1.0;
  let ndcY = 1.0 - (px.y / frame.viewportHeight) * 2.0;

  var out: GlyphVSOut;
  out.pos = vec4<f32>(ndcX, ndcY, 0.0, 1.0);
  out.uv = mix(inst.uv.xy, inst.uv.zw, corner);
  out.color = unpack4x8unorm(inst.color);
  out.colored = inst.flags & 1u;
  return out;
}

@fragment
fn fs_main(in: GlyphVSOut) -> @location(0) vec4<f32> {
  let texel = textureSample(atlasTex, atlasSampler, in.uv);
  if (in.colored == 1u) {
    return texel;
  }
  return vec4<f32>(in.color.rgb, in.color.a * texel.a);
}
`;
