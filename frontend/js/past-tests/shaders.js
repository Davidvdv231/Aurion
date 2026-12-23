// The shaders of the relief. Seen from straight above and without height they give the flat map.

/** From block pixels to the screen, the same sums as project() in camera.js. */
const PROJECT = `
uniform vec4 u_turn;   // cos and sin of yaw, cos and sin of tilt
uniform vec3 u_place;  // x, y and scale on the screen
uniform vec2 u_screen;
uniform vec2 u_size;   // width and depth of the block

vec4 onScreen(vec3 point) {
  float across = point.x - u_size.x * 0.5;
  float near = point.z - u_size.y * 0.5;
  float right = across * u_turn.x - near * u_turn.y;
  float forward = across * u_turn.y + near * u_turn.x;
  vec2 pixel = u_place.xy + u_place.z * vec2(right, forward * u_turn.z - point.y * u_turn.w);
  float closer = forward * u_turn.w + point.y * u_turn.z;
  float reach = u_size.x + u_size.y + 4096.0;
  return vec4(pixel.x / u_screen.x * 2.0 - 1.0, 1.0 - pixel.y / u_screen.y * 2.0, -closer / reach, 1.0);
}`;

/** The signed distance between cells: 1 is the top edge of the range, -1 the bottom edge. */
const SAMPLE = `
uniform highp sampler2D u_moves;
uniform vec2 u_cells;

float cell(ivec2 at) {
  return texelFetch(u_moves, clamp(at, ivec2(0), ivec2(u_cells) - 1), 0).r;
}

float moveAt(vec2 place) {
  vec2 from = floor(place - 0.5);
  vec2 share = place - 0.5 - from;
  ivec2 at = ivec2(from);
  return mix(
    mix(cell(at), cell(at + ivec2(1, 0)), share.x),
    mix(cell(at + ivec2(0, 1)), cell(at + ivec2(1, 1)), share.x),
    share.y);
}`;

