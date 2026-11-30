import * as THREE from "three";
import { CONFIG } from "./config.js";
import { loadImageCanvas, rng, mkTex, SHARED } from "./fish.js";
import { CAUSTIC_GLSL } from "./caustics.js";

const EASE = {
  quadOut: (t) => 1 - (1 - t) ** 2,
  quintOut: (t) => 1 - (1 - t) ** 5,
  smooth: (t) => t * t * (3 - 2 * t),
};
const ease = (name) => EASE[CONFIG.easing[name]] || EASE.smooth;
const clamp = THREE.MathUtils.clamp;
const MULTI_STYLE = Symbol("multi-canvas-style");

function tiledContext(tiles) {
  return new Proxy({}, {
    get(_, key) {
      if (key === "canvas") return tiles[0]?.canvas;
      if (["createLinearGradient", "createRadialGradient", "createPattern"].includes(key)) {
        return (...args) => {
          const styles = tiles.map((tile) => tile.ctx[key](...args));
          const multi = { [MULTI_STYLE]: styles };
          if (typeof styles[0]?.addColorStop === "function") {
            multi.addColorStop = (...stopArgs) => {
              styles.forEach((style) => style.addColorStop(...stopArgs));
              return multi;
            };
          }
          return multi;
        };
      }
      const first = tiles[0]?.ctx[key];
      if (typeof first === "function") {
        return (...args) => {
          let result;
          tiles.forEach((tile, i) => {
            const value = tile.ctx[key](...args);
            if (i === 0) result = value;
          });
          return result;
        };
      }
      return first;
    },
    set(_, key, value) {
      tiles.forEach((tile, i) => {
        tile.ctx[key] = value && value[MULTI_STYLE] ? value[MULTI_STYLE][i] : value;
      });
      return true;
    },
  });
}

export const VIS_H = 2 * Math.tan(Math.PI / 8) * 3.5;

const quillArt = (g) => {
  g.fillStyle = "#f4efe4";
  g.strokeStyle = "#8a7d68";
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(4, 60);
  g.quadraticCurveTo(10, 30, 58, 4);
  g.quadraticCurveTo(46, 36, 14, 52);
  g.closePath();
  g.fill();
  g.stroke();
  g.beginPath();
  g.moveTo(4, 60);
  g.lineTo(52, 10);
  g.stroke();
  g.fillStyle = "#2b2118";
  g.beginPath();
  g.moveTo(4, 60);
  g.lineTo(9, 52);
  g.lineTo(12, 56);
  g.closePath();
  g.fill();
};

