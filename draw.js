// draw.js: the map, in WebGL 2.
//
// Pass 1 draws every stored river state up to the shown year into a hidden
// picture, oldest first, each in the number of its state. What remains in a
// pixel is therefore the last time the river was there.
// Pass 2 turns that into scars on the terrain. The water comes on top.

import { FRAME } from './terrain.js';

const FULL_VS = `#version 300 es
out vec2 uv;
void main() { uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2. - 1., 0, 1); }`;

const LINE_VS = `#version 300 es
layout(location=0) in vec2 pos;
layout(location=1) in vec2 off;
uniform vec2 centre, scale;
uniform float grow;
void main() { gl_Position = vec4((pos + off * grow - centre) * scale, 0, 1); }`;

const LINE_FS = `#version 300 es
precision highp float;
uniform vec4 color;
out vec4 o;
void main() { o = color; }`;

const MAP_FS = `#version 300 es
precision highp float;
in vec2 uv;
uniform vec2 centre, scale, px;
uniform vec4 frame;              // x0 y0 x1 y1
uniform sampler2D ground, visits, under;
uniform float now, hasGround, underMode;
out vec4 o;

float visit(vec2 d) { return floor(texture(visits, uv + d * px).r * 255. + .5); }

vec3 scar(float age) {
  vec3 c = mix(vec3(.87,.79,.63), vec3(.62,.51,.36), smoothstep(0., 90., age));
  c = mix(c, vec3(.36,.36,.31), smoothstep(70., 320., age));
  return mix(c, vec3(.22,.29,.34), smoothstep(280., 900., age));
}

void main() {
  vec2 p = centre + (uv * 2. - 1.) / scale;
  vec2 g = vec2((p.x - frame.x) / (frame.z - frame.x), (frame.w - p.y) / (frame.w - frame.y));
  float inside = step(0., g.x) * step(g.x, 1.) * step(0., g.y) * step(g.y, 1.);
  vec3 c = vec3(.055, .07, .085);
  float lake = 0.;
  if (hasGround > .5) {
    vec4 t = texture(ground, g);
    float above = t.b * 255. * .15 - 8.;
    float plain = 1. - smoothstep(6., 13., above);
    vec3 hill = mix(vec3(.012), vec3(.235, .24, .245), pow(t.r, 1.5));
    vec3 low = mix(vec3(.21, .31, .40), vec3(.085, .105, .125), smoothstep(-4., 6., above));
    low *= .45 + .8 * t.g;
    c = mix(hill, low, plain);
    lake = t.a;
  }
  if (underMode > .5) {
    vec3 m = texture(under, g).rgb;
    if (underMode < 1.5) { float l = dot(m, vec3(.3,.59,.11)); c = mix(c * .55, vec3(.62,.66,.69), pow(clamp((.93 - l) * 1.25, 0., 1.), .9)); }
    else c = mix(c, mix(vec3(dot(m, vec3(.33))), m, .55) * .62, .92);
  }
  c = mix(c, vec3(.055, .095, .13), lake);

  float v = visit(vec2(0));
  float cover = (step(.5, v) * 2. + step(.5, visit(vec2(1,0))) + step(.5, visit(vec2(-1,0))) + step(.5, visit(vec2(0,1))) + step(.5, visit(vec2(0,-1)))) / 6.;
  if (v < .5) v = max(max(visit(vec2(1,0)), visit(vec2(-1,0))), max(visit(vec2(0,1)), visit(vec2(0,-1))));
  if (v > .5) {
    float age = max(0., now - (v - 1.) * 5.);
    float ridge = .9 + .16 * smoothstep(.25, .75, abs(fract((v - 1.) / 5.) * 2. - 1.));   // one ridge every 25 years
    float a = mix(.95, .62, smoothstep(0., 700., age)) * (underMode > .5 ? .8 : 1.);
    c = mix(c, scar(age) * ridge, a * cover * (1. - lake));
  }
  o = vec4(c * inside, 1);
}`;

