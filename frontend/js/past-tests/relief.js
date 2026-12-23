// The relief: WebGL2 without a library. Draws when asked and never by itself.

import { SHEET_FRAGMENT, SHEET_VERTEX, SURFACE_FRAGMENT, SURFACE_VERTEX } from "./shaders.js";

// Rows of points between two days ahead, so that a map of seven days bends as smoothly as one of 30.
const POINTS_ACROSS_DAYS = 90;
const FLOATS_PER_POINT = 6;

function compile(gl, kind, source) {
  const shader = gl.createShader(kind);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

function link(gl, vertexSource, fragmentSource) {
  const program = gl.createProgram();
  const shaders = [
    compile(gl, gl.VERTEX_SHADER, vertexSource),
    compile(gl, gl.FRAGMENT_SHADER, fragmentSource),
  ];
  for (const shader of shaders) gl.attachShader(program, shader);
  gl.linkProgram(program);
  const failed = !gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost();
  const reason = failed ? shaders.map((shader) => gl.getShaderInfoLog(shader)).join("") || gl.getProgramInfoLog(program) : "";
  for (const shader of shaders) gl.deleteShader(shader);
  if (failed) {
    gl.deleteProgram(program);
    throw new Error(`The relief could not be prepared: ${reason}`);
  }
  const uniforms = {};
  for (let index = 0; index < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); index += 1) {
    const { name } = gl.getActiveUniform(program, index);
    uniforms[name.replace("[0]", "")] = gl.getUniformLocation(program, name);
  }
  return { program, uniforms };
}

/** Places along one direction: both ends, every cell centre, and `steps` parts in between. */
export function cuts(cells, steps) {
  const places = [0];
  for (let index = 0; index < cells - 1; index += 1) {
    for (let step = 0; step < steps; step += 1) places.push(index + 0.5 + step / steps);
  }
  places.push(cells - 0.5, cells);
  return places;
}

function addStrip(mesh, count) {
  const first = mesh.points.length / FLOATS_PER_POINT - 2 * count;
  for (let index = 0; index < count - 1; index += 1) {
    const at = first + 2 * index;
    mesh.faces.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
  }
}

/** The surface and its four side walls. Each point is test, day, top or foot, and wall direction. */
export function buildMesh({ columns, rows }) {
  const across = cuts(columns, 1);
  const down = cuts(rows, Math.max(1, Math.ceil(POINTS_ACROSS_DAYS / rows)));
  const mesh = { points: [], faces: [] };
  for (const day of down) for (const test of across) mesh.points.push(test, day, 1, 0, 0, 0);
  for (let row = 0; row < down.length - 1; row += 1) {
    for (let column = 0; column < across.length - 1; column += 1) {
      const at = row * across.length + column;
      mesh.faces.push(at, at + across.length, at + 1, at + 1, at + across.length, at + across.length + 1);
    }
  }
  for (const [day, z] of [[0, -1], [rows, 1]]) {
    for (const test of across) mesh.points.push(test, day, 1, 0, 0, z, test, day, 0, 0, 0, z);
    addStrip(mesh, across.length);
  }
  for (const [test, x] of [[0, -1], [columns, 1]]) {
    for (const day of down) mesh.points.push(test, day, 1, x, 0, 0, test, day, 0, x, 0, 0);
    addStrip(mesh, down.length);
  }
  return { points: new Float32Array(mesh.points), faces: new Uint32Array(mesh.faces) };
}

function vertexArray(gl, data, sizes) {
  const array = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const stride = sizes.reduce((sum, size) => sum + size, 0) * 4;
  sizes.reduce((offset, size, index) => {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride, offset);
    return offset + size * 4;
  }, 0);
  return { array, buffers: [buffer] };
}

const unit = (color) => color.map((channel) => channel / 255);

