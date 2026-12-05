/**
 * GLSL ES 3.00 Shaders for Mythic Editor's WebGL2 Renderer.
 * - Rect Program: selection highlights, active line, cursor, gutter background, indent guides.
 * - Glyph Program: atlas-sampled text & colored emojis with sub-pixel positioning.
 */

export const RECT_VERTEX_SHADER = /* glsl */ `#version 300 es
precision highp float;

uniform vec4 u_frame; // viewportWidth, viewportHeight, scrollX, scrollY

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_rect;   // x, y, w, h (CSS px)
layout(location = 2) in vec4 a_color;  // normalized RGBA

out vec4 v_color;

void main() {
  vec2 px = a_rect.xy + a_corner * a_rect.zw - u_frame.zw;
  float ndcX = (px.x / u_frame.x) * 2.0 - 1.0;
  float ndcY = 1.0 - (px.y / u_frame.y) * 2.0;
  gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
  v_color = a_color;
}
`;

export const RECT_FRAGMENT_SHADER = /* glsl */ `#version 300 es
precision highp float;

in vec4 v_color;
out vec4 fragColor;

void main() {
  fragColor = vec4(v_color.rgb * v_color.a, v_color.a);
}
`;

export const GLYPH_VERTEX_SHADER = /* glsl */ `#version 300 es
precision highp float;

uniform vec4 u_frame; // viewportWidth, viewportHeight, scrollX, scrollY

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_rect;   // x, y, w, h (CSS px)
layout(location = 2) in vec4 a_uv;     // u0, v0, u1, v1 (normalized 0..1)
layout(location = 3) in vec4 a_color;  // normalized RGBA
layout(location = 4) in uint a_flags;  // bit 0: 1 = colored emoji, 0 = tinted glyph

out vec2 v_uv;
out vec4 v_color;
flat out uint v_colored;

void main() {
  vec2 px = a_rect.xy + a_corner * a_rect.zw - u_frame.zw;
  float ndcX = (px.x / u_frame.x) * 2.0 - 1.0;
  float ndcY = 1.0 - (px.y / u_frame.y) * 2.0;
  gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
  v_uv = mix(a_uv.xy, a_uv.zw, a_corner);
  v_color = a_color;
  v_colored = a_flags & 1u;
}
`;

export const GLYPH_FRAGMENT_SHADER = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_atlas;

in vec2 v_uv;
in vec4 v_color;
flat in uint v_colored;

out vec4 fragColor;

void main() {
  vec4 texel = texture(u_atlas, v_uv);
  if (v_colored == 1u) {
    // Emoji glyph already rasterized with premultiplied alpha on 2D canvas
    fragColor = texel;
  } else {
    float a = v_color.a * texel.a;
    fragColor = vec4(v_color.rgb * a, a);
  }
}
`;
