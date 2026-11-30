import * as THREE from "three";

export const CAUSTIC_GLSL = `
uniform float uCSize;
vec2 h22(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
float causticW(vec2 p, float t, float bw){
  p /= uCSize;
  vec2 q = p + .06 * vec2(sin(p.y * 3.1 + t * .5), sin(p.x * 2.7 - t * .4));
  vec2 wp = q * 3.2 + .4 * vec2(sin(q.y * 2.24 + t * .5), sin(q.x * 2.24 - t * .4));
  vec2 c = floor(wp), f = wp - c;
  float F1 = 9., F2 = 9.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j)), o = .5 + .5 * sin(t * .6 + 6.2831 * h22(c + g));
    float d = length(g + o - f);
    if (d < F1) { F2 = F1; F1 = d; } else F2 = min(F2, d);
  }
  float e = F2 - F1;
  float m = .6 + .4 * sin(p.x * 4.3 + p.y * 3.7 + t * .8) * sin(p.x * 2.1 - p.y * 5.3 - t * .5);
  float core = pow(1. - clamp(e / (.10 * bw), 0., 1.), 2.), glow = pow(1. - clamp(e / (.30 * bw), 0., 1.), 1.2);
  return clamp((core * .95 + glow * .22) * (.5 + .5 * m), 0., 1.);
}
float caustic(vec2 p, float t){ return causticW(p, t, 1.); }`;

const SMOOTH_GLSL = `
float causticSmooth(vec2 p, float t){
  p /= uCSize;
  float hxx = 0., hyy = 0., hxy = 0.;
  for (int i = 0; i < 4; i++) {
    float fi = float(i), ang = fi * 2.399 + .4, km = 3.6 + fi * 1.7;
    vec2 d = vec2(cos(ang), sin(ang));
    float s = sin(km * dot(d, p) + t * (.55 + fi * .31) + fi * 1.9) * .3;
    hxx -= s * d.x * d.x; hyy -= s * d.y * d.y; hxy -= s * d.x * d.y;
  }
  float det = (1. + hxx) * (1. + hyy) - hxy * hxy;
  return pow(.12 / (abs(det) + .12), 1.6);
}`;

export const RAYS_GLSL = `
float rays(vec2 p, float t){
  float s = 0.;
  for (int i = 0; i < 8; i++) {
    float fi = float(i), h = fract(sin(fi * 91.7 + 3.1) * 43758.5453), h2 = fract(sin(fi * 57.3 + 8.9) * 24634.6345);
    float w = .12 + .55 * h2 * h2;
    float c = (h * 2. - 1.) * 5.5 + sin(t * (.05 + .04 * h2) + fi * 2.) * .8;
    float sl = .3 + .1 * sin(t * .07 + fi);
    float x = mod(p.x + p.y * sl - c + 6., 12.) - 6.;
    float tw = .55 + .45 * sin(t * (.3 + .2 * h) + fi * 1.7);
    s += (1. - smoothstep(0., w, abs(x))) * tw * (.35 + .65 * h2);
  }
  return clamp(s, 0., 1.);
}`;

const VERT = `varying vec2 vN; void main(){ vN = position.xy; gl_Position = vec4(position.xy, 0., 1.); }`;

const layer = (scene, uniforms, fragmentShader, order) => {
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader,
    transparent: false,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  scene.add(mesh);
  return mesh;
};

export const floorArt = (g) => {
  const c = g.canvas;
  c.width = 800;
  c.height = 240;
  g.fillStyle = "#b9a27a";
  g.beginPath();
  g.moveTo(0, 240);
  g.lineTo(0, 144);
  for (let x = 0; x <= 800; x += 40) g.lineTo(x, 120 + Math.sin(x * 0.02) * 24);
  g.lineTo(800, 240);
  g.fill();
};

export class FloorLayer {
  constructor(scene, shared) {
    this.u = {
      uMap: { value: null },
      uTime: shared.uTime,
      uCamY: shared.uCamY,
      uAsp: shared.uAsp,
      uStr: { value: 1 },
      uBlur: { value: 3 },
      uFloorDepth: { value: 0.35 },
      uCSize: shared.uCSize,
      uFloorTop: { value: -3 },
      uFloorH: { value: 0.3 },
      uFloorW: { value: 1 },
    };
    this.aspect = 0;
    this.mesh = layer(
      scene,
      this.u,
      `${CAUSTIC_GLSL}${SMOOTH_GLSL}
uniform sampler2D uMap; uniform float uTime, uCamY, uAsp, uStr, uBlur, uFloorDepth, uFloorTop, uFloorH, uFloorW; varying vec2 vN;
void main(){
  float u = ((vN.x * .5 + .5) - (1. - uFloorW) * .5) / uFloorW;
  float v = (vN.y - (uFloorTop - 2. * uFloorH)) / (2. * uFloorH);
  if (u < 0. || u > 1. || v < 0. || v > 1.) discard;
  vec4 c = texture2D(uMap, vec2(u, v));
  if (c.a < .02) discard;
  float jit = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453), dep = 1.;
  for (int i = 1; i <= 20; i++) {
    vec2 q = vec2(u, v + (float(i) - jit) * uFloorDepth / 20.);
    if (q.y > 1. || texture2D(uMap, q).a < .05) { dep = clamp((float(i) - jit) / 20., 0., 1.); break; }
  }
  float k = uStr * (1. - dep);
  if (k < .002) { gl_FragColor = c; return; }
  vec2 p = vec2(vN.x * uAsp, vN.y) * 3.3 + vec2(0., uCamY);
  float I = clamp(.55 * causticW(p, uTime, uBlur) + .8 * causticSmooth(p, uTime), 0., 1.);
  vec3 col = c.rgb * (1. - (1. - I) * .24 * k) + vec3(.85, 1., 1.) * I * I * .07 * k;
  gl_FragColor = vec4(col, c.a); }`,
      -10
    );
    this.mesh.visible = false;
  }

  setImage(canvas) {
    const t = new THREE.CanvasTexture(canvas);
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    this.u.uMap.value = t;
    this.aspect = canvas.width / canvas.height;
    this.mesh.visible = true;
}

  update(w, h, p, depthScreens, strength, blur, depth, yOffset = 0) {
    if (!this.aspect) return;

    const hp = Math.max(h, w / this.aspect);
    const fh = hp / h;
    const fw = (hp * this.aspect) / w;

    this.u.uFloorH.value = fh;
    this.u.uFloorW.value = fw;

    this.u.uFloorTop.value =
      -1 + 2 * (fh - (depthScreens - 1) * (1 - p))
      + (2 * yOffset) / h;

    this.u.uStr.value = strength;
    this.u.uBlur.value = blur;
    this.u.uFloorDepth.value = depth;
  }
}

export class RayLayer {
  constructor(scene, shared) {
    this.mesh = layer(
      scene,
      { uTime: shared.uTime, uCamY: shared.uCamY, uAsp: shared.uAsp, uRays: shared.uRays },
      `${RAYS_GLSL}
uniform float uTime, uCamY, uAsp, uRays; varying vec2 vN;
void main(){
  if (uRays < .001) discard;
  vec2 p = vec2(vN.x * uAsp, vN.y) * 3.3 + vec2(0., uCamY);
  gl_FragColor = vec4(1., .96, .84, rays(p, uTime) * .5 * uRays); }`,
      -11
    );
  }
}
