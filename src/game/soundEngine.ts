// Procedural WebAudio Foley & Impact Synthesizer tuned specifically for tactile Game Feel

class CombatSoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.14;

      this.master = this.ctx.createGain();
      this.master.gain.value = 0.68;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);

      // Pre-generate 1.5s white/pinkish noise buffer for organic foley bursts
      const len = Math.floor(this.ctx.sampleRate * 1.5);
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.06 * white) / 1.06;
        data[i] = white * 0.65 + last * 1.4;
      }
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private ready(): { ctx: AudioContext; out: GainNode; now: number } | null {
    if (!this.ctx || !this.master) return null;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return { ctx: this.ctx, out: this.master, now: this.ctx.currentTime };
  }

  private rand(min: number, max: number): number {
    return min + Math.random() * (max - min);
  }

  private playNoise(
    duration: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q: number,
    gainPeak: number,
    attack = 0.003,
    delay = 0
  ): void {
    const r = this.ready();
    if (!r || !this.noiseBuffer) return;
    const { ctx, out } = r;
    const t0 = r.now + delay;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.playbackRate.value = this.rand(0.88, 1.15);

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(30, freqStart), t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), t0 + duration);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gainPeak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    src.connect(filter);
    filter.connect(g);
    g.connect(out);

    src.start(t0, Math.random() * 0.8);
    src.stop(t0 + duration + 0.02);
  }

  private playTone(
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    duration: number,
    gainPeak: number,
    attack = 0.002,
    delay = 0
  ): void {
    const r = this.ready();
    if (!r) return;
    const { ctx, out } = r;
    const t0 = r.now + delay;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + duration);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gainPeak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(g);
    g.connect(out);

    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  public playFootstep(isHardSurface = false, volume = 1.0): void {
    const pitch = this.rand(0.9, 1.14);
    if (isHardSurface) {
      this.playNoise(0.042, 'bandpass', 720 * pitch, 280 * pitch, 2.1, 0.09 * volume, 0.002);
      this.playTone('triangle', 145 * pitch, 65 * pitch, 0.038, 0.07 * volume);
    } else {
      this.playNoise(0.052, 'bandpass', 420 * pitch, 180 * pitch, 1.4, 0.075 * volume, 0.004);
      this.playTone('sine', 95 * pitch, 48 * pitch, 0.04, 0.05 * volume);
    }
  }

  public playJump(): void {
    const p = this.rand(0.95, 1.06);
    this.playNoise(0.11, 'bandpass', 260 * p, 680 * p, 1.2, 0.14, 0.008);
    this.playTone('sine', 130 * p, 245 * p, 0.09, 0.11, 0.004);
  }

  public playLand(impactSpeed: number): void {
    const intensity = Math.min(1.4, Math.max(0.35, impactSpeed / 10));
    const p = this.rand(0.92, 1.08);
    this.playTone('triangle', 105 * p, 38 * p, 0.11, 0.22 * intensity);
    this.playNoise(0.09, 'lowpass', 540 * p, 140, 1.0, 0.18 * intensity, 0.003);
  }

  public playDash(): void {
    const p = this.rand(0.94, 1.08);
    // Crisp cloth & dirt skid burst
    this.playNoise(0.14, 'bandpass', 920 * p, 260 * p, 1.3, 0.25, 0.005);
    this.playTone('triangle', 190 * p, 72 * p, 0.09, 0.15, 0.002);
  }

  public playSwing(comboIdx: number, tempoBoost: boolean, heavySmash = false): void {
    const basePitch = (1.0 + comboIdx * 0.13) * this.rand(0.95, 1.05);
    if (heavySmash) {
      // Heavy cleaver-oar tear through the air
      this.playNoise(0.22, 'bandpass', 560, 165, 1.5, 0.38, 0.012);
      this.playTone('sawtooth', 165, 52, 0.18, 0.16, 0.008);
      return;
    }

    const dur = comboIdx === 2 ? 0.17 : 0.125;
    const gain = tempoBoost ? 0.3 : 0.22;
    this.playNoise(dur, 'bandpass', 740 * basePitch, 220 * basePitch, 1.6, gain, 0.008);
    this.playTone('triangle', 210 * basePitch, 85 * basePitch, dur * 0.8, 0.1);

    if (tempoBoost) {
      // Resonant steel edge ring when hitting the sweet-spot cadence!
      this.playTone('sine', 880 * basePitch, 1320 * basePitch, 0.08, 0.11, 0.002);
    }
  }

  public playTempoGlint(): void {
    // Subtle crisp tactile click-spark signaling the rhythm window
    this.playTone('sine', 1420, 1860, 0.045, 0.055, 0.001);
    this.playNoise(0.025, 'highpass', 2400, 1800, 2.0, 0.04, 0.001);
  }

  public playChargeTick(progress: number): void {
    // Taut wood/hemp creak rising with tension
    const f = 190 + progress * 240;
    this.playTone('triangle', f, f * 0.82, 0.045, 0.065, 0.002);
    this.playNoise(0.035, 'bandpass', 900 + progress * 600, 600, 3.2, 0.05, 0.002);
  }

  public playChargeReady(): void {
    // Crisp iron latch lock when Home-Run Smash reaches peak charge!
    this.playTone('triangle', 740, 1120, 0.09, 0.16, 0.001);
    this.playTone('sine', 1480, 1490, 0.14, 0.11, 0.002);
    this.playNoise(0.05, 'bandpass', 2200, 1100, 2.5, 0.12, 0.001);
  }

  public playHitImpact(heaviness = 1.0, tempoBoost = false, armoredClink = false): void {
    const p = this.rand(0.92, 1.09);

    if (armoredClink) {
      // Horn/shell partial deflection — tells player immediately BY SOUND to flank, hook, or heavy-smash!
      this.playTone('square', 520 * p, 310 * p, 0.08, 0.14, 0.001);
      this.playTone('sine', 1180 * p, 890 * p, 0.11, 0.12, 0.001);
      this.playNoise(0.07, 'bandpass', 1800 * p, 900 * p, 3.5, 0.18, 0.001);
      return;
    }

    // 1. Sub-bass chest punch
    const subGain = Math.min(0.52, 0.28 * heaviness);
    this.playTone('triangle', 138 * p, 34, 0.11 + 0.03 * heaviness, subGain, 0.001);
    this.playTone('sine', 92 * p, 28, 0.13 + 0.04 * heaviness, subGain * 0.9, 0.001);

    // 2. Crisp transient crack (wood/bone/chitin snap)
    this.playNoise(
      0.085 * Math.min(1.4, heaviness),
      'bandpass',
      1350 * p,
      340 * p,
      1.5,
      Math.min(0.42, 0.26 * heaviness),
      0.001
    );

    // 3. Mid meaty body thwack
    this.playTone('sawtooth', 240 * p, 62, 0.065, 0.15 * Math.min(1.5, heaviness), 0.001);

    if (tempoBoost) {
      this.playTone('triangle', 620 * p, 930 * p, 0.09, 0.12, 0.002, 0.01);
    }
  }

  public playHomeRunLaunch(): void {
    const p = this.rand(0.94, 1.06);
    // Thunderous bat-crack + sub-drop + air tear!
    this.playTone('triangle', 175 * p, 30, 0.22, 0.55, 0.001);
    this.playTone('sawtooth', 320 * p, 55, 0.12, 0.28, 0.001);
    this.playNoise(0.16, 'bandpass', 1650 * p, 280, 1.3, 0.44, 0.001);
    this.playNoise(0.24, 'bandpass', 650, 190, 1.8, 0.24, 0.02, 0.03);
  }

  public playWallSplat(): void {
    const p = this.rand(0.9, 1.08);
    // Heavy stone crunch + falling pebbles
    this.playTone('triangle', 118 * p, 28, 0.19, 0.48, 0.001);
    this.playNoise(0.15, 'lowpass', 1100 * p, 180, 1.2, 0.4, 0.001);
    this.playNoise(0.18, 'bandpass', 1900 * p, 650, 2.4, 0.18, 0.004, 0.045);
  }

  public playBowlingClash(): void {
    const p = this.rand(0.92, 1.1);
    // Billiard-like bone/body double-clack!
    this.playTone('triangle', 290 * p, 72, 0.11, 0.34, 0.001);
    this.playTone('triangle', 240 * p, 58, 0.12, 0.3, 0.001, 0.028);
    this.playNoise(0.11, 'bandpass', 1400 * p, 420, 1.9, 0.3, 0.001);
  }

  public playPlungeSlam(heightScale = 1.0): void {
    const mult = Math.min(1.7, Math.max(0.8, heightScale));
    this.playTone('sine', 125, 24, 0.28 * mult, 0.55, 0.001);
    this.playTone('triangle', 165, 32, 0.22 * mult, 0.42, 0.001);
    this.playNoise(0.24 * mult, 'lowpass', 950, 120, 1.1, 0.45, 0.002);
  }

  public playHookThrow(): void {
    const p = this.rand(0.95, 1.06);
    // Rope whip-crack + iron hook whistle
    this.playNoise(0.09, 'bandpass', 1800 * p, 620 * p, 2.0, 0.24, 0.002);
    this.playTone('triangle', 420 * p, 780 * p, 0.08, 0.12, 0.002);
  }

  public playHookLatch(kind: 'flesh' | 'stone' | 'interrupt'): void {
    const p = this.rand(0.95, 1.06);
    if (kind === 'interrupt') {
      this.playCourageParry();
      return;
    }
    if (kind === 'stone') {
      this.playTone('square', 680 * p, 440 * p, 0.07, 0.15, 0.001);
      this.playTone('sine', 1360 * p, 1180 * p, 0.09, 0.12, 0.001);
      this.playNoise(0.06, 'bandpass', 2100, 900, 2.8, 0.2, 0.001);
    } else {
      this.playTone('sawtooth', 360 * p, 140 * p, 0.08, 0.22, 0.001);
      this.playNoise(0.07, 'bandpass', 1500 * p, 520, 1.8, 0.26, 0.001);
    }
  }

  public playHookYank(): void {
    const p = this.rand(0.95, 1.07);
    // Taut hemp snap + air pull!
    this.playTone('triangle', 180 * p, 390 * p, 0.11, 0.2, 0.002);
    this.playNoise(0.12, 'bandpass', 950 * p, 340 * p, 1.7, 0.26, 0.003);
  }

  public playCourageParry(): void {
    // Glorious wrought-iron clash + sub shockwave!
    this.playTone('triangle', 150, 32, 0.24, 0.5, 0.001);
    this.playTone('sine', 920, 895, 0.28, 0.22, 0.001);
    this.playTone('triangle', 1385, 1340, 0.22, 0.16, 0.001);
    this.playNoise(0.09, 'highpass', 1800, 800, 2.2, 0.32, 0.001);
  }

  public playEnemyTelegraph(kind: 'hound' | 'boar' | 'stalker'): void {
    const p = this.rand(0.93, 1.08);
    if (kind === 'hound') {
      // Snappy feral snarl before pounce
      this.playTone('sawtooth', 180 * p, 310 * p, 0.14, 0.13, 0.01);
      this.playNoise(0.13, 'bandpass', 900 * p, 1400 * p, 2.6, 0.14, 0.01);
    } else if (kind === 'boar') {
      // Heavy snort + hoof scrape
      this.playTone('sawtooth', 95 * p, 140 * p, 0.18, 0.16, 0.01);
      this.playNoise(0.16, 'bandpass', 620 * p, 320 * p, 1.8, 0.18, 0.01);
    } else {
      // Sharp hollow beak clack-shriek
      this.playTone('triangle', 640 * p, 420 * p, 0.07, 0.16, 0.001);
      this.playTone('triangle', 720 * p, 480 * p, 0.07, 0.15, 0.001, 0.07);
    }
  }

  public playEnemyDefeat(): void {
    const p = this.rand(0.92, 1.08);
    // Dry shadowy puff + scatter clatter
    this.playTone('triangle', 145 * p, 42, 0.18, 0.28, 0.002);
    this.playNoise(0.22, 'bandpass', 680 * p, 180, 1.2, 0.26, 0.004);
  }

  public playWaterSplash(): void {
    const p = this.rand(0.92, 1.08);
    this.playTone('sine', 160 * p, 52, 0.18, 0.26, 0.002);
    this.playNoise(0.34, 'bandpass', 880 * p, 260, 1.1, 0.32, 0.006);
  }

  public playPlayerHurt(): void {
    this.playTone('sawtooth', 155, 46, 0.18, 0.36, 0.001);
    this.playNoise(0.14, 'lowpass', 720, 180, 1.4, 0.3, 0.001);
  }
}

export const sfx = new CombatSoundEngine();