export class Envelope {
  constructor(sound) {
    const E = CONFIG.envelope;
    this.sound = sound;
    this.state = "closed";
    this.t = 0;
    this.time = 0;
    this.group = new THREE.Group();
    this.group.position.z = 0.6;
    this.bodyMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, alphaTest: 0.05 });
    this.flapFrontMat = new THREE.MeshBasicMaterial({ side: THREE.FrontSide, alphaTest: 0.05 });
    this.flapBackMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, alphaTest: 0.05 });
    this.body = new THREE.Mesh(new THREE.PlaneGeometry(E.width, E.height), this.bodyMat);
    this.pivot = new THREE.Group();
    this.pivot.position.set(0, E.height / 2, 0.01);

    const flapGeo = new THREE.PlaneGeometry(E.width, E.height * 0.6);
    this.flapGroup = new THREE.Group();
    this.flapGroup.position.set(E.flapOffsetX || 0, E.flapOffsetY || 0, 0);
    this.flapGroup.scale.setScalar(E.flapScale ?? 1);
    this.flapFront = new THREE.Mesh(flapGeo, this.flapFrontMat);
    this.flapBack = new THREE.Mesh(flapGeo.clone(), this.flapBackMat);
    this.flapFront.position.set(E.flapFrontOffsetX ?? E.flapFrontImageOffsetX ?? 0, -E.height * 0.3 + (E.flapFrontOffsetY ?? E.flapFrontImageOffsetY ?? 0), 0);
    this.flapBack.position.set(E.flapBackOffsetX ?? E.flapBackImageOffsetX ?? 0, -E.height * 0.3 + (E.flapBackOffsetY ?? E.flapBackImageOffsetY ?? 0), 0);
    this.flapFront.scale.setScalar(Math.max(0.001, E.flapFrontScale ?? E.flapFrontImageScale ?? 1));
    this.flapBack.scale.setScalar(Math.max(0.001, E.flapBackScale ?? E.flapBackImageScale ?? 1));

    const seal = new THREE.Mesh(new THREE.CircleGeometry(0.11, 20), new THREE.MeshBasicMaterial({ color: E.seal }));
    seal.position.set(0, -E.height * 0.5, 0.01);
    this.flapGroup.add(this.flapFront, this.flapBack, seal);
    this.pivot.add(this.flapGroup);
    this.group.add(this.body, this.pivot);
  }

  async load() {
    const E = CONFIG.envelope;
    const fill = (g) => {
      g.fillStyle = E.color;
      g.fillRect(0, 0, 64, 64);
    };
    const tri = (g) => {
      g.fillStyle = "#d6c6a4";
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(64, 0);
      g.lineTo(32, 64);
      g.fill();
    };
    const frontUrl = E.flapFrontImage || E.flapImage;
    const backUrl = E.flapBackImage || E.flapImage || frontUrl;
    const [body, front, back] = await Promise.all([
      loadImageCanvas(E.bodyImage, 512, 0, fill),
      loadImageCanvas(frontUrl, 1024, 0, tri),
      loadImageCanvas(backUrl, 1024, 1, tri),
    ]);
    this.bodyMat.map = mkTex(body);
    this.flapFrontMat.map = mkTex(front);
    this.flapBackMat.map = mkTex(back);
    this.flapBackMat.map.wrapT = THREE.RepeatWrapping;
    this.flapBackMat.map.repeat.y = -1;
    this.flapBackMat.map.offset.y = 1;
    this.bodyMat.needsUpdate = this.flapFrontMat.needsUpdate = this.flapBackMat.needsUpdate = true;
  }

  getMouthPosition() {
    this.group.updateMatrixWorld(true);
    return this.group.localToWorld(new THREE.Vector3(0, CONFIG.envelope.height * 0.5 - 0.06, -0.12));
  }

  open() {
    if (this.state === "closed") this.state = "opening";
  }

  update(dt) {
    this.time += dt;
    this.group.rotation.z = Math.sin(this.time * 0.8) * 0.03;
    if (this.state !== "opening") return;
    this.t = Math.min(1, this.t + dt / CONFIG.envelope.openSeconds);
    this.pivot.rotation.x = -ease("envelope")(this.t) * Math.PI * 0.95;
    if (this.t >= 1) this.state = "open";
  }
}

const PAPER_VS = `
uniform float uTime, uFlap, uSway, uH; varying vec2 vUv; varying vec3 vW; varying float vShade;
void main(){
  vUv = uv; vec3 p = position;
  p.x += sin(uTime * .6 - p.y * 1.4) * uSway * clamp((uH * .5 - p.y) / uH, 0., 1.);
  float a = p.x * 4. + uTime * 1.1, b = p.y * 3. - uTime * .8;
  p.z += (sin(a) + sin(b)) * .5 * uFlap;
  vec3 n = normalize(vec3(-cos(a) * uFlap * 24., -cos(b) * uFlap * 18., 1.));
  vShade = dot(n, normalize(vec3(.35, .5, .8)));
  vec4 w = modelMatrix * vec4(p, 1.); vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w; }`;
const PAPER_FS = `${CAUSTIC_GLSL}
uniform float uTime, uCaus;
uniform sampler2D uMap; uniform float uDark, uLight, uLightR; uniform vec2 uLightPos;
varying vec2 vUv; varying vec3 vW; varying float vShade;
void main(){
  vec4 t = texture2D(uMap, vUv);
  float amb = 1. - uDark;
  float spot = (1. - smoothstep(0., uLightR, length(vW.xy - uLightPos))) * uLight;
  vec3 c = t.rgb * (amb * (.8 + .35 * vShade) + spot * (1.1 - amb * .4));
  c = mix(c, c * vec3(1.08, 1., .86), spot);
  c += vec3(.8, .95, 1.) * caustic(vW.xy * 1.4, uTime) * .14 * uCaus;
  gl_FragColor = vec4(c, 1.); }`;

export class Letter {
  constructor(sound) {
    this.sound = sound;
    this.group = new THREE.Group();
    this.state = "hidden";
    this.t = 0;
    this.u = 0;
    this.maxScroll = 0;
    this.fullScroll = 0;
    this.acc = 0;
    this.speedScale = 1;
    this.uni = {
      uMap: { value: null },
      uTime: SHARED.uTime,
      uFlap: { value: CONFIG.paper.flap },
      uSway: { value: CONFIG.paper.sway },
      uH: { value: 2 },
      uDark: SHARED.uDarkPaper,
      uCaus: { value: CONFIG.caustics.strength * CONFIG.caustics.letter },
      uCSize: SHARED.uCSize,
      uLight: { value: 0 },
      uLightPos: { value: new THREE.Vector2() },
      uLightR: { value: CONFIG.depth.spotRadius },
    };
  }