export class Drawing {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('webgl2');
    this.canvas = canvas;
    this.map = this._program(FULL_VS, MAP_FS);
    this.line = this._program(LINE_VS, LINE_FS);
    this.empty = gl.createVertexArray();
    this.live = new Set();
    this.visits = gl.createTexture();
    this.fbo = gl.createFramebuffer();
    this.ground = this._blank(); this.under = this._blank();
    this.hasGround = false; this.underMode = 0;
    this.done = null;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  }

  _program(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    const u = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  _filter(f) {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f === gl.NEAREST ? f : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _blank() {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this._filter(gl.LINEAR);
    return t;
  }

  setGround(t) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.ground);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, t.w, t.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, t.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    this._filter(gl.LINEAR_MIPMAP_LINEAR);
    this.hasGround = true;
  }

  // mode: 0 none, 1 a printed map (inverted for the dark ground), 2 a photograph
  setUnder(image, mode) {
    const gl = this.gl;
    this.underMode = mode;
    if (!image) return;
    gl.bindTexture(gl.TEXTURE_2D, this.under);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    this._filter(gl.LINEAR_MIPMAP_LINEAR);
  }

  // A band along flat points x0 y0 x1 y1 ... `half` is its half width; `shift`
  // moves it sideways.
  strip(pts, half, shift) {
    const gl = this.gl, n = pts.length / 2, d = new Float32Array(n * 8);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const tx = pts[2 * b] - pts[2 * a], ty = pts[2 * b + 1] - pts[2 * a + 1], l = Math.hypot(tx, ty) || 1;
      const nx = -ty / l, ny = tx / l, x = pts[2 * i] + nx * (shift || 0), y = pts[2 * i + 1] + ny * (shift || 0);
      d.set([x, y, nx * half, ny * half, x, y, -nx * half, -ny * half], i * 8);
    }
    const vao = gl.createVertexArray(), buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    const s = { vao, buf, n: n * 2, half };
    this.live.add(s);
    return s;
  }

  free(s) {
    if (!s || !this.live.delete(s)) return;
    this.gl.deleteVertexArray(s.vao); this.gl.deleteBuffer(s.buf);
  }

  _strip(s, color, grow) {
    const gl = this.gl;
    gl.uniform4fv(this.line.u.color, color);
    gl.uniform1f(this.line.u.grow, grow === undefined ? 1 : grow);
    gl.bindVertexArray(s.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, s.n);
  }

  resize(w, h) {
    if (this.canvas.width === w && this.canvas.height === h) return;
    const gl = this.gl;
    this.canvas.width = w; this.canvas.height = h;
    gl.bindTexture(gl.TEXTURE_2D, this.visits);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this._filter(gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.visits, 0);
    this.done = null;
  }

  // view: { x, y, mpp } centre in metres, metres per canvas pixel
  // scene: { river, index, context, canal, banks }
  render(view, scene) {
    const gl = this.gl, w = this.canvas.width, h = this.canvas.height;
    const scale = [2 / (w * view.mpp), 2 / (h * view.mpp)], centre = [view.x, view.y];
    const { river, index } = scene;
    gl.viewport(0, 0, w, h);
    const setLine = () => {
      gl.useProgram(this.line.p);
      gl.uniform2fv(this.line.u.centre, centre); gl.uniform2fv(this.line.u.scale, scale);
    };

    // pass 1: when the river was last where
    setLine();
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    const key = [view.x, view.y, view.mpp, w, h].join(), d = this.done;
    let from = 0;
    if (d && d.key === key && d.index <= index && river.states[d.index] === d.state) from = d.index + 1;
    else { gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    for (let i = from; i <= index; i++) {
      const s = river.states[i];
      s.band = s.band || this.strip(s.pts, s.width / 2);
      this._strip(s.band, [(i + 1) / 255, 0, 0, 1]);
    }
    this.done = { key, index, state: river.states[index] };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // pass 2: ground and scars
    const M = this.map.u, now = index * 5;
    gl.useProgram(this.map.p);
    gl.uniform2fv(M.centre, centre); gl.uniform2fv(M.scale, scale);
    gl.uniform2f(M.px, 1 / w, 1 / h);
    gl.uniform4f(M.frame, FRAME.x0, FRAME.y0, FRAME.x1, FRAME.y1);
    gl.uniform1f(M.now, now);
    gl.uniform1f(M.hasGround, this.hasGround ? 1 : 0);
    gl.uniform1f(M.underMode, this.underMode);
    [this.ground, this.visits, this.under].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
    gl.uniform1i(M.ground, 0); gl.uniform1i(M.visits, 1); gl.uniform1i(M.under, 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // water
    setLine();
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
    const css = scene.dpr * view.mpp;                     // metres per screen pixel
    for (const s of scene.context) this._strip(s, [.36, .47, .56, .75], Math.max(5, .55 * css));
    for (const o of river.oxbows) {
      const age = now - o.t;
      if (age < 0 || age > 320) continue;                 // oxbows silt up
      o.band = o.band || this.strip(o.pts, o.width / 2);
      this._strip(o.band, [.40, .58, .70, .9 * Math.pow(1 - age / 320, 1.3)], .8 - .5 * age / 320);
    }
    if (index > 0) this._strip(scene.canal, [.93, .93, .93, .38], .6 * css);
    const s = river.states[index];
    this._strip(s.band, [.86, .93, .97, 1], Math.max(1, 1.1 * css / (s.width / 2)));
    if (scene.banks) for (const b of scene.banks) this._strip(b, [1, 1, 1, .95], Math.max(4, .6 * css));
  }
}
