/**
 * Draws the board with one full-screen WebGL shader.
 *
 * Per pixel: find the cell, look up that disc's angle, and work out where the
 * tilted disc is. Modelled after the common electromagnetic modules: a round
 * disc turning on a diagonal axle, with two bites cut from its rim where the
 * black coil posts stand, in a square well on a black carrier. One lamp above
 * and to the left; painted face matte, dark face satin. Each disc rests at a
 * very slightly different tilt, which is what makes a real board shimmer
 * instead of looking printed.
 */

import { ACCENT } from "./board";
import { linear, SCHEMES, type SchemeName } from "./schemes";

const VERTEX = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D discs;   // angle in half turns, 1 = accent colour
uniform vec2 grid;      // columns, rows
uniform vec2 origin;    // top left of the disc field, device px
uniform vec2 size;      // canvas, device px
uniform float pitch;    // device px per disc
uniform vec3 paint;     // painted face, linear
uniform vec3 accent;    // its second colour
uniform vec3 base;      // back of a disc
uniform vec3 frame;     // moulded carrier
out vec4 color;

const float PI = 3.14159265;
const float R = .452;             // disc radius, in cells
const vec2 A = vec2(.70710678, .70710678);   // axle, along one diagonal
const vec2 B = vec2(.70710678, -.70710678);

