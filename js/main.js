import * as THREE from "three";
import { CONFIG } from "./config.js";
import { Aquarium, SHARED, rng, loadImageCanvas } from "./fish.js";
import { Envelope, Letter, VIS_H } from "./letter.js";
import { Sound } from "./audio.js";
import { Petals } from "./petals.js";
import { FloorLayer, RayLayer, floorArt } from "./caustics.js";

THREE.ColorManagement.enabled = false;
const $ = (id) => document.getElementById(id);

class App {
  constructor() {
    const canvas = $("scene"), isMobile = /Mobi|Android/i.test(navigator.userAgent);
    this.hint = $("hint");
    this.hint.textContent = CONFIG.hint;
    this.hint.style.fontFamily = `"${CONFIG.handwriting.font}", cursive`;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: !isMobile, powerPreference: "low-power" });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, 1, 1, 50);
    this.camera.position.z = 6;
    this.sound = new Sound();
    this.aquarium = new Aquarium(this.scene);
    this.aquarium.onBubble = () => this.sound.sfx("bubble", 0.5);
    this.aquarium.onSquish = () => this.sound.sfx("squish");
    this.aquarium.onCapture = (f) => this.showPhoto(f);
    this.photoOpen = false;
    this.holding = false;
    this.boom = null;
    this.petals = new Petals(this.scene);
    try {
      this.floor = new FloorLayer(this.scene, SHARED);
      this.rayLayer = new RayLayer(this.scene, SHARED);
    } catch (e) {
      console.warn("caustics skipped:", e);
    }
    this.envelope = new Envelope(this.sound);
    this.letter = new Letter(this.sound);
    const caps = this.renderer.capabilities;
    CONFIG.paper.maxTextureHeight = Math.min(CONFIG.paper.maxTextureHeight, caps.maxTextureSize, isMobile ? 4096 : 8192);
    if (isMobile) CONFIG.paper.density = Math.min(CONFIG.paper.density, 1.5);
    this.letter.aniso = Math.min(4, caps.getMaxAnisotropy());
    this.scene.add(this.envelope.group, this.letter.group);
    this.ray = new THREE.Raycaster();
    this.clock = new THREE.Clock();
    this.scroll = { cur: 0, target: 0 };
    this.manual = false;
    this.setupLayers();
    this.setupInput(canvas);
    addEventListener("resize", () => this.resize());
    this.resize();
  }

  setupLayers() {
    const L = CONFIG.layers, P = CONFIG.palette;
    const art = (w, h, draw) => {
      const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
      draw(c.getContext("2d"), w, h);
      return c.toDataURL();
    };
    const fallback = {
      bg: () => art(8, 8, () => {}),
      fg: () =>
        art(256, 512, (g, w, h) => {
          g.strokeStyle = "rgba(38,72,52,.55)";
          g.lineWidth = 9;
          g.lineCap = "round";
          for (let i = 0; i < 6; i++) {
            const x = i < 3 ? 14 + i * 16 : w - 14 - (i - 3) * 16;
            g.beginPath();
            g.moveTo(x, h);
            g.bezierCurveTo(x + 30, h * 0.8, x - 30, h * 0.6, x + 10, h * (0.45 + i * 0.03));
            g.stroke();
          }
        }),
    };
    const set = (el, key, url) => {
      const i = new Image();
      i.onload = () => (el.style.backgroundImage = `url(${url})`);
      i.onerror = () => (el.style.backgroundImage = `url(${fallback[key]()})`);
      if (url) i.src = url;
      else i.onerror();
    };
    set($("bg"), "bg", L.background);
    set($("fg"), "fg", L.foreground);
    this.water = $("water");
    this.water.style.height = `${L.depthScreens * 100}vh`;
    this.water.style.background = `linear-gradient(${[...P.bg, ...P.deep].join(",")})`;
  }

  setupInput(canvas) {
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    $("photo").addEventListener("click", () => this.hidePhoto());
    addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.photoOpen) this.hidePhoto();
    });
    canvas.addEventListener("pointerdown", (e) => {
      this.sound.start();
      this.lastY = e.clientY;
      this.down = { x: e.clientX, y: e.clientY };
      const wx = ((e.clientX / innerWidth) * 2 - 1) * (VIS_H / 2) * this.camera.aspect;
      this.holding = this.letter.state !== "hidden" && Math.abs(wx) < (CONFIG.paper.width * this.letter.fit) / 2;
      this.aim(e);
      this.pending = this.photoOpen ? null : this.aquarium.hit();
      this.pick(e);
    });
    canvas.addEventListener("pointerleave", () => {
      this.aquarium.ptr = null;
      this.holding = false;
    });
    canvas.addEventListener("pointerup", (e) => {
      if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 10) this.tap(e);
      this.down = null;
      this.holding = false;
      if (e.pointerType === "touch") this.aquarium.ptr = null;
    });
    canvas.addEventListener("pointermove", (e) => {
      this.aim(e);
      if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 6) this.holding = false;
      if (!e.buttons || this.letter.state === "hidden" || this.photoOpen) return;
      this.scroll.target -= (e.clientY - this.lastY) / this.pxPerWorld;
      this.lastY = e.clientY;
      this.manual = true;
    });
    addEventListener(
      "wheel",
      (e) => {
        if (this.photoOpen) return;
        this.scroll.target += e.deltaY / this.pxPerWorld;
        this.manual = true;
      },
      { passive: true }
    );
  }

  tap(e) {
    if (this.photoOpen) return;
    this.aim(e);
    const f = this.pending || this.aquarium.hit();
    this.pending = null;
    if (f) this.aquarium.capture(f);
    else if (this.aquarium.popBubble()) this.sound.sfx("bubble");
  }

  showPhoto(f) {
    const box = $("photo");
    box.querySelector("img").src = this.aquarium.photoSrc(f);
    box.hidden = false;
    this.photoOpen = true;
    requestAnimationFrame(() => box.classList.add("show"));
  }

  hidePhoto() {
    const box = $("photo");
    box.classList.remove("show");
    this.photoOpen = false;
    setTimeout(() => {
      if (!this.photoOpen) box.hidden = true;
    }, 400);
    const f = this.aquarium.cap && this.aquarium.cap.f;
    if (f && Math.random() < CONFIG.explosion.chance) {
      setTimeout(() => {
        this.explode(f);
        this.aquarium.vanish(f);
      }, 350);
    } else this.aquarium.release();
  }

  async loadExplosion() {
    const E = CONFIG.explosion;
    if (!E.image) return;
    const res = await fetch(E.image);
    if (!res.ok) return;
    const buf = await res.arrayBuffer(), b = new Uint8Array(buf);
    let total = 0;
    for (let i = 0; i < b.length - 6; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 0x04) total += (b[i + 4] | (b[i + 5] << 8)) * 10;
    this.boom = { blob: new Blob([buf], { type: "image/gif" }), ms: THREE.MathUtils.clamp(total || E.duration, 300, 15000) };
  }

  explode(f) {
    const g = f.group, v = g.position.clone().project(this.camera);
    const x = (v.x * 0.5 + 0.5) * innerWidth, y = (-v.y * 0.5 + 0.5) * innerHeight;
    const px = (innerHeight / (2 * Math.tan(Math.PI / 8) * (6 - g.position.z))) * CONFIG.explosion.size;
    const el = document.createElement(this.boom ? "img" : "div");
    let url = null, ms = 700;
    el.className = "boom";
    el.style.cssText = `left:${x}px;top:${y}px;width:${px}px;height:${px}px`;
    if (this.boom) {
      url = URL.createObjectURL(this.boom.blob);
      el.src = url;
      ms = this.boom.ms;
    } else el.classList.add("boom-fallback");
    document.body.appendChild(el);
    this.sound.sfx("explosion");
    setTimeout(() => {
      el.remove();
      if (url) URL.revokeObjectURL(url);
    }, ms + 80);
  }

  aim(e) {
    const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    this.aquarium.ptr = { o: this.ray.ray.origin.clone(), d: this.ray.ray.direction.clone() };
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.pxPerWorld = h / VIS_H;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, CONFIG.performance.maxPixelRatio));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.aquarium.resize(this.camera.aspect);
    SHARED.uScale.value = (h * this.renderer.getPixelRatio()) / (2 * Math.tan(Math.PI / 8));
  }

  pick(e) {
    if (this.envelope.state !== "closed") return;
    const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    if (this.ray.intersectObject(this.envelope.body).length) {
      this.envelope.open();
      this.sound.start();
      this.sound.sfx("open");
      this.hint.classList.remove("show");
    }
  }

  async start() {
    const safe = (p, name) => p.catch((e) => console.warn(`${name} skipped:`, e));
    await Promise.all([safe(this.aquarium.build(), "fish"), safe(this.letter.prepare(), "letter"), safe(this.envelope.load(), "envelope"),
      safe(this.petals.build(rng(CONFIG.seed + 9), this.aquarium.bx), "petals"),
      safe(this.loadExplosion(), "explosion"),
      safe(loadImageCanvas(CONFIG.layers.floor, 1536, 0, floorArt).then((c) => this.floor && this.floor.setImage(c)), "floor"),
    ]);
    this.hint.classList.add("show");
    this.renderer.setAnimationLoop(() => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      try {
        this.frame(dt);
      } catch (e) {
        if (!this.warned) {
          this.warned = true;
          console.error("Frame error (the scene keeps rendering):", e);
        }
        this.renderer.render(this.scene, this.camera);
      }
    });
  }

  frame(dt) {
    const L = this.letter, S = this.scroll, h = innerHeight, LY = CONFIG.layers;
    if (this.envelope.state === "open" && L.state === "hidden" && L.mesh) L.begin(this.envelope.getMouthPosition(), this.camera);
    const paused = this.photoOpen;
    const want = (this.aquarium.frontActive ? 0.5 : 1) * (this.holding ? CONFIG.scroll.holdWrite : 1);
    L.speedScale += (want - L.speedScale) * Math.min(1, dt * 4);
    L.update(paused ? 0 : dt);
    this.envelope.update(dt);
    this.sound.update(dt);
    if (L.state === "write" && !this.manual && !paused) {
      const gap = L.follow() - S.target;
      if (gap > 0) S.target += this.holding ? Math.min(gap, CONFIG.scroll.holdFollow * dt) : gap;
    }
    if (!Number.isFinite(S.target)) S.target = 0;
    if (!Number.isFinite(S.cur)) S.cur = 0;

    S.target = THREE.MathUtils.clamp(S.target, 0, L.maxScroll);
    const before = S.cur;
    if (!paused) S.cur += (S.target - S.cur) * Math.min(1, dt * (this.holding ? CONFIG.scroll.holdSmooth : 6));
    this.sound.scrolling(Math.abs(S.cur - before) / Math.max(dt, 0.001));
    const camY = -S.cur, p = L.fullScroll > 0 ? THREE.MathUtils.clamp(S.cur / L.fullScroll, 0, 1) : 0;
    this.camera.position.y = camY;
    const D = CONFIG.depth, dk = Math.pow(p, D.curve);
    SHARED.uDarkFish.value = dk * D.fishDark;
    SHARED.uDarkPaper.value = dk * D.paperDark;
    SHARED.uDarkPart.value = dk * D.particleDark;
    L.shade(p, camY);
    this.water.style.transform = `translate3d(0,${-p * (LY.depthScreens - 1) * h}px,0)`;
    $("bg").style.transform = `translate3d(0,${-p * h * LY.bgParallax}px,0)`;
    $("fg").style.transform = `translate3d(0,${-p * h * LY.fgParallax}px,0)`;
    SHARED.uCamY.value = camY;
    SHARED.uAsp.value = this.camera.aspect;
    SHARED.uCaus.value = CONFIG.caustics.strength * (1 - dk * D.causticFade);
    SHARED.uRays.value = CONFIG.rays.strength * (1 - dk * D.raysFade);
    SHARED.uCSize.value = CONFIG.caustics.size;
    SHARED.uCDepth.value = CONFIG.caustics.fishDepth;
    L.uni.uCaus.value = CONFIG.caustics.strength * CONFIG.caustics.letter * (1 - dk * D.causticFade);

    if (this.floor) this.floor.update(
      innerWidth,
      h,
      p,
      LY.depthScreens,
      CONFIG.caustics.strength * CONFIG.caustics.floor,
      CONFIG.caustics.floorBlur,
      CONFIG.caustics.floorDepth,
      CONFIG.floorDisplay.yOffset
    );

    this.petals.on = L.state !== "hidden";
    this.petals.update(dt, camY);
    this.aquarium.update(dt, camY);
    this.renderer.render(this.scene, this.camera);
  }
}

new App().start();