/** A relief on `canvas`, or null without WebGL2. `onLost` runs when the browser takes it back. */
export function createRelief(canvas, onLost) {
  const gl = canvas.getContext("webgl2", { antialias: true, powerPreference: "low-power" });
  if (!gl) return null;

  const surfaceProgram = link(gl, SURFACE_VERTEX, SURFACE_FRAGMENT);
  const sheetProgram = link(gl, SHEET_VERTEX, SHEET_FRAGMENT);
  const sheet = vertexArray(gl, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), [2]);
  const moves = gl.createTexture();
  let block = null;
  let colors = null;

  const lost = (event) => {
    event.preventDefault();
    onLost();
  };
  canvas.addEventListener("webglcontextlost", lost);

  function freeBlock() {
    if (!block) return;
    gl.deleteVertexArray(block.array);
    for (const buffer of block.buffers) gl.deleteBuffer(buffer);
    block = null;
  }

  function setSurface(surface) {
    freeBlock();
    const { points, faces } = buildMesh(surface);
    const shape = vertexArray(gl, points, [3, 3]);
    const indices = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    block = { array: shape.array, buffers: [...shape.buffers, indices], count: faces.length, surface };

    gl.bindTexture(gl.TEXTURE_2D, moves);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, surface.columns, surface.rows, 0, gl.RED, gl.FLOAT, surface.values);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
  }

  /** The answer of mapColors(): every colour as [r, g, b] from 0 to 255. */
  function setColors(tones) {
    colors = Object.fromEntries(Object.entries(tones).map(([name, tone]) => [name, name === "tones" ? tone.flatMap(unit) : unit(tone)]));
  }

  function setView({ uniforms }, view, screen, height, blend) {
    gl.uniform4f(uniforms.u_turn, view.cosYaw, view.sinYaw, view.cosTilt, view.sinTilt);
    gl.uniform3f(uniforms.u_place, view.x, view.y, view.scale);
    gl.uniform2f(uniforms.u_screen, screen.width, screen.height);
    gl.uniform2f(uniforms.u_size, view.width, view.depth);
    gl.uniform1f(uniforms.u_height, height);
    gl.uniform1f(uniforms.u_blend, blend);
  }

  function drawSurface(view, screen, height, blend, picked) {
    const { program, uniforms } = surfaceProgram;
    gl.useProgram(program);
    setView(surfaceProgram, view, screen, height, blend);
    gl.uniform2f(uniforms.u_cells, block.surface.columns, block.surface.rows);
    gl.uniform1i(uniforms.u_moves, 0);
    gl.uniform1f(uniforms.u_picked, picked);
    gl.uniform3fv(uniforms.u_tones, colors.tones);
    gl.uniform3fv(uniforms.u_miss, colors.miss);
    gl.uniform3fv(uniforms.u_missPale, colors.missPale);
    gl.uniform3fv(uniforms.u_missCut, colors.missCut);
    gl.uniform3fv(uniforms.u_mark, colors.mark);
    gl.uniform3fv(uniforms.u_light, colors.light);
    gl.uniform3fv(uniforms.u_shade, colors.shade);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, moves);
    gl.bindVertexArray(block.array);
    gl.drawElements(gl.TRIANGLES, block.count, gl.UNSIGNED_INT, 0);
  }

  function drawSheet(view, screen, height, blend) {
    gl.useProgram(sheetProgram.program);
    setView(sheetProgram, view, screen, height, blend);
    gl.uniform3fv(sheetProgram.uniforms.u_sheet, colors.sheet);
    gl.uniform3fv(sheetProgram.uniforms.u_rim, colors.rim);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(sheet.array);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  /** `height` is pixels from the last price to the edge; `blend` goes from 0 (flat) to 1. */
  function draw({ view, screen, ratio, height, blend, picked = -1 }) {
    if (gl.isContextLost() || !block || !colors) return;
    const [width, tall] = [Math.round(screen.width * ratio), Math.round(screen.height * ratio)];
    if (canvas.width !== width || canvas.height !== tall) Object.assign(canvas, { width, height: tall });
    gl.viewport(0, 0, width, tall);
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawSurface(view, screen, height, blend, picked);
    if (blend > 0) drawSheet(view, screen, height, blend);
    gl.bindVertexArray(null);
  }

  function destroy() {
    canvas.removeEventListener("webglcontextlost", lost);
    freeBlock();
    gl.deleteTexture(moves);
    gl.deleteVertexArray(sheet.array);
    for (const buffer of sheet.buffers) gl.deleteBuffer(buffer);
    for (const { program } of [surfaceProgram, sheetProgram]) gl.deleteProgram(program);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    Object.assign(canvas, { width: 0, height: 0 });
  }

  return { setSurface, setColors, draw, destroy };
}
