
import { CONFIG } from "./config.js";

export class Sound {
  constructor() {
    const A = CONFIG.audio;
    this.v = A.volume;
    this.ch = {};
    this.on = false;

    for (const k of ["ambience", "scroll"]) {
      if (!A[k]) continue;
      const a = new Audio(A[k]);
      a.loop = true;
      a.volume = 0;
      a.addEventListener("error", () => delete this.ch[k]);
      this.ch[k] = { a, to: 0, rate: k === "scroll" ? 4 : 0.4 };
    }

    this.musicTracks = Array.isArray(A.music) ? A.music : A.music ? [A.music] : [];
    this.musicIndex = 0;

    if (this.musicTracks.length) {
      const a = new Audio(this.musicTracks[0]);
      a.loop = false;
      a.volume = 0;

      const channel = { a, to: 0, rate: 0.4 };
      this.ch.music = channel;

      a.addEventListener("ended", () => {
        this.musicIndex = (this.musicIndex + 1) % this.musicTracks.length;
        a.src = this.musicTracks[this.musicIndex];
        a.currentTime = 0;

        if (this.on && channel.to > 0) {
          a.play().catch((e) => console.warn("Music playback failed:", e));
        }
      });

      a.addEventListener("error", () => {
        console.warn("Could not load playlist track:", a.src);
      });
    }
  }

  start() {
    this.on = true;
    this.fade("ambience", this.v.ambience);
    this.musicOn();
  }

  musicOn() {
    this.fade("music", this.v.music);
  }

  scrolling(speed) {
    if (this.on) this.fade("scroll", Math.min(1, speed * 0.5) * this.v.scroll);
  }

  fade(k, to) {
    const c = this.ch[k];
    if (!c) return;
    c.to = to;
    if (to > 0 && c.a.paused) c.a.play().catch((e) => console.warn("Audio playback failed:", k, e));
  }

  sfx(k, vol = 1) {
    const src = CONFIG.audio[k];
    if (!src) return;
    const a = new Audio(src);
    a.volume = this.v.sfx * vol;
    a.play().catch(() => {});
  }

  update(dt) {
    for (const c of Object.values(this.ch)) {
      const d = c.to - c.a.volume;
      c.a.volume = Math.min(1, Math.max(0, c.a.volume + Math.sign(d) * Math.min(Math.abs(d), dt * c.rate)));
      if (c.to === 0 && c.a.volume === 0 && !c.a.paused) c.a.pause();
    }
  }
}
