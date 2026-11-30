import * as THREE from "three";
import { CONFIG } from "./config.js";
import { loadImageCanvas, mkTex, SHARED } from "./fish.js";
import { RAYS_GLSL } from "./caustics.js";

const lerp = (a, b, t) => a + (b - a) * t;

const VS = `attribute float aSize, aSpin; uniform float uScale, uTime; varying float vA; varying vec2 vW;
void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.); vW = (modelMatrix * vec4(position, 1.)).xy; gl_PointSize = aSize * uScale / -mv.z; vA = aSpin * uTime; gl_Position = projectionMatrix * mv; }`;
const FS = `${RAYS_GLSL}
uniform sampler2D uMap; uniform float uDark, uAlpha, uTime, uRays; varying float vA; varying vec2 vW;
void main(){
  vec2 p = gl_PointCoord - .5; float c = cos(vA), s = sin(vA);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y) + .5;
  if (p.x < 0. || p.x > 1. || p.y < 0. || p.y > 1.) discard;
  vec4 t = texture2D(uMap, p);
  vec3 lit = t.rgb * (1. - uDark) * (1. + .7 * rays(vW, uTime) * uRays);
  gl_FragColor = vec4(lit, t.a * uAlpha); }`;

const petalArt = (hue) => (g) => {
  const gr = g.createRadialGradient(32, 40, 4, 32, 32, 30);
  gr.addColorStop(0, hue[0]);
  gr.addColorStop(1, hue[1]);
  g.fillStyle = gr;
  g.beginPath();
  g.moveTo(32, 4);
  g.bezierCurveTo(60, 14, 56, 54, 32, 60);
  g.bezierCurveTo(8, 54, 4, 14, 32, 4);
  g.fill();
  g.strokeStyle = "rgba(90,10,30,.35)";
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(32, 12);
  g.quadraticCurveTo(34, 34, 32, 54);
  g.stroke();
};

export class Petals {
  constructor(scene) {
    this.scene = scene;
    this.sets = [];
    this.alpha = { value: 0 };
    this.on = false;
  }

  async build(rand, bx) {
    const P = CONFIG.petals, per = Math.ceil(P.count / P.images.length);
    const hues = [["#d94a63", "#7d1230"], ["#f08aa0", "#b03355"]];
    const imgs = await Promise.all(P.images.map((u, i) => loadImageCanvas(u, 128, i, petalArt(hues[i % hues.length]))));
    for (const c of imgs) {
      const pos = new Float32Array(per * 3), size = new Float32Array(per), spin = new Float32Array(per);
      const lim = [], sp = [], ph = [];
      for (let i = 0; i < per; i++) {
        const z = lerp(P.depth[0], P.depth[1], rand()), k = (6 - z) / 6;
        lim.push(3 * k + 0.3);
        sp.push(lerp(P.speed[0], P.speed[1], rand()));
        ph.push(rand() * 6.28);
        pos.set([(rand() * 2 - 1) * bx * k, (rand() * 2 - 1) * lim[i], z], i * 3);
        size[i] = lerp(P.size[0], P.size[1], rand());
        spin[i] = (rand() < 0.5 ? -1 : 1) * (0.4 + rand() * 0.9);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
      geo.setAttribute("aSpin", new THREE.BufferAttribute(spin, 1));
      const pts = new THREE.Points(
        geo,
        new THREE.ShaderMaterial({
          uniforms: { uMap: { value: mkTex(c) }, uScale: SHARED.uScale, uTime: SHARED.uTime, uDark: SHARED.uDarkPart, uAlpha: this.alpha, uRays: SHARED.uRays },
          vertexShader: VS,
          fragmentShader: FS,
          transparent: true,
          depthWrite: false,
        })
      );
      pts.frustumCulled = false;
      pts.visible = false;
      this.scene.add(pts);
      this.sets.push({ pts, lim, sp, ph });
    }
  }

  update(dt, camY) {
    this.alpha.value += ((this.on ? 1 : 0) - this.alpha.value) * Math.min(1, dt * 1.2);
    const t = SHARED.uTime.value;
    for (const s of this.sets) {
      s.pts.visible = this.alpha.value > 0.01;
      if (!s.pts.visible) continue;
      s.pts.position.y = camY;
      const p = s.pts.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        let y = p.getY(i) - s.sp[i] * dt;
        if (y < -s.lim[i]) y = s.lim[i];
        p.setY(i, y);
        p.setX(i, p.getX(i) + Math.sin(t * 0.9 + s.ph[i]) * 0.006);
      }
      p.needsUpdate = true;
    }
  }
}