export const SURFACE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_place;  // test and day in cells, and 1 at the surface or 0 at the foot
layout(location = 1) in vec3 a_side;   // direction of a side wall, or zero on the surface
uniform float u_height;                // pixels from the last price to the edge of the range
out vec2 v_cell;
out float v_level;
flat out vec3 v_side;
${PROJECT}
${SAMPLE}
void main() {
  float level = abs(moveAt(a_place.xy)) * a_place.z;
  v_cell = a_place.xy;
  v_level = level;
  v_side = a_side;
  gl_Position = onScreen(vec3(a_place.x / u_cells.x * u_size.x, level * u_height, a_place.y / u_cells.y * u_size.y));
}`;

export const SURFACE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_cell;
in float v_level;
flat in vec3 v_side;
uniform vec2 u_size;
uniform float u_height;
uniform float u_blend;    // 0: every cell one tone, as in the flat map. 1: one smooth surface
uniform float u_picked;   // the test the reader picked, or -1
uniform vec3 u_tones[4];  // from the last price to the edge
uniform vec3 u_miss;
uniform vec3 u_missPale;
uniform vec3 u_missCut;
uniform vec3 u_mark;
uniform vec3 u_light;
uniform vec3 u_shade;
out vec4 color;
${SAMPLE}

const float LIGHT_REACH = 10.0;
const vec3 SUN = normalize(vec3(-0.5, 0.8, 0.28));

// 1 on a stripe and 0 beside it. The next one is a pitch away, and a stripe takes this share of that.
float stripe(float along, float pitch, float share) {
  float fromMiddle = 0.5 - abs(fract(along / pitch) - 0.5);
  float across = max(fwidth(along), 0.001) / pitch;
  float inked = 1.0 - smoothstep(share * 0.5 - across * 0.7, share * 0.5 + across * 0.7, fromMiddle);
  // Stripes too narrow for the screen would shimmer: there the ink is spread evenly.
  return mix(inked, share, smoothstep(0.38, 0.6, across));
}

vec3 missTone(float move, vec2 pixel) {
  float above = stripe(pixel.x - pixel.y, 9.0, 0.16);
  float below = stripe(pixel.x + pixel.y, 6.0, 0.5);
  return move > 0.0 ? mix(u_miss, u_missCut, above) : mix(u_missPale, u_miss, below);
}

vec3 toneAt(float level) {
  float at = level * 4.0;
  float soft = max(fwidth(at), 0.0001) * u_blend;
  vec3 tone = u_tones[0];
  for (int i = 1; i < 4; i += 1) {
    tone = mix(tone, u_tones[i], soft == 0.0 ? step(float(i), at) : smoothstep(float(i) - soft, float(i) + soft, at));
  }
  return tone;
}

void main() {
  vec2 centre = floor(v_cell) + 0.5;
  vec2 place = mix(centre, v_cell, u_blend);
  float move = moveAt(centre);
  bool isSide = v_side != vec3(0.0);
  float level = isSide ? v_level : mix(abs(move), v_level, u_blend);
  vec2 pixel = v_cell / u_cells * u_size;
  bool isMiss = level > 1.0;
  color = vec4(isMiss ? missTone(move, isSide ? pixel + vec2(0.0, v_level * u_height) : pixel) : toneAt(level), 1.0);

  // Light falls on the shape over a few pixels, so that single days do not make it sparkle.
  vec2 cellPixels = u_size / u_cells;
  vec2 reach = max(vec2(0.5), LIGHT_REACH / cellPixels);
  vec2 slope = vec2(
    abs(moveAt(place + vec2(reach.x, 0.0))) - abs(moveAt(place - vec2(reach.x, 0.0))),
    abs(moveAt(place + vec2(0.0, reach.y))) - abs(moveAt(place - vec2(0.0, reach.y)))
  ) * u_height / (2.0 * reach * cellPixels);
  vec3 normal = isSide ? v_side : normalize(vec3(-slope.x, 1.0, -slope.y));
  float lit = dot(normal, SUN) / SUN.y - 1.0;
  float strength = isSide ? u_blend : 1.0;
  float most = isMiss ? 0.26 : 0.42;
  color.rgb = lit > 0.0
    ? mix(color.rgb, u_light, min(lit * 0.7, most) * strength)
    : mix(color.rgb, u_shade, min(-lit * 0.5, most) * strength);

  if (isSide) return;
  // Every tenth test as an engraved line, and the line where the surface meets the sheet.
  float line = abs(fract(v_cell.x / 10.0 + 0.45) - 0.5) * 10.0 / fwidth(v_cell.x);
  color.rgb = mix(color.rgb, u_shade, 0.3 * u_blend * (1.0 - smoothstep(0.35, 1.1, line)));
  float meeting = abs(v_level - 1.0) / max(fwidth(v_level), 0.0001);
  color.rgb = mix(color.rgb, u_shade, 0.7 * u_blend * (1.0 - smoothstep(0.4, 1.3, meeting)));
  if (u_picked < 0.0) return;
  float picked = abs(v_cell.x - u_picked - 0.5) / fwidth(v_cell.x);
  color.rgb = mix(color.rgb, u_mark, 1.0 - smoothstep(1.0, 1.9, picked));
}`;

export const SHEET_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;
uniform float u_height;
out vec2 v_pixel;
${PROJECT}
void main() {
  v_pixel = a_corner * u_size;
  gl_Position = onScreen(vec3(v_pixel.x, u_height, v_pixel.y));
}`;

export const SHEET_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_pixel;
uniform vec2 u_size;
uniform vec3 u_sheet;
uniform vec3 u_rim;
uniform float u_blend;
out vec4 color;
void main() {
  vec2 inside = min(v_pixel, u_size - v_pixel) / fwidth(v_pixel);
  float rim = 1.0 - smoothstep(0.6, 1.6, min(inside.x, inside.y));
  float strength = mix(0.5, 0.85, rim) * u_blend;
  color = vec4(mix(u_sheet, u_rim, rim) * strength, strength);
}`;