float hash(vec2 c, float s){
  vec3 q = fract(vec3(c.xyx) * vec3(.1031, .1030, .0973) + s * .137);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

// Signed distance to the disc's outline in its own plane (u along the axle).
float outline(vec2 uv){
  float d = length(uv) - R;
  float bite = .128 - length(vec2(uv.x, abs(uv.y) - R * 1.02));
  return max(d, bite);
}

vec2 discAt(vec2 cell){
  if (any(lessThan(cell, vec2(0.))) || any(greaterThanEqual(cell, grid))) return vec2(0.);
  return texelFetch(discs, ivec2(cell), 0).rg;
}

// How much of point q the disc covers, for its shadow.
float cover(vec2 q, float c, float soft){
  float v = dot(q, B) / max(abs(c), .06);
  return 1. - smoothstep(-soft, soft, outline(vec2(dot(q, A), v)) * max(abs(c), .06));
}

void main(){
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 g = (px - origin) / pitch;
  vec2 cell = floor(g);
  vec2 p = g - cell - .5;                    // cell coordinates, y down
  float aa = .75 / pitch;
  bool inside = all(greaterThanEqual(cell, vec2(0.))) && all(lessThan(cell, grid));

  // The lamp: brighter towards the upper left, falling off gently.
  vec2 s = px / size;
  float lamp = mix(1.08, .74, smoothstep(0., 1.25, length((s - vec2(.28, -.12)) * vec2(.8, 1.))));

  // Carrier: black moulded plastic, each cell a shallow square well.
  float edge = max(abs(p.x), abs(p.y));
  float wall = smoothstep(.462 - aa, .462 + aa, edge);
  float depth = smoothstep(.5, .1, edge);
  vec3 well = frame * .5 * (1. - .45 * depth);
  float lit = smoothstep(.30, .5, max(p.x, p.y)) * (1. - wall);
  well += frame * .35 * lit;                 // far walls catch the lamp
  vec3 c = mix(well, frame, wall);
  // Modules of 28 by 14 discs, with a hairline joint between them.
  vec2 m = abs(mod(g + 14. * vec2(1., .5), vec2(28., 14.)) - vec2(14., 7.));
  float joint = min(abs(14. - m.x), abs(7. - m.y));
  c *= 1. - .6 * (1. - smoothstep(.02, .02 + 2. * aa, joint));

  if (inside) {
    vec2 state = discAt(cell);
    float a = state.r;
    vec3 tint = mix(paint, accent, state.g);
    // Resting discs are never perfectly flat.
    float slack = (hash(cell, 1.) - .5) * .17;
    float th = a * PI + slack;
    float co = cos(th), si = sin(th);
    float moving = abs(si);

    // Coil posts, seen through the bites.
    float post = min(length(p - B * R * 1.02), length(p + B * R * 1.02));
    float pm = 1. - smoothstep(.092 - aa, .092 + aa, post);
    vec2 pn = (p - (dot(p, B) > 0. ? 1. : -1.) * B * R * 1.02) / .092;
    float shine = pow(max(0., 1. - length(pn - vec2(-.35, -.4))), 2.);
    c = mix(c, vec3(.016) + vec3(.085) * shine, pm);

    // Shadow the disc throws into its well, longer while it stands up.
    vec2 off = vec2(.045, .06) + vec2(.05, .07) * moving;
    c *= 1. - .72 * cover(p - off, co, .05 + .07 * moving + aa);

    // The disc itself. The raised half leans towards the eye a little.
    float side = dot(p, B);
    float lift = 1. + .10 * si * sign(side) * step(.02, moving) * min(1., abs(side) * 3.);
    vec2 uv = vec2(dot(p, A), side) / lift;
    float k = max(abs(co), .035);
    float d = outline(vec2(uv.x, uv.y / k)) * mix(1., k, step(k, .999));
    float disc = 1. - smoothstep(-aa, aa, d);

    bool front = co < 0.;                    // painted face towards us
    vec3 n = normalize(vec3(-B * si * (front ? -1. : 1.), abs(co) + .02));
    // Slightly dished, so the light rolls across each face.
    n = normalize(n + vec3(p * .30, 0.));
    vec3 L = normalize(vec3(-.42, -.62, .78));
    vec3 H = normalize(L + vec3(0., 0., 1.));
    float diff = max(0., dot(n, L));
    float spec = max(0., dot(n, H));

    vec3 face;
    if (front) {
      float tone = .94 + .1 * hash(cell, 2.);
      face = tint * tone * (.22 + .94 * diff);
      face += tint * .05 * pow(spec, 18.);
    } else {
      face = base * (.5 + .82 * diff);
      face += vec3(.030, .031, .033) * pow(spec, 26.);
    }
    // Rim: a thin bevel, light on the lamp's side.
    float bevel = smoothstep(-.05 - aa, -.012, d) * step(pitch, 400.);
    float toLamp = dot(normalize(p + 1e-4), normalize(L.xy));
    face *= 1. + bevel * (front ? -.16 + .16 * toLamp : .5 * toLamp);
    if (!front) face += vec3(.010) * bevel * max(0., toLamp);
    // Pressed line of the axle.
    float axle = 1. - smoothstep(.012, .012 + 1.5 * aa, abs(dot(p, B)));
    face *= 1. - .10 * axle * min(1., pitch / 26.);
    c = mix(c, face, disc);
  }

  c *= lamp;
  // A breath of grain hides banding in the near-blacks.
  c = pow(max(c, 0.), vec3(1. / 2.2));
  c += (hash(px, 3.) - .5) / 255.;
  color = vec4(c, 1.);
}`;

export interface Geometry {
  /** Canvas size, device px. */
  width: number;
  height: number;
  /** Device px per disc. */
  pitch: number;
  /** Top left of the disc field, device px. */
  originX: number;
  originY: number;
}

export class BoardRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly at: Record<string, WebGLUniformLocation | null> = {};
  private packed = new Float32Array(0);

  /** Throws when WebGL 2 is unavailable; the caller then shows plain text. */
  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" });
    if (!gl) throw new Error("WebGL 2 is not available");
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`board shader: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const name of ["grid", "origin", "size", "pitch", "paint", "accent", "base", "frame"]) {
      this.at[name] = gl.getUniformLocation(program, name);
    }
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    // Angles are read with texelFetch; RG32F textures cannot be filtered.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  draw(angles: Float32Array, inks: Uint8Array, cols: number, rows: number, geo: Geometry, scheme: SchemeName): void {
    const { gl, canvas, at } = this;
    if (canvas.width !== geo.width || canvas.height !== geo.height) {
      canvas.width = geo.width;
      canvas.height = geo.height;
    }
    gl.viewport(0, 0, geo.width, geo.height);
    if (this.packed.length !== 2 * angles.length) this.packed = new Float32Array(2 * angles.length);
    for (let i = 0; i < angles.length; i++) {
      this.packed[2 * i] = angles[i];
      this.packed[2 * i + 1] = inks[i] === ACCENT ? 1 : 0;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, cols, rows, 0, gl.RG, gl.FLOAT, this.packed);
    gl.uniform2f(at.grid, cols, rows);
    gl.uniform2f(at.origin, geo.originX, geo.originY);
    gl.uniform2f(at.size, geo.width, geo.height);
    gl.uniform1f(at.pitch, geo.pitch);
    const { ink, accent, base, frame } = SCHEMES[scheme];
    gl.uniform3fv(at.paint, linear(ink));
    gl.uniform3fv(at.accent, linear(accent));
    gl.uniform3fv(at.base, linear(base));
    gl.uniform3fv(at.frame, linear(frame));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