  paintPaper(overlay) {
    const g = this.ctx, { W, H } = this, r = rng(CONFIG.seed + 3);
    g.fillStyle = CONFIG.palette.paper;
    g.fillRect(0, 0, W, H);
    if (!overlay.failed) {
      g.globalCompositeOperation = "multiply";
      g.fillStyle = g.createPattern(overlay, "repeat");
      g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = "source-over";
    } else {
      for (let i = 0; i < (900 * H) / 768; i++) {
        g.fillStyle = `rgba(120,90,60,${r() * 0.07})`;
        g.fillRect(r() * W, r() * H, 1 + r() * 2, 1 + r() * 2);
      }
    }
    const v = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.4, W / 2, H / 2, Math.max(W, H) * 0.7);
    v.addColorStop(0, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(110,80,50,.25)");
    g.fillStyle = v;
    g.fillRect(0, 0, W, H);
  }

  async prepare() {
    const H = CONFIG.handwriting, P = CONFIG.paper, Lt = CONFIG.letter, rand = rng(CONFIG.seed + 5);
    this.font = (s = H.size) => `${H.weight || 400} ${s}px "${H.font}", cursive`;
    this.inkRGB = [1, 3, 5].map((i) => parseInt(CONFIG.palette.ink.slice(i, i + 2), 16));
    this.speed = Number(new URLSearchParams(location.search).get("speed")) || H.charsPerSecond;
    if (H.fontUrl) {
      await new Promise((ok) => {
        const l = document.createElement("link");
        l.rel = "stylesheet";
        l.href = H.fontUrl;
        l.onload = l.onerror = ok;
        document.head.appendChild(l);
      });
    }
    await document.fonts.load(this.font());
    const m = document.createElement("canvas").getContext("2d");
    m.font = this.font();
    this.W = P.pixelWidth;
    const maxW = this.W - H.margin * 2;
    let y = H.margin + H.size;
    this.glyphs = [];
    const photos = await Promise.all(CONFIG.letters.map((l, i) => (l.image ? loadImageCanvas(l.image, 512, i) : null)));
    const put = (text, indent = 0, size = H.size) => {
      m.font = this.font(size);
      let line = "";
      const lines = [];
      for (const word of text.split(" ")) {
        const test = line ? `${line} ${word}` : word;
        if (m.measureText(test).width > maxW - indent && line) {
          lines.push(line);
          line = word;
        } else line = test;
      }
      lines.push(line);
      let li = 0;
      for (const ln of lines) {
        let x = H.margin + indent, gi = 0;
        for (const ch of ln) {
          const cw = m.measureText(ch).width;
          this.glyphs.push({
            ch,
            x,
            y: y + (rand() - 0.5) * 2.5,
            s: size,
            w: cw,
            wrap: li > 0 && gi === 0
          });
          x += cw;
          gi++;
        }
        li++;
        y += H.lineHeight * (size / H.size);
      }
      y += H.lineHeight * 0.3;
    };
    CONFIG.letters.forEach((L, i) => {
      if (i > 0) {
        y += H.lineHeight * 0.6;
        this.glyphs.push({
          rule: true,
          w: this.W * H.ruleLength,
          x: 0,
          y,
          s: H.size,

          thickness: 0.8 + Math.random() * 1.2,
          wavelength: 45 + Math.random() * 65,
          amplitude: 1.5 + Math.random() * 2.5,
          phase: Math.random() * Math.PI * 2
        });
        y += H.lineHeight * 1.2;
      }
      put(L.title, 0, H.size * 1.2);
      L.body.forEach((p) => put(p, 18));
      if (L.signature) put(L.signature, 80);
      const ph = photos[i];
      if (ph) {
        const w = Math.min(maxW * 0.6, 200 * (ph.width / ph.height)), h = w * (ph.height / ph.width);
        const a = ((L.imageRotate ?? 5) * Math.PI) / 180;
        y += 12;
        this.glyphs.push({ img: ph, w, h, rot: (rand() * 2 - 1) * a, x: this.W / 2 + (rand() * 2 - 1) * 24, y: y + h / 2 + 10, s: H.size });
        for (let k = 0; k < 8; k++) this.glyphs.push({ hold: true, w: 16, x: 0, y: y + h / 2, s: H.size });
        y += h + 36;
      }
    });
    const T = CONFIG.together, since = T && T.since ? new Date(T.since).getTime() : NaN;
    if (Number.isFinite(since)) {
      const days = Math.max(0, Math.floor((Date.now() - since) / 864e5));
      const text = T.text.replace("{days}", days.toLocaleString());
      y += H.lineHeight * 0.8;
      this.glyphs.push({ rule: true, w: this.W * H.ruleLength, x: 0, y, s: H.size });
      y += H.lineHeight * 1.5;
      let size = H.size * 1.5;
      m.font = this.font(size);
      const full = m.measureText(text).width;
      if (full > maxW) size *= maxW / full;
      m.font = this.font(size);
      let x = (this.W - Math.min(full, maxW)) / 2;
      for (const ch of text) {
        const cw = m.measureText(ch).width;
        this.glyphs.push({ ch, x, y, s: size, w: cw });
        x += cw;
      }
      y += H.lineHeight * 1.4;
    }
    this.H = Math.max(P.minPixelHeight, Math.ceil(y + H.margin));
    this.h = (P.width * this.H) / this.W;
    this.uni.uH.value = this.h;
    const ps = P.density;
    this.ps = ps;
    const maxTileH = Math.max(128, Math.floor(P.maxTextureHeight / ps));
    this.tiles = [];
    for (let top = 0; top < this.H; top += maxTileH) {
      const logicalH = Math.min(maxTileH, this.H - top);
      const canvas = Object.assign(document.createElement("canvas"), {
        width: Math.round(this.W * ps),
        height: Math.max(1, Math.ceil(logicalH * ps)),
      });
      const ctx = canvas.getContext("2d");
      ctx.setTransform(ps, 0, 0, ps, 0, -top * ps);
      ctx.beginPath();
      ctx.rect(0, top, this.W, logicalH);
      ctx.clip();
      this.tiles.push({ top, logicalH, canvas, ctx, texture: null, geometry: null, material: null, mesh: null, restY: null });
    }
    this.ctx = tiledContext(this.tiles);
    this.paintPaper(await loadImageCanvas(P.overlay, 512, 0, () => {}));
    this.inkImg = await loadImageCanvas(CONFIG.ink.overlay, 512, 0, () => {});

    this.mesh = new THREE.Group();
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);
    const baseSegments = clamp(Math.round(this.h * 80), 96, 900);
    for (const tile of this.tiles) {
      tile.texture = mkTex(tile.canvas);
      const tileWorldH = (tile.logicalH / this.H) * this.h;
      const tileCenterY = this.h / 2 - ((tile.top + tile.logicalH / 2) / this.H) * this.h;
      const segments = Math.max(1, Math.round(baseSegments * tile.logicalH / this.H));
      tile.geometry = new THREE.PlaneGeometry(P.width, tileWorldH, 1, segments).translate(0, tileCenterY, 0);
      tile.restY = tile.geometry.attributes.position.array.filter((_, i) => i % 3 === 1);
      const uniforms = { ...this.uni, uMap: { value: tile.texture } };
      tile.material = new THREE.ShaderMaterial({ uniforms, vertexShader: PAPER_VS, fragmentShader: PAPER_FS, side: THREE.DoubleSide });
      tile.mesh = new THREE.Mesh(tile.geometry, tile.material);
      tile.mesh.frustumCulled = false;
      this.mesh.add(tile.mesh);
    }
    this.setUnroll(0);
    const frame = await loadImageCanvas(CONFIG.stamp.frame, 256, 0, () => {});
    this.stamps = await Promise.all(Lt.stamps.map((cfg, i) => this.makeStamp(cfg, i, frame)));
    this.stamps.forEach((s) => this.mesh.add(s.mesh));
    const qc = await loadImageCanvas(CONFIG.quill.image, 256, 0, quillArt), qs = CONFIG.quill.size;
    const quill = new THREE.Mesh(
      new THREE.PlaneGeometry(qs, qs).translate(qs / 2, qs / 2, 0),
      new THREE.MeshBasicMaterial({ map: mkTex(qc), transparent: true, depthWrite: false })
    );
    quill.visible = false;
    quill.frustumCulled = false;
    this.quill = quill;
    this.mesh.add(quill);
  }

  async makeStamp(cfg, i, frame) {
    const img = await loadImageCanvas(cfg.image, 256, i), mag = Math.hypot(img.width, img.height);
    const ux = img.width / mag, uy = img.height / mag, M = CONFIG.stamp.magnitude, k = 192 / Math.max(ux, uy);
    const cw = Math.round(ux * k), ch = Math.round(uy * k), pad = Math.min(cw, ch) * 0.12;
    const c = Object.assign(document.createElement("canvas"), { width: cw, height: ch }), g = c.getContext("2d");
    g.fillStyle = "#f7f0df";
    g.fillRect(0, 0, cw, ch);
    g.drawImage(img, pad, pad, cw - pad * 2, ch - pad * 2);
    if (frame.failed) {
      g.globalCompositeOperation = "destination-out";
      const r = Math.min(cw, ch) * 0.035, n = 9;
      for (let j = 0; j <= n; j++)
        for (const [a, b] of [[(cw * j) / n, 0], [(cw * j) / n, ch], [0, (ch * j) / n], [cw, (ch * j) / n]]) {
          g.beginPath();
          g.arc(a, b, r, 0, 7);
          g.fill();
        }
    } else g.drawImage(frame, 0, 0, cw, ch);
    const sw = ux * M, sh = uy * M, side = cfg.side === "left" ? -1 : 1;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(sw, sh, 6, 6),
      new THREE.MeshBasicMaterial({ map: mkTex(c), transparent: true, opacity: 0, depthWrite: false })
    );
    mesh.position.set(side * (CONFIG.paper.width / 2 + sw * 0.3), this.h / 2 - cfg.y * this.h, 0.02);
    mesh.rotation.z = (cfg.rotate * Math.PI) / 180;
    mesh.visible = false;
    mesh.frustumCulled = false;
    return { cfg, mesh, t: -1, sw, sh, y0: mesh.position.y, rest: mesh.geometry.attributes.position.array.slice() };
  }

  stepStamp(st, dt) {
    const m = st.mesh;
    m.material.opacity = Math.min(1, m.material.opacity + dt * 6);
    if (!st.landed) {
      st.vy += 5 * dt;
      st.fall -= st.vy * dt;
      st.peel = Math.max(0.5, st.peel - dt * 0.6);
      if (st.fall <= 0) {
        st.fall = 0;
        if (!st.hit) {
          st.hit = true;
          this.sound.sfx("stamp");
        }
        if (st.vy > 0.8) st.vy *= -0.3;
        else st.landed = true;
      }
    } else {
      st.peel = Math.max(0, st.peel - dt * 2.2);
      if (st.peel === 0) st.t = 1;
    }
    m.position.y = st.y0 + st.fall;
    m.rotation.z = (st.cfg.rotate * Math.PI) / 180 + Math.sin(st.fall * 9) * 0.12 * st.fall;
    const p = m.geometry.attributes.position, c = st.peel * 0.35 * st.sw;
    for (let i = 0; i < p.count; i++) {
      const x = st.rest[i * 3], y = st.rest[i * 3 + 1], d = (x / st.sw + 0.5 + (0.5 - y / st.sh)) / 2, lift = c * d ** 3;
      p.setX(i, x - lift * 0.4);
      p.setZ(i, lift);
    }
    p.needsUpdate = true;
  }

  crisp() {
    for (const tile of this.tiles) {
      const texture = new THREE.CanvasTexture(tile.canvas);
      texture.generateMipmaps = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.anisotropy = this.aniso || 1;
      tile.material.uniforms.uMap.value = texture;
      tile.texture.dispose();
      tile.texture = texture;
    }
  }

  begin(from, camera) {
    const P = CONFIG.paper;
    this.from = from.clone();
    this.fit = Math.min(1, (VIS_H * camera.aspect * 0.74) / P.width);
    this.topY = VIS_H * 0.46;
    this.u0 = Math.min(1, (VIS_H * 0.9) / (this.h * this.fit));
    this.fullScroll = Math.max(0, this.h * this.fit - VIS_H * 0.9);
    this.emergeScale = Math.min(this.fit, P.emergeScale ?? 0.24);
    this.emergeStartY = from.y;
    this.emergeStartZ = from.z;
    this.emergeEndZ = P.displayZ ?? 2.5;
    this.mesh.position.set(from.x, from.y - this.h * this.emergeScale * 0.5, from.z);
    this.mesh.scale.setScalar(this.emergeScale);
    this.mesh.rotation.set(0, 0, 0);
    this.mesh.visible = true;
    this.lineY = this.topY;
    this.state = "slide";
    this.t = 0;
    this.cursor = 0;
    this.done = 0;
    this.frac = 0;
    this.travel = null;
    this.started = false;
    this.pen = { x: this.W * 0.9, y: -30, lift: 1 };
    this.qp = null;
    this.sound.musicOn();
  }

  startItem(i) {
    const it = this.glyphs[i], pen = this.pen;
    if (it.hold) return;
    const sx = it.rule ? this.W * (0.5 - CONFIG.handwriting.ruleLength / 2) : it.x, sy = it.y, dist = Math.hypot(sx - pen.x, sy - pen.y);
    if (dist > 14) {
      const Q = CONFIG.quill;
      this.travel = { fx: pen.x, fy: pen.y, tx: sx, ty: sy, t: 0, dur: Math.max(dist / (it.wrap ? Q.wrapSpeed : Q.travelSpeed), 0.001) };
    }
  }

  placePen(it, f) {
    const pen = this.pen;
    if (it.hold) return;
    if (it.rule) {
      pen.x = this.W * (0.5 - CONFIG.handwriting.ruleLength / 2 + CONFIG.handwriting.ruleLength * f);
      pen.y = it.y;
    } else if (it.img) {
      pen.x = it.x;
      pen.y = it.y;
    } else {
      pen.x = it.x + it.w * f;
      pen.y = it.y;
    }
  }

  setUnroll(u) {
    const P = CONFIG.paper;
    const h = this.h, f = u * h;
    const core = Math.max(0.001, P.rollRadius || 0.07);
    const maxRadius = Math.max(core, P.rollMaxRadius ?? 0.16);
    const layer = Math.max(0.0001, P.rollLayerThickness ?? 0.003);
    const pitch = layer / (Math.PI * 2);
    const maxAngle = pitch > 0 ? (maxRadius - core) / pitch : 0;
    const maxDistance = core * maxAngle + 0.5 * pitch * maxAngle * maxAngle;

    for (const tile of this.tiles) {
      const pos = tile.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const originalY = tile.restY[i];
        const s = h / 2 - originalY;
        let y = originalY, z = 0;

        if (s > f) {
          const distance = s - f;
          let angle, radius;

          if (distance <= maxDistance && pitch > 0) {
            angle = (-core + Math.sqrt(core * core + 2 * pitch * distance)) / pitch;
            radius = core + pitch * angle;
          } else {
            angle = maxAngle + (distance - maxDistance) / maxRadius;
            radius = maxRadius;
          }

          const cappedTurns = Math.max(0, Math.floor((angle - maxAngle) / (Math.PI * 2)));
          y = h / 2 - f + (radius - core) - radius * Math.sin(angle);
          z = radius * (1 - Math.cos(angle)) + cappedTurns * 0.00012;
        }

        pos.setY(i, y);
        pos.setZ(i, z);
      }
      pos.needsUpdate = true;
    }
  }

  drawInk(it, f) {
    const { ch, x, y, s, w } = it, ps = this.ps, fe = Math.max(6, s * CONFIG.ink.feather), edge = x + w * f;
    const bx = Math.floor(x - 8), by = Math.floor(y - s * 1.15), bw = Math.ceil(w + 16), bh = Math.ceil(s * 1.7);
    const T = this.tmpA || (this.tmpA = document.createElement("canvas")), M = this.tmpB || (this.tmpB = document.createElement("canvas"));
    T.width = M.width = Math.ceil(bw * ps);
    T.height = M.height = Math.ceil(bh * ps);
    const t = T.getContext("2d"), m = M.getContext("2d"), ex = edge - bx;
    t.setTransform(ps, 0, 0, ps, 0, 0);
    m.setTransform(ps, 0, 0, ps, 0, 0);
    t.font = this.font(s);
    t.lineWidth = 0.7;
    t.fillStyle = t.strokeStyle = CONFIG.palette.ink;
    t.fillText(ch, x - bx, y - by);
    t.strokeText(ch, x - bx, y - by);
    m.fillStyle = "#000";
    m.fillRect(0, 0, Math.max(0, ex - fe), bh);
    if (this.inkImg && !this.inkImg.failed) m.drawImage(this.inkImg, ex - fe, 0, fe, bh);
    else {
      const gr = m.createLinearGradient(ex - fe, 0, ex, 0);
      gr.addColorStop(0, "rgba(0,0,0,1)");
      gr.addColorStop(1, "rgba(0,0,0,0)");
      m.fillStyle = gr;
      m.fillRect(ex - fe, 0, fe, bh);
    }
    t.globalCompositeOperation = "destination-in";
    t.drawImage(M, 0, 0, bw, bh);
    this.ctx.drawImage(T, bx, by, bw, bh);
  }

  drawGlyph(i, f) {
    const g = this.ctx, it = this.glyphs[i], ink = CONFIG.palette.ink;
    if (it.hold) return;
    if (it.rule) {
      const L = CONFIG.handwriting.ruleLength, x0 = this.W * (0.5 - L / 2), len = this.W * L, fe = len * 0.18, c = this.inkRGB.join(",");
      const b = x0 + len * f, solidFrom = it.solid === undefined ? x0 : it.solid, solidTo = f >= 1 ? x0 + len : b - fe;
      const wave = (x) => it.y + Math.sin((x * Math.PI * 2) / it.wavelength + it.phase) * it.amplitude;
      g.save();
      g.lineWidth = it.thickness || 1.3;
      if (solidTo > solidFrom) {
        g.strokeStyle = `rgba(${c},.35)`;
        g.beginPath();
        for (let x = solidFrom; x <= solidTo; x += 3) g.lineTo(x, wave(x));
        g.stroke();
        it.solid = solidTo;
      }
      if (f < 1) {
        const from = Math.max(x0, b - fe), gr = g.createLinearGradient(from, 0, b, 0);
        gr.addColorStop(0, `rgba(${c},.35)`);
        gr.addColorStop(1, `rgba(${c},0)`);
        g.strokeStyle = gr;
        g.beginPath();
        for (let x = from; x <= b; x += 3) g.lineTo(x, wave(x));
        g.stroke();
      }
      g.restore();
      return;
    }
    if (it.img) {
      if (f < 1) return;
      const { w, h } = it, b = 9;
      g.save();
      g.translate(it.x, it.y);
      g.rotate(it.rot);
      g.shadowColor = "rgba(60,40,20,.35)";
      g.shadowBlur = 8;
      g.shadowOffsetY = 3;
      g.fillStyle = "#f7f0df";
      g.fillRect(-w / 2 - b, -h / 2 - b, w + b * 2, h + b * 2);
      g.shadowColor = "transparent";
      g.drawImage(it.img, -w / 2, -h / 2, w, h);
      g.fillStyle = "rgba(225,205,150,.65)";
      g.fillRect(-26, -h / 2 - b - 8, 52, 16);
      g.restore();
      return;
    }
    if (f < 1) {
      this.drawInk(it, f);
      return;
    }
    const { ch, x, y, s } = it;
    g.save();
    g.font = this.font(s);
    g.lineWidth = 0.7;
    g.fillStyle = g.strokeStyle = ink;
    g.shadowColor = ink;
    g.shadowBlur = 1.5;
    g.fillText(ch, x, y);
    g.strokeText(ch, x, y);
    g.restore();
  }

  write(dt) {
    const n = this.glyphs.length, H = CONFIG.handwriting, pen = this.pen, sdt = dt * this.speedScale;
    this.ctx.font = this.font();
    if (!this.started && n) {
      this.started = true;
      this.startItem(0);
    }
    if (this.travel) {
      const T = this.travel;
      T.t = Math.min(1, T.t + (sdt * this.speed) / (CONFIG.handwriting.charsPerSecond * T.dur));
      const k = T.t * T.t * (3 - 2 * T.t);
      pen.x = T.fx + (T.tx - T.fx) * k;
      pen.y = T.fy + (T.ty - T.fy) * k - Math.sin(Math.PI * T.t) * CONFIG.quill.arc;
      pen.lift += (1 - pen.lift) * Math.min(1, dt * 10);
      if (T.t >= 1) {
        pen.x = T.tx;
        pen.y = T.ty;
        this.travel = null;
      }
    } else {
      pen.lift += (0 - pen.lift) * Math.min(1, dt * 12);
      let dist = sdt * this.speed * 16;
      while (dist > 0 && this.done < n && !this.travel) {
        const it = this.glyphs[this.done], w = it.w || 16, left = w * (1 - this.frac);
        if (dist >= left) {
          this.drawGlyph(this.done, 1);
          dist -= left;
          this.frac = 0;
          this.done++;
          if (this.done < n) this.startItem(this.done);
        } else {
          this.frac += dist / w;
          dist = 0;
          this.drawGlyph(this.done, this.frac);
        }
      }
      if (!this.travel && this.done < n) this.placePen(this.glyphs[this.done], this.frac);
    }
    this.cursor = this.done + this.frac;
    const cy = this.done < n ? this.glyphs[this.done].y : this.H;
    const target = clamp(Math.max(this.u0, (cy + H.lineHeight * 3) / this.H), 0, 1);
    this.u += (target - this.u) * Math.min(1, dt * 3);
    if (target >= 1 && this.u > 0.998) this.u = 1;
    this.setUnroll(this.u);
    this.lineY = this.topY - (cy / this.H) * this.h * this.fit;
    let busy = this.u < 1 || this.done < n || !!this.travel;
    const prog = n ? this.cursor / n : 1;
    for (const st of this.stamps) {
      if (st.t < 0 && prog >= st.cfg.at && this.u >= Math.min(1, st.cfg.y + 0.04)) {
        st.t = 0;
        st.fall = 0.9;
        st.vy = 0;
        st.peel = 1;
        st.hit = false;
        st.landed = false;
        st.mesh.visible = true;
      }
      if (st.t >= 0 && st.t < 1) this.stepStamp(st, dt);
      if (st.t < 1) busy = true;
    }
    if (this.quill) {
      const Q = CONFIG.quill, tt = SHARED.uTime.value, q = this.quill, lift = pen.lift;
      const tx = pen.x + Q.offsetX, ty = pen.y + Q.offsetY;
      if (!this.qp) this.qp = { x: tx, y: ty };
      const k = Math.min(1, dt * Q.smooth);
      this.qp.x += (tx - this.qp.x) * k;
      this.qp.y += (ty - this.qp.y) * k;
      q.visible = this.done < n || !!this.travel;
      q.scale.setScalar(1 + Q.liftScale * lift);
      q.position.set(
        (this.qp.x / this.W - 0.5) * CONFIG.paper.width + Math.sin(tt * 17) * Q.jitter,
        this.h / 2 - (this.qp.y / this.H) * this.h + lift * Q.liftHeight + Math.cos(tt * 23) * Q.jitter,
        0.03 + lift * 0.05
      );
      q.rotation.z = Math.sin(tt * Q.wiggleSpeed) * Q.wiggle * (1 - 0.5 * lift) + Q.tilt;
    }
    this.acc += dt;
    if (this.acc > CONFIG.paper.uploadEvery || !busy) {
      for (const tile of this.tiles) tile.texture.needsUpdate = true;
      this.acc = 0;
    }
    if (!busy) {
      this.state = "done";
      if (this.quill) this.quill.visible = false;
      this.crisp();
    }
  }

  update(dt) {
    if (this.state === "hidden") return;
    const P = CONFIG.paper, m = this.mesh;
    if (this.state === "slide") {
      this.t = Math.min(1, this.t + dt / P.slideSeconds);
      const t = this.t;
      const k = ease("slide")(t);
      const scale = this.emergeScale + (this.fit - this.emergeScale) * k;
      const lift = Math.sin(Math.PI * t) * (P.pullLift ?? 0.035);
      const sway = Math.sin(t * Math.PI * 2.5) * (1 - t) * (P.pullSway ?? 0.025);
      const top = this.emergeStartY + (this.topY - this.emergeStartY) * k + lift + sway * 0.35;
      const depthT = clamp((t - 0.22) / 0.78, 0, 1);
      const depthK = ease("slide")(depthT);
      const z = this.emergeStartZ + (this.emergeEndZ - this.emergeStartZ) * depthK;
      m.position.set(this.from.x * (1 - k) + sway, top - this.h * scale * 0.5, z);
      m.scale.setScalar(scale);
      m.rotation.z = Math.sin(Math.PI * t) * (P.pullTilt ?? 0.015);
      if (this.t >= 1) {
        m.rotation.z = 0;
        this.state = "unroll";
        this.t = 0;
      }
    } else if (this.state === "unroll") {
      this.t = Math.min(1, this.t + dt / P.unrollSeconds);
      this.u = this.u0 * ease("unroll")(this.t);
      this.setUnroll(this.u);
      if (this.t >= 1) this.state = "write";
    } else if (this.state === "write") this.write(dt);
    this.maxScroll = Math.max(0, this.u * this.h * this.fit - VIS_H * 0.9);
    if (this.mesh && this.state !== "hidden" && this.state !== "slide") this.mesh.rotation.z = Math.sin(SHARED.uTime.value * 0.5) * 0.006;
  }

  follow() {
    return Math.max(0, -(this.lineY + VIS_H * 0.2));
  }

  shade(progress, camY) {
    const D = CONFIG.depth, k = THREE.MathUtils.smoothstep(progress, D.spotStart, 1) * D.spotStrength, U = this.uni;
    U.uLight.value += (k - U.uLight.value) * 0.05;
    U.uLightPos.value.set(0, camY - VIS_H * 0.1);
    if (this.stamps) for (const s of this.stamps) s.mesh.material.color.setScalar(1 - SHARED.uDarkPaper.value);
  }
}
