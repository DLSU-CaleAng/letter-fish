import * as THREE from "three";
import { CONFIG } from "./config.js";
import { CAUSTIC_GLSL, RAYS_GLSL } from "./caustics.js";

export const rng = (a) => () => {
  a |= 0;
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const lerp = (a, b, t) => a + (b - a) * t;

export const SHARED = { uTime: { value: 0 }, uDarkFish: { value: 0 }, uDarkPaper: { value: 0 }, uDarkPart: { value: 0 }, uScale: { value: 600 }, uCamY: { value: 0 }, uAsp: { value: 1 }, uCaus: { value: 1 }, uCSize: { value: 1.8 }, uCDepth: { value: 0.4 }, uFloorTop: { value: -2 }, uRays: { value: 1 } };

export const mkTex = (c) => {
  const t = new THREE.CanvasTexture(c);
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return t;
};

export async function loadImageCanvas(url, max, index = 0, draw) {
  const c = document.createElement("canvas"), g = c.getContext("2d");
  try {
    if (!url) throw 0;
    const img = await new Promise((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = no;
      i.src = url;
    });
    const s = Math.min(1, max / Math.max(img.width, img.height));
    c.width = Math.round(img.width * s);
    c.height = Math.round(img.height * s);
    g.drawImage(img, 0, 0, c.width, c.height);
  } catch {
    c.failed = true;
    c.width = c.height = draw ? 64 : 128;
    if (draw) {
      draw(g);
      return c;
    }
    const gr = g.createLinearGradient(0, 0, 128, 128);
    gr.addColorStop(0, CONFIG.palette.wash[index % CONFIG.palette.wash.length]);
    gr.addColorStop(1, "#f3ead6");
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
  }
  return c;
}

export const FishShapes = {
  round: { aspect: 1.25, belly: 0.5, bellyAt: 0.8, peduncle: 0.1, tail: 0.38 },
  long: { aspect: 2.3, belly: 0.3, bellyAt: 0.9, peduncle: 0.06, tail: 0.3 },
  angel: { aspect: 1.0, belly: 0.62, bellyAt: 0.7, peduncle: 0.08, tail: 0.5 },
  compress: { aspect: 0.95, belly: 0.7, bellyAt: 0.75, peduncle: 0.09, tail: 0.42, finLean: 0.45 },
};

function halfHeight(S, t) {
  const split = 0.74;
  if (t < split) {
    const s = t / split;
    return S.belly * Math.pow(Math.sin(Math.PI * Math.pow(s, S.bellyAt)), 0.7) + S.peduncle * s;
  }
  return S.peduncle + (S.tail - S.peduncle) * Math.pow((t - split) / (1 - split), 1.4);
}

function buildFishGeometry(S, [nx, ny]) {
  const pos = [], uv = [], idx = [], top = [];
  for (let i = 0; i <= nx; i++) {
    const t = i / nx, h = halfHeight(S, t), x = (0.5 - t) * S.aspect;
    for (let j = 0; j <= ny; j++) {
      pos.push(x, (j / ny - 0.5) * 2 * h, 0);
      uv.push(1 - t, j / ny);
      top.push(h);
    }
  }
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      const a = i * (ny + 1) + j, b = a + ny + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  mesh.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  mesh.setAttribute("aTop", new THREE.Float32BufferAttribute(top, 1));
  mesh.setIndex(idx);
  return { mesh };
}

const SWIM = `
uniform float uTime, uSeed, uAspect, uAmp, uFreq;
vec3 swim(vec3 p){
  float k = clamp(0.5 - p.x / uAspect, 0., 1.);
  float wave = sin(uTime * uFreq + uSeed - k * 4.);
  p.y += wave * uAmp * uAspect * (0.25 * k + 0.9 * k * k);
  p.z += wave * 0.03 * k;
  return p;
}`;
const FISH_VS = `${SWIM}
uniform float uFlip; attribute float aTop; varying vec2 vUv, vPos, vW; varying float vTop;
void main(){ vTop = aTop; vPos = position.xy; vUv = vec2(mix(uv.x, 1. - uv.x, uFlip), uv.y);
  vec3 sp = swim(position); vW = (modelMatrix * vec4(sp, 1.)).xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(sp, 1.); }`;
const FISH_FS = `${CAUSTIC_GLSL}${RAYS_GLSL}
uniform float uTime, uCaus, uRays, uCDepth;
uniform sampler2D uMap, uEyeMap;
uniform float uHasEyeImage; uniform vec3 uWash, uInk, uMouth; uniform vec2 uEye;
uniform float uWashAmt, uGrain, uSeed, uDark, uAspect, uEyeR; varying vec2 vUv, vPos, vW; varying float vTop;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main(){
  float ax = uAspect * .5 - uMouth.x, mx = clamp((vPos.x - ax) / uMouth.x, 0., 1.);
  float r = uMouth.z < .5 ? uMouth.y * mx : uMouth.y;
  float md = length(vec2(max(ax - vPos.x, 0.), vPos.y));
  if (md < r) discard;
  vec3 c = texture2D(uMap, vUv).rgb; float l = dot(c, vec3(.299, .587, .114));
  vec3 col = mix(vec3(l), c, .35); col = mix(col, col * uWash * 1.7, uWashAmt);
  float e = min(min(vUv.x, 1. - vUv.x), min(vUv.y, 1. - vUv.y));
  col *= mix(.72, 1., smoothstep(0., .14, e));
  col += (hash(floor(gl_FragCoord.xy * .5) + uSeed) - .5) * uGrain;
  col = mix(col * .4, col, smoothstep(r, r + .014, md));
  if (uHasEyeImage > 0.5) {
      vec2 eyeUv = (vPos - uEye) / (2.0 * uEyeR) + 0.5;

      float inside =
          step(0.0, eyeUv.x) *
          step(0.0, eyeUv.y) *
          step(eyeUv.x, 1.0) *
          step(eyeUv.y, 1.0);

      vec4 eyeTex = texture2D(uEyeMap, eyeUv);

      col = mix(col, eyeTex.rgb, eyeTex.a * inside);
  } else {
      float d = length(vPos - uEye);
      col *= mix(.78, 1., smoothstep(uEyeR * 1.1, uEyeR * 1.5, d));
      col = mix(col, vec3(.5, .4, .22), 1. - smoothstep(uEyeR * .92, uEyeR, d));
      col = mix(col, uInk, 1. - smoothstep(uEyeR * .5, uEyeR * .58, d));
      col = mix(col, vec3(.95), .8 * (1. - smoothstep(uEyeR * .1, uEyeR * .16, length(vPos - uEye - vec2(-.25, .3) * uEyeR))));
  }
  float tm = 1. - smoothstep(0., uCDepth, vTop - vPos.y), cz = tm > .01 && uCaus > .001 ? caustic(vW, uTime) * tm : 0.;
  vec3 lit = col * (1. - uDark) * (1. + .35 * rays(vW, uTime) * uRays);
  gl_FragColor = vec4(lit + vec3(.8, 1., 1.) * cz * .6 * uCaus, 1.); }`;
const LINE_VS = `${SWIM} varying vec2 vW;
void main(){ vec3 sp = swim(position); vW = (modelMatrix * vec4(sp, 1.)).xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(sp, 1.); }`;
const LINE_FS = `uniform vec3 uInk; void main(){ gl_FragColor = vec4(uInk, 1.); }`;

const FADE_GLSL = `uniform float uFade; bool gone(){ return fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) > uFade; }`;
const fade = (fs) => FADE_GLSL + fs.replace(/void main\(\)\s*\{/, "void main(){ if (uFade < .999 && gone()) discard;");

const HULL_FS = `uniform vec3 uInk, uMouth; uniform vec2 uScale; uniform float uAspect, uLine; varying vec2 vPos;
void main(){
  vec2 q = vPos * uScale; float ax = uAspect * .5 - uMouth.x, mx = clamp((q.x - ax) / uMouth.x, 0., 1.);
  float r = uMouth.z < .5 ? uMouth.y * mx : uMouth.y;
  if (length(vec2(max(ax - q.x, 0.), q.y)) < r - uLine) discard;
  gl_FragColor = vec4(uInk, 1.); }`;

const FINS = {
  sharp: [[-0.5, 0], [0.5, 0], [-0.25, 1]],
  flat: [[-0.5, 0], [-0.32, 0.5], [0.32, 0.5], [0.5, 0]],
  sail: Array.from({ length: 9 }, (_, i) => [-Math.cos((i / 8) * Math.PI) * 0.5, Math.sin((i / 8) * Math.PI)]),
  spiky: [[-0.5, 0], [-0.35, 1], [-0.2, 0.35], [0, 0.9], [0.15, 0.3], [0.35, 0.75], [0.5, 0]],
};
const FIN_FS = `${CAUSTIC_GLSL}${RAYS_GLSL}
uniform vec3 uCol; uniform float uDark, uTime, uCaus, uRays, uTop; varying vec2 vW;
void main(){
  vec3 lit = uCol * (1. - uDark) * (1. + .35 * rays(vW, uTime) * uRays);
  float cz = uTop > .5 && uCaus > .001 ? caustic(vW, uTime) : 0.;
  gl_FragColor = vec4(lit + vec3(.8, 1., 1.) * cz * .5 * uCaus, 1.); }`;

function dominantColor(c) {
  const N = 32, t = Object.assign(document.createElement("canvas"), { width: N, height: N }), g = t.getContext("2d");
  g.drawImage(c, 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N).data, n = new Float32Array(4096), sum = new Float32Array(4096 * 3);
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    n[k]++;
    sum[k * 3] += d[i];
    sum[k * 3 + 1] += d[i + 1];
    sum[k * 3 + 2] += d[i + 2];
  }
  const around = (k, fn) => {
    for (let a = -1; a <= 1; a++)
      for (let e = -1; e <= 1; e++)
        for (let f = -1; f <= 1; f++) {
          const R = (k >> 8) + a, G = ((k >> 4) & 15) + e, B = (k & 15) + f;
          if (R >= 0 && R < 16 && G >= 0 && G < 16 && B >= 0 && B < 16) fn((R << 8) | (G << 4) | B);
        }
  };
  let best = 0, score = -1;
  for (let k = 0; k < 4096; k++) {
    if (!n[k]) continue;
    let s = 0;
    around(k, (j) => (s += n[j]));
    if (s > score) {
      score = s;
      best = k;
    }
  }
  let cnt = 0, r = 0, gr = 0, b = 0;
  around(best, (j) => {
    cnt += n[j];
    r += sum[j * 3];
    gr += sum[j * 3 + 1];
    b += sum[j * 3 + 2];
  });
  return cnt ? new THREE.Color(`rgb(${Math.round(r / cnt)},${Math.round(gr / cnt)},${Math.round(b / cnt)})`) : new THREE.Color("#888888");
}

function bodyTone(c, wash) {
  if (CONFIG.style.finColor !== "fish") return c;
  const l = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b, a = CONFIG.style.washStrength;
  const m = (v, w) => {
    const x = l + (v - l) * 0.35;
    return Math.min(1, x * (1 - a) + x * w * 1.7 * a);
  };
  return new THREE.Color(m(c.r, wash.r), m(c.g, wash.g), m(c.b, wash.b));
}

function mouthFor(S, rand) {
  const type = Math.floor(rand() * 3), a = S.aspect;
  const [len, w] = [[0.11 * a, 0.026], [0.05 * a, 0.05], [0.14 * a, 0.022]][type];
  return new THREE.Vector3(len, Math.min(w, S.belly * 0.15), type);
}

const sharkArt = (g) => {
  g.canvas.width = 256;
  g.canvas.height = 112;
  g.fillStyle = "#6d7f88";
  g.beginPath();
  g.moveTo(250, 64);
  g.quadraticCurveTo(150, 20, 60, 52);
  g.lineTo(6, 22);
  g.lineTo(22, 60);
  g.lineTo(4, 100);
  g.lineTo(62, 70);
  g.quadraticCurveTo(150, 100, 250, 64);
  g.fill();
  g.beginPath();
  g.moveTo(120, 38);
  g.lineTo(150, 4);
  g.lineTo(165, 40);
  g.fill();
  g.fillStyle = "#10181c";
  g.beginPath();
  g.arc(205, 54, 3.5, 0, 7);
  g.fill();
};

const SHARK_FS = `${CAUSTIC_GLSL}${RAYS_GLSL}
uniform sampler2D uMap; uniform float uDark, uTime, uCaus, uRays; varying vec2 vUv, vW;
void main(){
  vec4 c = texture2D(uMap, vUv); if (c.a < .05) discard;
  float dep = 1.;
  if (uCaus > .001) {
    for (int i = 1; i <= 12; i++) {
      vec2 q = vUv + vec2(0., float(i) * .03);
      if (q.y > 1. || texture2D(uMap, q).a < .05) { dep = float(i - 1) / 12.; break; }
    }
  }
  float cz = dep < .99 ? caustic(vW, uTime) * (1. - dep) : 0.;
  vec3 lit = c.rgb * (1. - uDark) * (1. + .35 * rays(vW, uTime) * uRays);
  gl_FragColor = vec4(lit + vec3(.8, 1., 1.) * cz * .5 * uCaus * c.a, c.a); }`;
const BUB_VS = `attribute float aSize; uniform float uScale;
void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.); gl_PointSize = aSize * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`;
const BUB_FS = `uniform sampler2D uMap; uniform float uDark;
void main(){
  vec4 c = texture2D(uMap, gl_PointCoord);
  gl_FragColor = vec4(c.rgb * (1. - uDark), min(1.0, c.a * 0.2));
}`;
const ring = (g) => {
  g.strokeStyle = "rgba(255,255,255,.9)";
  g.lineWidth = 4;
  g.beginPath();
  g.arc(32, 32, 26, 0, 7);
  g.stroke();
  g.fillStyle = "rgba(255,255,255,.12)";
  g.fill();
  g.fillStyle = "rgba(255,255,255,.8)";
  g.fillRect(20, 18, 8, 4);
};

export class Aquarium {
  constructor(scene) {
    this.scene = scene;
    this.fish = [];
    this.sets = [];
    this.uTime = SHARED.uTime;
    this.bx = 3;
    this.aspect = 1;
    this.ptr = null;
    this.frontActive = false;
  }

  resize(aspect) {
    this.aspect = aspect;
    this.bx = Math.tan(Math.PI / 8) * 6 * aspect + 0.8;
  }

  pickZ() {
    const F = CONFIG.fish;
    return Math.random() < F.frontChance ? lerp(3, 3.6, Math.random()) : lerp(F.depth[0], F.depth[1], Math.random());
  }

  async build() {
    const F = CONFIG.fish, P = CONFIG.palette, ST = CONFIG.style, rand = rng(CONFIG.seed);
    const canvases = await Promise.all(CONFIG.fishImages.map((u, i) => loadImageCanvas(u, CONFIG.performance.maxTextureSize, i)));
    const textures = canvases.map(mkTex);
    const eyeCanvas = await loadImageCanvas(
      F.eye.image || CONFIG.fishImages[0],
      CONFIG.performance.maxTextureSize
    );
    const eyeTexture = mkTex(eyeCanvas);
    const hasEyeImage = F.eye.image && !eyeCanvas.failed ? 1 : 0;
    this.photoUrls = canvases.map((c, i) => (c.failed ? c.toDataURL() : CONFIG.fishImages[i]));
    const accents = canvases.map((c) => {
      try {
        return dominantColor(c);
      } catch {
        return new THREE.Color("#8a9a96");
      }
    });
    const geos = Object.fromEntries(F.shapes.map((k) => [k, buildFishGeometry(FishShapes[k], F.segments)]));
    for (let i = 0; i < F.count; i++) {
      const key = F.shapes[Math.floor(rand() * F.shapes.length)], S = FishShapes[key];
      const dir = rand() < 0.5 ? -1 : 1, size = lerp(F.size[0], F.size[1], rand()), speed = lerp(F.speed[0], F.speed[1], rand());
      const u = {
        uFade: { value: 1 },
        uTime: this.uTime,
        uSeed: { value: rand() * 6.28 },
        uAspect: { value: S.aspect },
        uAmp: { value: F.wiggle },
        uFreq: { value: F.wiggleSpeed * (0.7 + (0.6 * (speed - F.speed[0])) / (F.speed[1] - F.speed[0])) },
      };
      const ink = new THREE.Color(P.ink);
      const wash = new THREE.Color(P.wash[Math.floor(rand() * P.wash.length)]);
      const mouth = mouthFor(S, rand), eyeR = { value: Math.max(0.025, S.belly * 0.085) };
      const body = new THREE.Mesh(
        geos[key].mesh,
        new THREE.ShaderMaterial({
          uniforms: {
            ...u,
            uFlip: { value: dir < 0 ? 1 : 0 },
            uMap: { value: textures[i % textures.length] },
            uInk: { value: ink },
            uDark: SHARED.uDarkFish,
            uEye: {
              value: new THREE.Vector2(
                S.aspect * F.eye.position[0],
                S.belly * F.eye.position[1]
              )
            },
            uEyeR: {
              value: Math.max(0.025, S.belly * F.eye.size)
            },
            uEyeMap: { value: eyeTexture },
            uHasEyeImage: { value: hasEyeImage },
            uCaus: SHARED.uCaus,
            uRays: SHARED.uRays,
            uCSize: SHARED.uCSize,
            uCDepth: SHARED.uCDepth,
            uMouth: { value: mouth },
            uWash: { value: wash },
            uWashAmt: { value: ST.washStrength },
            uGrain: { value: ST.grain },
          },
          vertexShader: FISH_VS,
          fragmentShader: fade(FISH_FS),
          side: THREE.DoubleSide,
        })
      );
      const sx = 1 + (2 * ST.outline) / S.aspect, sy = 1 + ST.outline / S.belly;
      const u2 = { ...u, uAmp: { value: F.wiggle / sy } };
      const hull = new THREE.Mesh(
        geos[key].mesh,
        new THREE.ShaderMaterial({
          uniforms: {
            ...u2,
            uFlip: { value: 0 },
            uInk: { value: ink },
            uMouth: { value: mouth },
            uScale: { value: new THREE.Vector2(sx, sy) },
            uLine: { value: ST.outline },
          },
          vertexShader: FISH_VS,
          fragmentShader: fade(HULL_FS),
          side: THREE.DoubleSide,
        })
      );
      hull.scale.set(sx, sy, 1);
      hull.position.z = -0.006;
      const y = (rand() * 2 - 1) * F.heightRange, group = new THREE.Group();
      group.add(hull, body, ...this.makeFins(S, u, u2, [sx, sy], bodyTone(accents[i % accents.length], wash), rand));
      group.position.set((rand() * 2 - 1) * this.bx, y, this.pickZ());
      group.scale.set(dir * size, size, size);
      this.scene.add(group);
      this.fish.push({
        group,
        dir,
        y,
        phase: rand() * 6.28,
        speed,
        size,
        fade: u.uFade,
        oy: 0,
        r: Math.max(0.3, S.aspect * size * 0.4),
        photo: i % textures.length,
        eyeR,
        eyeBase: eyeR.value,
        amps: [[u.uAmp, F.wiggle], [u2.uAmp, F.wiggle / sy]],
        captured: false,
      });
    }
    await Promise.all([
      this.buildShark(rand).catch((e) => console.warn("shark skipped:", e)),
      this.buildBubbles(rand).catch((e) => console.warn("bubbles skipped:", e)),
    ]);
  }

  makeFins(S, u, u2, [sx, sy], color, rand) {
    const out = [], types = Object.keys(FINS), col = color.clone().multiplyScalar(0.9), ink = new THREE.Color(CONFIG.palette.ink);
    const edge = (x) => halfHeight(S, 0.5 - x / S.aspect);
    for (const sign of [1, -1]) {
      const pts = FINS[types[Math.floor(rand() * types.length)]];
      const cx = S.aspect * (sign > 0 ? 0.06 : -0.02), k = sign > 0 ? 1 : 0.6;
      const fl = Math.max(0.18, S.aspect * 0.26) * k, fh = S.belly * (0.5 + rand() * 0.5) * k, embed = 0.05;
      const P = pts.map(([px, py]) => {
        const x = cx + px * fl;
        return new THREE.Vector2(x - py * (S.finLean || 0) * fl, sign * (edge(x) - embed + py * fh));
      });
      for (let i = 1; i < 6; i++) {
        const x = cx + (0.5 - i / 6) * fl;
        P.push(new THREE.Vector2(x, sign * (edge(x) - embed)));
      }
      const geo = new THREE.ShapeGeometry(new THREE.Shape(P));
      geo.translate(0, 0, -0.003);
      const fin = new THREE.Mesh(
        geo,
        new THREE.ShaderMaterial({
          uniforms: { ...u, uCol: { value: col }, uDark: SHARED.uDarkFish, uCaus: SHARED.uCaus, uRays: SHARED.uRays, uCSize: SHARED.uCSize, uTop: { value: sign > 0 ? 1 : 0 } },
          vertexShader: LINE_VS,
          fragmentShader: fade(FIN_FS),
          side: THREE.DoubleSide,
        })
      );
      const hull = new THREE.Mesh(
        geo,
        new THREE.ShaderMaterial({
          uniforms: { ...u2, uInk: { value: ink } },
          vertexShader: LINE_VS,
          fragmentShader: fade(LINE_FS),
          side: THREE.DoubleSide,
        })
      );
      hull.scale.set(sx, sy, 1);
      hull.position.z = -0.003;
      out.push(hull, fin);
    }
    return out;
  }

  async buildShark(rand) {
    const K = CONFIG.shark, F = CONFIG.fish;
    if (!K || !K.image) return;
    const c = await loadImageCanvas(K.image, 512, 0, sharkArt);
    const H = K.height, W = (H * c.width) / c.height, dir = rand() < 0.5 ? -1 : 1, uF = { value: 1 };
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uFade: uF,
        uTime: this.uTime,
        uSeed: { value: 1 },
        uAspect: { value: W },
        uAmp: { value: F.wiggle * 0.6 },
        uFreq: { value: F.wiggleSpeed * 0.6 },
        uFlip: { value: K.facesRight ? 0 : 1 },
        uMap: { value: mkTex(c) },
        uDark: SHARED.uDarkFish,
        uCaus: SHARED.uCaus,
        uRays: SHARED.uRays,
        uCSize: SHARED.uCSize,
      },
      vertexShader: FISH_VS,
      fragmentShader: fade(SHARK_FS),
      transparent: true,
      side: THREE.DoubleSide,
    });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.PlaneGeometry(W, H, 16, 4), mat));
    group.position.set((rand() * 2 - 1) * this.bx, K.y, K.depth);
    group.scale.set(dir, 1, 1);
    this.scene.add(group);
    this.fish.push({ group, dir, y: K.y, phase: 0, speed: K.speed, fixedZ: true, fade: uF, oy: 0, captured: false });
  }

  async buildBubbles(rand) {
    const B = CONFIG.bubbles, per = Math.ceil(B.count / B.images.length);
    const imgs = await Promise.all(B.images.map((u, i) => loadImageCanvas(u, 128, i, ring)));
    for (const c of imgs) {
      const pos = new Float32Array(per * 3), size = new Float32Array(per), lim = [], sp = [];
      for (let i = 0; i < per; i++) {
        const z = lerp(B.depth[0], B.depth[1], rand()), k = (6 - z) / 6;
        lim.push(3 * k + 0.3);
        sp.push(0.12 + rand() * 0.3);
        pos.set([(rand() * 2 - 1) * this.bx * k, (rand() * 2 - 1) * lim[i], z], i * 3);
        size[i] = lerp(B.size[0], B.size[1], Math.pow(rand(), 2));
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
      const pts = new THREE.Points(
        geo,
        new THREE.ShaderMaterial({
          uniforms: { uMap: { value: mkTex(c) }, uScale: SHARED.uScale, uDark: SHARED.uDarkPart },
          vertexShader: BUB_VS,
          fragmentShader: BUB_FS,
          transparent: true,
          depthWrite: false,
        })
      );
      pts.frustumCulled = false;
      this.scene.add(pts);
      this.sets.push({ pts, lim, sp, size0: size.slice(), pop: new Float32Array(per) });
    }
  }

  update(dt, camY = 0) {
    const t = (this.uTime.value += dt), R = 1.1;
    this.frontActive = false;
    if (this.cap) this.stepCapture(dt);
    for (const f of this.fish) {
      const g = f.group, vw = Math.tan(Math.PI / 8) * (6 - g.position.z) * this.aspect;
      if (f.dead > 0) {
        f.dead -= dt;
        if (f.dead <= 0) {
          g.visible = true;
          g.position.x = -f.dir * (vw + 1.2);
        }
        continue;
      }
      const base = camY * 0.92 + f.y + Math.sin(t * 0.6 + f.phase) * 0.12;
      if (f.captured) {
        f.oy = g.position.y - base;
        continue;
      }
      if (f.boost > 0) {
        f.boost = Math.max(0, f.boost - dt / CONFIG.fish.runDuration);
        for (const [u, b] of f.amps) u.value = b * (1 + 1.4 * f.boost);
      }
      g.position.x += f.dir * f.speed * (1 + CONFIG.fish.runSpeed * (f.boost || 0)) * dt;
      if (g.position.x * f.dir > vw + 1.2) {
        g.position.x = -f.dir * (vw + 1.2);
        if (!f.fixedZ) g.position.z = this.pickZ();
        if (f.scared) {
          f.scared = false;
          f.eyeR.value = f.eyeBase;
        }
      }
      f.fade.value = THREE.MathUtils.clamp((vw - Math.abs(g.position.x)) / 1.0, 0, 1);
      if (this.ptr && this.ptr.d.z < -1e-3) {
        const [px, py] = this.pointAt(g);
        const dx = g.position.x - px, dy = base + f.oy - py, d = Math.hypot(dx, dy);
        if (d < R && d > f.r * 0.7) {
          const s = 0.45 * (1.2 - d / R);
          g.position.x += (dx / d) * s * dt;
          f.oy += (dy / d) * s * dt;
        }
      }
      f.oy = THREE.MathUtils.clamp(f.oy * (1 - Math.min(1, dt * 0.15)), -2.5, 2.5);
      g.position.y = base + f.oy;
      g.rotation.z = (Math.cos(t * 0.6 + f.phase) * 0.06 + f.oy * 0.12) * f.dir;
      if (g.position.z > 2.6 && f.fade.value > 0.05) this.frontActive = true;
    }
    for (const s of this.sets) {
      s.pts.position.y = camY;
      const p = s.pts.geometry.attributes.position, sz = s.pts.geometry.attributes.aSize;
      for (let i = 0; i < p.count; i++) {
        if (s.pop[i] > 0) {
          s.pop[i] -= dt;
          if (s.pop[i] <= 0) {
            p.setY(i, -s.lim[i]);
            sz.setX(i, s.size0[i]);
          } else sz.setX(i, s.pop[i] > 0.94 ? s.size0[i] * 1.6 : 0);
          continue;
        }
        let y = p.getY(i) + s.sp[i] * dt;
        if (y > s.lim[i]) {
          y = -s.lim[i];
          if (this.onBubble && Math.random() < CONFIG.audio.bubbleChance) this.onBubble();
        }
        p.setY(i, y);
        p.setX(i, p.getX(i) + Math.sin(t * 1.2 + i) * 0.002);
      }
      p.needsUpdate = true;
      sz.needsUpdate = true;
    }
  }

  pointAt(g) {
    const k = (g.position.z - this.ptr.o.z) / this.ptr.d.z;
    return [this.ptr.o.x + this.ptr.d.x * k, this.ptr.o.y + this.ptr.d.y * k];
  }

  hit() {
    if (!this.ptr || this.cap || this.ptr.d.z > -1e-3) return null;
    let best = null, bd = Infinity;
    for (const f of this.fish) {
      if (f.photo === undefined || f.captured || f.fade.value < 0.5) continue;
      const [px, py] = this.pointAt(f.group), d = Math.hypot(f.group.position.x - px, f.group.position.y - py);
      if (d < f.r * 1.3 && d < bd) {
        bd = d;
        best = f;
      }
    }
    return best;
  }

  capture(f) {
    if (!this.ptr || this.cap) return;
    const [hx, hy] = this.pointAt(f.group);
    this.cap = { f, t: 0, hx, hy, shown: false };
    f.captured = true;
    if (this.onSquish) this.onSquish();
  }

  stepCapture(dt) {
    const c = this.cap, f = c.f, g = f.group, s = f.size;
    c.t += dt;
    const grab = Math.min(1, c.t / 0.35), sq = Math.sin(grab * Math.PI), wide = Math.min(1, c.t / 0.25);
    const sh = c.t > 0.3 ? Math.sin(c.t * 22) * Math.min(1, (c.t - 0.3) * 3) : 0;
    const k = Math.min(1, dt * 10);
    g.position.x += (c.hx + sh * 0.012 - g.position.x) * k;
    g.position.y += (c.hy - g.position.y) * k;
    g.scale.set(f.dir * s * (1 + 0.22 * sq), s * (1 - 0.22 * sq), s);
    g.rotation.z += (sh * 0.07 * f.dir - g.rotation.z) * k;
    f.eyeR.value = f.eyeBase * (1 + 1.4 * wide);
    for (const [u, b] of f.amps) u.value = b * (1 + 1.2 * wide);
    if (c.t > 1.1 && !c.shown) {
      c.shown = true;
      if (this.onCapture) this.onCapture(f);
    }
  }

  release() {
    const c = this.cap;
    if (!c) return;
    const f = c.f, g = f.group;
    g.scale.set(f.dir * f.size, f.size, f.size);
    g.rotation.z = 0;
    f.captured = false;
    f.scared = true;
    f.boost = 1;
    this.cap = null;
  }

  vanish(f) {
    const g = f.group;
    g.visible = false;
    g.scale.set(f.dir * f.size, f.size, f.size);
    g.rotation.z = 0;
    f.eyeR.value = f.eyeBase;
    for (const [u, b] of f.amps) u.value = b;
    f.captured = false;
    f.scared = false;
    f.boost = 0;
    f.dead = 3;
    this.cap = null;
  }

  photoSrc(f) {
    return this.photoUrls[f.photo];
  }

  popBubble() {
    if (!this.ptr || this.ptr.d.z > -1e-3) return false;
    let best = null, bd = Infinity;
    for (const s of this.sets) {
      const p = s.pts.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        if (s.pop[i] > 0) continue;
        const k = (p.getZ(i) - this.ptr.o.z) / this.ptr.d.z;
        const px = this.ptr.o.x + this.ptr.d.x * k, py = this.ptr.o.y + this.ptr.d.y * k;
        const d = Math.hypot(p.getX(i) - px, p.getY(i) + s.pts.position.y - py);
        if (d < Math.max(0.12, s.size0[i] * 0.65) && d < bd) {
          bd = d;
          best = [s, i];
        }
      }
    }
    if (!best) return false;
    best[0].pop[best[1]] = 1;
    return true;
  }
}
