/**
 * Draws the split-flap board with one full-screen WebGL shader.
 *
 * Each module is a pair of half flaps on an axle in a dark housing. While a
 * letter changes, the upper half of the old one falls towards the viewer,
 * uncovering the new upper half, and lands as the new lower half. The falling
 * flap is projected in true perspective and lit by one lamp above the board.
 * Letters come from an atlas drawn once per size with the app's own typeface.
 */

import { linear, SCHEMES, type SchemeName } from "../flipdot/schemes";

const VERTEX = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D cells;   // behind, front, fallen 0..1, ink bits
uniform sampler2D atlas;
uniform vec2 grid;
uniform vec2 origin;       // top left of the field, device px
uniform vec2 size;         // canvas, device px
uniform vec2 module;       // one module, device px
uniform vec3 inks[2];      // letters; letters of the pressed answer (linear)
uniform vec3 base;         // flaps
uniform vec3 frame;        // housing
out vec4 color;

const float PI = 3.14159265;
const float HALF = .425;    // height of a half flap, in module heights
const float CAMERA = 3.2;   // viewing distance, in module heights

float hash(vec2 c, float s){
  vec3 q = fract(vec3(c.xyx) * vec3(.1031, .1030, .0973) + s * .137);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float wide;                 // half width of a flap
float aa;

// Coverage of a half flap. r runs from the axle (0) to its free edge (HALF).
float flapShape(vec2 q){
  float corner = .035;
  vec2 d = vec2(abs(q.x) - wide + corner, abs(q.y - HALF * .5) - HALF * .5 + corner);
  float box = length(max(d, 0.)) + min(max(d.x, d.y), 0.) - corner;
  // Notches at the axle, where the flap hangs in the drum.
  vec2 n = vec2(wide - abs(q.x), q.y);
  float notch = max(n.x - .034, n.y - .062);
  return clamp(.5 - max(box, -notch) / aa, 0., 1.);
}

// Letter coverage at x, y (y up, 0 = axle) of a whole letter.
float letter(float slot, vec2 q){
  vec2 uv = vec2(q.x / (2. * wide) + .5, .5 - q.y / (2. * HALF));
  if (any(lessThan(uv, vec2(.004))) || any(greaterThan(uv, vec2(.996)))) return 0.;
  vec2 cell = vec2(mod(slot, 16.), floor(slot / 16.));
  return texture(atlas, (cell + uv) / 16.).r;
}

// One printed surface: matt flap, printed letter, a breath of wear.
vec3 surface(float slot, float ink, vec2 q, vec2 id, float light){
  vec3 flap = base * (.92 + .16 * hash(id, slot));
  vec3 c = mix(flap, mix(inks[0], inks[1], ink), letter(slot, q));
  return c * light + vec3(.004) * max(0., light - 1.);
}

void main(){
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 g = (px - origin) / module;
  vec2 id = floor(g);
  float aspect = module.x / module.y;
  vec2 q = vec2((g.x - id.x - .5) * aspect, .5 - (g.y - id.y));   // y up
  aa = 1. / module.y;
  wide = aspect * .5 - .028;
  vec2 s = px / size;
  float lamp = mix(1.10, .72, smoothstep(0., 1.2, length((s - vec2(.35, -.15)) * vec2(.75, 1.))));

  // Housing: one sheet with a slim rail under every row.
  vec3 c = frame * .42;
  float rail = smoothstep(.462 - aa, .462 + aa, abs(q.y));
  c = mix(c, frame * (1. + .5 * smoothstep(.0, .5, q.y)), rail);

  bool inside = all(greaterThanEqual(id, vec2(0.))) && all(lessThan(id, grid));
  if (inside) {
    vec4 cell = texelFetch(cells, ivec2(id), 0);
    float inkOld = mod(cell.a, 2.);
    float inkNew = floor(cell.a / 2.);
    float th = clamp(cell.b, 0., 1.) * PI;
    float si = sin(th), co = cos(th);
    bool moving = cell.b < .9995;

    // The waiting flaps behind: a few edges peeking out below and above.
    float stack = clamp(.5 - (abs(q.x) - wide + .02) / aa, 0., 1.);
    float below = -q.y - HALF;
    if (abs(q.y) > HALF - .02 && abs(q.y) < HALF + .026) {
      float edge = fract((abs(q.y) - HALF) / .0087);
      c = mix(c, base * .8 * (.35 + .9 * edge) * (below > 0. ? 1. : .6), stack);
    }

    // The two halves at rest. Upper: the new letter, uncovered from the top.
    float top = flapShape(vec2(q.x, q.y));
    float tilt = (hash(id, 1.) - .5) * .10;
    float lightTop = 1.03 + tilt + .20 * smoothstep(0., HALF, q.y);
    float hidden = moving && th < PI * .5 ? 1. : 0.;
    // The falling flap keeps the lamp off what lies right behind it.
    lightTop *= 1. - hidden * .35 * smoothstep(-.1, HALF, HALF * co - q.y + .05);
    if (q.y > 0.) c = mix(c, surface(cell.g, inkNew, q, id, lightTop), top);

    float bottom = flapShape(vec2(q.x, -q.y));
    float lightBottom = .90 - tilt + .10 * smoothstep(-HALF, 0., q.y);
    lightBottom *= 1. - .42 * (1. - smoothstep(0., .07, -q.y));       // shade under the axle
    if (moving) {
      // Shadow thrown down by the flap, longest when it stands straight out.
      float reach = th < PI * .5 ? HALF * 1.15 * si : HALF * max(1.15 * si, -co + .10);
      lightBottom *= 1. - .40 * (1. - smoothstep(reach - .06, reach + .10, -q.y));
    }
    if (q.y < 0.) {
      float slot = moving ? cell.r : cell.g;
      c = mix(c, surface(slot, moving ? inkOld : inkNew, q, id, lightBottom), bottom);
    }

    // The falling flap, seen in perspective: solve the ray for the distance r
    // from the axle along the flap.
    if (moving) {
      float den = co * CAMERA + q.y * si;
      float r = q.y * CAMERA / (abs(den) < 1e-4 ? 1e-4 : den);
      float depth = r * si;
      if (r > 0. && r < HALF * 1.2 && depth < CAMERA) {
        vec2 f = vec2(q.x * (CAMERA - depth) / CAMERA, r);
        float cover = flapShape(f);
        bool front = th < PI * .5;
        // Kept gentle: strong swings would flicker across a whole row.
        // Front of the old upper half darkens as it leans away from the lamp;
        // the back, now the new lower half, catches it on the way down.
        float light = front ? mix(1.15, .55, si) : mix(.90, 1.25, si);
        vec3 face = surface(front ? cell.r : cell.g, front ? inkOld : inkNew, vec2(f.x, front ? r : -r), id, light);
        // The free edge of the plastic glints.
        face += vec3(.075) * si * smoothstep(HALF - .022, HALF - .004, r);
        c = mix(c, face, cover);
      }
    }

    // Axle: a dark slit with a pin at either end.
    float slit = 1. - smoothstep(.0065, .0065 + aa, abs(q.y));
    float across = clamp(.5 - (abs(q.x) - wide) / aa, 0., 1.);
    if (!moving || abs(co) > .3) c = mix(c, vec3(.0018), slit * across * .92);
    vec2 pin = vec2(abs(q.x) - wide + .012, q.y);
    float pinned = clamp(.5 - (max(abs(pin.x) - .017, abs(pin.y) - .032)) / aa, 0., 1.);
    c = mix(c, vec3(.030) * (.7 + 9. * max(0., pin.y + .012)), pinned);
  }

  c *= lamp;
  c = pow(max(c, 0.), vec3(1. / 2.2));
  c += (hash(px, 3.) - .5) / 255.;
  color = vec4(c, 1.);
}`;

export interface FlapGeometry {
  /** Canvas size, device px. */
  width: number;
  height: number;
  /** One module, device px. */
  moduleW: number;
  moduleH: number;
  originX: number;
  originY: number;
}

const SLOTS = 16;

export class FlapRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly at: Record<string, WebGLUniformLocation | null> = {};
  private readonly cellTexture: WebGLTexture;
  private readonly atlasTexture: WebGLTexture;
  private readonly atlas = document.createElement("canvas");
  private readonly slots = new Map<string, number>();
  private readonly font: string;
  private drawn = "";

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
      throw new Error(`split-flap shader: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const name of ["cells", "atlas", "grid", "origin", "size", "module", "inks", "base", "frame"]) {
      this.at[name] = gl.getUniformLocation(program, name);
    }
    const texture = (filter: number) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.cellTexture = texture(gl.NEAREST);
    this.atlasTexture = texture(gl.LINEAR);
    gl.uniform1i(this.at.cells, 0);
    gl.uniform1i(this.at.atlas, 1);
    const stack = getComputedStyle(document.documentElement).getPropertyValue("--cenno-font-family-default").trim();
    this.font = stack || "-apple-system, system-ui, sans-serif";
    this.slot(" ");
  }

  /** Slot of a letter; its picture is drawn with the next frame. */
  readonly slot = (ch: string): number => {
    let s = this.slots.get(ch);
    if (s === undefined) {
      // 256 letters are more than the drums hold, accents included; should a
      // text ever need more, the oldest give way.
      if (this.slots.size >= SLOTS * SLOTS) this.slots.delete([...this.slots.keys()][1]);
      const used = new Set(this.slots.values());
      s = 0;
      while (used.has(s)) s++;
      this.slots.set(ch, s);
      this.drawn = "";
    }
    return s;
  };

  private paintAtlas(geo: FlapGeometry): void {
    const { gl, atlas } = this;
    const w = Math.round((geo.moduleW / geo.moduleH - 0.056) * geo.moduleH);
    const h = Math.round(0.85 * geo.moduleH);
    const key = `${w}x${h}`;
    if (this.drawn === key) return;
    atlas.width = w * SLOTS;
    atlas.height = h * SLOTS;
    const ctx = atlas.getContext("2d")!;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, atlas.width, atlas.height);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.font = `600 ${h * 0.86}px ${this.font}`;
    const cap = ctx.measureText("H").actualBoundingBoxAscent;
    for (const [ch, s] of this.slots) {
      if (ch === " ") continue;
      const m = ctx.measureText(ch);
      const ink = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
      // Wide letters are set narrower, as sign makers did. Accents need room.
      const tall = m.actualBoundingBoxAscent > cap * 1.06 && /\p{L}/u.test(ch) ? cap / m.actualBoundingBoxAscent : 1;
      ctx.save();
      ctx.translate(((s % SLOTS) + 0.5) * w, Math.floor(s / SLOTS) * h + h / 2 + cap / 2);
      ctx.scale(Math.min(1, (w * 0.84) / Math.max(1, ink)), tall);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
    this.drawn = key;
  }

  draw(cells: Float32Array, cols: number, rows: number, geo: FlapGeometry, scheme: SchemeName): void {
    const { gl, canvas, at } = this;
    if (canvas.width !== geo.width || canvas.height !== geo.height) {
      canvas.width = geo.width;
      canvas.height = geo.height;
    }
    this.paintAtlas(geo);
    gl.viewport(0, 0, geo.width, geo.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.cellTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, cols, rows, 0, gl.RGBA, gl.FLOAT, cells);
    gl.uniform2f(at.grid, cols, rows);
    gl.uniform2f(at.origin, geo.originX, geo.originY);
    gl.uniform2f(at.size, geo.width, geo.height);
    gl.uniform2f(at.module, geo.moduleW, geo.moduleH);
    const { ink, accent, base, frame } = SCHEMES[scheme];
    gl.uniform3fv(at.inks, [...linear(ink), ...linear(accent)]);
    gl.uniform3fv(at.base, linear(base));
    gl.uniform3fv(at.frame, linear(frame));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
