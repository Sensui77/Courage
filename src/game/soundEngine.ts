// Procedural WebAudio Foley & Impact Synthesizer tuned specifically for tactile zero-HUD Game Feel

class CombatSoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.14;

      this.master = this.ctx.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);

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

  public playSkidPivot(): void {
    const p = this.rand(0.92, 1.1);
    this.playNoise(0.095, 'bandpass', 1150 * p, 420 * p, 2.0, 0.13, 0.003);
    this.playTone('triangle', 135 * p, 72 * p, 0.06, 0.08, 0.002);
  }

  public playJump(vaultBoost = false): void {
    const p = this.rand(0.95, 1.06) * (vaultBoost ? 1.14 : 1.0);
    this.playNoise(0.12, 'bandpass', 280 * p, 780 * p, 1.2, vaultBoost ? 0.2 : 0.14, 0.006);
    this.playTone('sine', 135 * p, 275 * p, 0.1, vaultBoost ? 0.16 : 0.11, 0.004);
    if (vaultBoost) {
      this.playTone('triangle', 320 * p, 560 * p, 0.09, 0.09, 0.003);
    }
  }

  public playMantleVault(): void {
    const p = this.rand(0.94, 1.08);
    this.playNoise(0.08, 'bandpass', 620 * p, 290 * p, 1.8, 0.15, 0.002);
    this.playTone('triangle', 160 * p, 320 * p, 0.095, 0.13, 0.003);
  }

  public playLand(impactSpeed: number): void {
    const intensity = Math.min(1.4, Math.max(0.35, impactSpeed / 10));
    const p = this.rand(0.92, 1.08);
    this.playTone('triangle', 105 * p, 38 * p, 0.11, 0.22 * intensity);
    this.playNoise(0.09, 'lowpass', 540 * p, 140, 1.0, 0.18 * intensity, 0.003);
  }

  public playDash(): void {
    const p = this.rand(0.94, 1.08);
    this.playNoise(0.14, 'bandpass', 920 * p, 260 * p, 1.3, 0.25, 0.005);
    this.playTone('triangle', 190 * p, 72 * p, 0.09, 0.15, 0.002);
  }

  public playSwing(comboIdx: number, tempoBoost: boolean, heavySmash = false): void {
    const basePitch = (1.0 + comboIdx * 0.12) * this.rand(0.95, 1.05);
    if (heavySmash) {
      this.playNoise(0.24, 'bandpass', 580, 155, 1.5, 0.4, 0.01);
      this.playTone('sawtooth', 175, 48, 0.19, 0.18, 0.006);
      return;
    }

    const dur = comboIdx >= 2 ? 0.175 : 0.125;
    const gain = tempoBoost ? 0.31 : 0.22;
    this.playNoise(dur, 'bandpass', 760 * basePitch, 220 * basePitch, 1.6, gain, 0.008);
    this.playTone('triangle', 215 * basePitch, 85 * basePitch, dur * 0.8, 0.11);

    if (comboIdx === 2) {
      // Rising billhook uppercut sweep!
      this.playTone('sine', 240 * basePitch, 520 * basePitch, 0.13, 0.12, 0.004);
    } else if (comboIdx === 3) {
      // Whirling execution spin cleave!
      this.playNoise(0.22, 'bandpass', 1100, 290, 1.3, 0.34, 0.005);
      this.playTone('triangle', 460, 120, 0.16, 0.14, 0.003);
    }

    if (tempoBoost) {
      this.playTone('sine', 880 * basePitch, 1340 * basePitch, 0.085, 0.12, 0.002);
    }
  }

  public playAirSlash(): void {
    const p = this.rand(0.95, 1.07);
    this.playNoise(0.13, 'bandpass', 1240 * p, 420 * p, 1.8, 0.24, 0.004);
    this.playTone('sine', 340 * p, 620 * p, 0.09, 0.11, 0.002);
  }

  public playUppercutLaunch(): void {
    const p = this.rand(0.94, 1.07);
    this.playTone('triangle', 160 * p, 440 * p, 0.15, 0.24, 0.002);
    this.playNoise(0.1, 'bandpass', 1250 * p, 520 * p, 1.8, 0.22, 0.002);
  }

  public playTempoGlint(): void {
    this.playTone('sine', 1420, 1860, 0.045, 0.055, 0.001);
    this.playNoise(0.025, 'highpass', 2400, 1800, 2.0, 0.04, 0.001);
  }

  public playChargeTick(progress: number): void {
    const f = 190 + progress * 260;
    this.playTone('triangle', f, f * 0.82, 0.045, 0.068, 0.002);
    this.playNoise(0.035, 'bandpass', 900 + progress * 650, 600, 3.2, 0.05, 0.002);
  }

  public playChargeReady(tier: 1 | 2 = 2): void {
    if (tier === 1) {
      this.playTone('triangle', 540, 760, 0.075, 0.12, 0.001);
      this.playNoise(0.04, 'bandpass', 1600, 900, 2.5, 0.08, 0.001);
      return;
    }
    this.playTone('triangle', 760, 1180, 0.1, 0.18, 0.001);
    this.playTone('sine', 1520, 1560, 0.15, 0.13, 0.002);
    this.playNoise(0.055, 'bandpass', 2300, 1100, 2.5, 0.13, 0.001);
  }

  public playHitImpact(heaviness = 1.0, tempoBoost = false, armoredClink = false): void {
    const p = this.rand(0.92, 1.09);

    if (armoredClink) {
      this.playTone('square', 520 * p, 310 * p, 0.08, 0.14, 0.001);
      this.playTone('sine', 1180 * p, 890 * p, 0.11, 0.12, 0.001);
      this.playNoise(0.07, 'bandpass', 1800 * p, 900 * p, 3.5, 0.18, 0.001);
      return;
    }

    const subGain = Math.min(0.54, 0.28 * heaviness);
    this.playTone('triangle', 138 * p, 34, 0.11 + 0.03 * heaviness, subGain, 0.001);
    this.playTone('sine', 92 * p, 28, 0.13 + 0.04 * heaviness, subGain * 0.9, 0.001);

    this.playNoise(
      0.085 * Math.min(1.4, heaviness),
      'bandpass',
      1350 * p,
      340 * p,
      1.5,
      Math.min(0.42, 0.26 * heaviness),
      0.001
    );

    this.playTone('sawtooth', 240 * p, 62, 0.065, 0.15 * Math.min(1.5, heaviness), 0.001);

    if (tempoBoost) {
      this.playTone('triangle', 620 * p, 950 * p, 0.09, 0.13, 0.002, 0.01);
    }
  }

  public playHomeRunLaunch(): void {
    const p = this.rand(0.94, 1.06);
    this.playTone('triangle', 185 * p, 28, 0.24, 0.56, 0.001);
    this.playTone('sawtooth', 330 * p, 52, 0.13, 0.3, 0.001);
    this.playNoise(0.17, 'bandpass', 1680 * p, 260, 1.3, 0.45, 0.001);
    this.playNoise(0.24, 'bandpass', 650, 190, 1.8, 0.24, 0.02, 0.03);
  }

  public playSuperVolley(): void {
    const p = this.rand(0.95, 1.06);
    // Volcanic cannonball bat-crack + metallic harmonic ring!
    this.playTone('triangle', 220 * p, 26, 0.26, 0.58, 0.001);
    this.playTone('sine', 1040 * p, 1480 * p, 0.18, 0.2, 0.001);
    this.playTone('sawtooth', 390 * p, 68, 0.12, 0.28, 0.001);
    this.playNoise(0.2, 'bandpass', 1900 * p, 240, 1.4, 0.46, 0.001);
  }

  public playProjectileSpit(): void {
    const p = this.rand(0.92, 1.12);
    this.playTone('sine', 520 * p, 240 * p, 0.08, 0.14, 0.002);
    this.playNoise(0.075, 'bandpass', 1500 * p, 580 * p, 2.2, 0.18, 0.002);
  }

  public playProjectileDeflect(): void {
    const p = this.rand(0.95, 1.06);
    // Iconic Ultrakill/Zelda/Baseball wrought-iron home-run parry crack!
    this.playTone('triangle', 260 * p, 68, 0.14, 0.42, 0.001);
    this.playTone('sine', 1120 * p, 1680 * p, 0.22, 0.24, 0.001);
    this.playTone('triangle', 1680 * p, 1520 * p, 0.18, 0.15, 0.001, 0.015);
    this.playNoise(0.11, 'bandpass', 2400 * p, 820 * p, 2.0, 0.34, 0.001);
  }

  public playWallSplat(): void {
    const p = this.rand(0.9, 1.08);
    this.playTone('triangle', 118 * p, 28, 0.19, 0.48, 0.001);
    this.playNoise(0.15, 'lowpass', 1100 * p, 180, 1.2, 0.4, 0.001);
    this.playNoise(0.18, 'bandpass', 1900 * p, 650, 2.4, 0.18, 0.004, 0.045);
  }

  public playBowlingClash(): void {
    const p = this.rand(0.92, 1.1);
    this.playTone('triangle', 290 * p, 72, 0.11, 0.34, 0.001);
    this.playTone('triangle', 240 * p, 58, 0.12, 0.3, 0.001, 0.028);
    this.playNoise(0.11, 'bandpass', 1400 * p, 420, 1.9, 0.3, 0.001);
  }

  public playPlungeSlam(heightScale = 1.0): void {
    const mult = Math.min(1.75, Math.max(0.8, heightScale));
    this.playTone('sine', 125, 24, 0.28 * mult, 0.56, 0.001);
    this.playTone('triangle', 165, 32, 0.22 * mult, 0.42, 0.001);
    this.playNoise(0.24 * mult, 'lowpass', 950, 120, 1.1, 0.45, 0.002);
  }

  public playShockwaveStomp(): void {
    const p = this.rand(0.94, 1.06);
    this.playTone('sine', 108 * p, 26, 0.3, 0.44, 0.002);
    this.playNoise(0.22, 'lowpass', 620 * p, 95, 1.2, 0.34, 0.003);
  }

  public playHookThrow(): void {
    const p = this.rand(0.95, 1.06);
    this.playNoise(0.095, 'bandpass', 1850 * p, 620 * p, 2.0, 0.25, 0.002);
    this.playTone('triangle', 420 * p, 820 * p, 0.085, 0.13, 0.002);
  }

  public playHookLatch(kind: 'flesh' | 'stone' | 'interrupt'): void {
    const p = this.rand(0.95, 1.06);
    if (kind === 'interrupt') {
      this.playCourageParry();
      return;
    }
    if (kind === 'stone') {
      this.playTone('square', 700 * p, 460 * p, 0.07, 0.15, 0.001);
      this.playTone('sine', 1400 * p, 1220 * p, 0.095, 0.13, 0.001);
      this.playNoise(0.06, 'bandpass', 2100, 900, 2.8, 0.2, 0.001);
    } else {
      this.playTone('sawtooth', 360 * p, 140 * p, 0.08, 0.22, 0.001);
      this.playNoise(0.07, 'bandpass', 1500 * p, 520, 1.8, 0.26, 0.001);
    }
  }

  public playHookYank(): void {
    const p = this.rand(0.95, 1.07);
    this.playTone('triangle', 180 * p, 410 * p, 0.11, 0.22, 0.002);
    this.playNoise(0.12, 'bandpass', 980 * p, 340 * p, 1.7, 0.27, 0.003);
  }

  public playTetherStrain(tension01: number): void {
    const f = 175 + tension01 * 210;
    this.playTone('triangle', f, f * 0.84, 0.04, 0.055 + tension01 * 0.045, 0.002);
    this.playNoise(0.032, 'bandpass', 850 + tension01 * 900, 480, 3.0, 0.05 + tension01 * 0.04, 0.002);
  }

  public playWhipThrow(): void {
    const p = this.rand(0.95, 1.06);
    // Crisp bullwhip snap + heavy centrifugal fling!
    this.playNoise(0.06, 'highpass', 2600 * p, 1100 * p, 2.2, 0.36, 0.001);
    this.playNoise(0.18, 'bandpass', 820 * p, 220 * p, 1.5, 0.28, 0.015, 0.015);
    this.playTone('triangle', 320 * p, 95 * p, 0.13, 0.22, 0.002);
  }

  public playSpringboardKick(): void {
    const p = this.rand(0.94, 1.06);
    this.playTone('triangle', 145 * p, 380 * p, 0.14, 0.28, 0.001);
    this.playNoise(0.09, 'bandpass', 1200 * p, 420 * p, 1.6, 0.24, 0.002);
  }

  public playHookResetChime(): void {
    this.playTone('sine', 960, 1440, 0.07, 0.09, 0.001);
  }

  public playCourageParry(): void {
    this.playTone('triangle', 150, 32, 0.24, 0.52, 0.001);
    this.playTone('sine', 920, 895, 0.28, 0.24, 0.001);
    this.playTone('triangle', 1385, 1340, 0.22, 0.17, 0.001);
    this.playNoise(0.09, 'highpass', 1800, 800, 2.2, 0.34, 0.001);
  }

  public playEnemyTelegraph(kind: 'hound' | 'boar' | 'stalker' | 'spitter'): void {
    const p = this.rand(0.93, 1.08);
    if (kind === 'hound') {
      this.playTone('sawtooth', 180 * p, 310 * p, 0.14, 0.13, 0.01);
      this.playNoise(0.13, 'bandpass', 900 * p, 1400 * p, 2.6, 0.14, 0.01);
    } else if (kind === 'boar') {
      this.playTone('sawtooth', 95 * p, 145 * p, 0.18, 0.17, 0.01);
      this.playNoise(0.16, 'bandpass', 620 * p, 320 * p, 1.8, 0.18, 0.01);
    } else if (kind === 'spitter') {
      // Rattling quill-throat click before spitting!
      this.playTone('sine', 420 * p, 780 * p, 0.12, 0.12, 0.008);
      this.playNoise(0.1, 'bandpass', 2100 * p, 1300 * p, 3.2, 0.13, 0.005);
    } else {
      this.playTone('triangle', 640 * p, 420 * p, 0.07, 0.16, 0.001);
      this.playTone('triangle', 720 * p, 480 * p, 0.07, 0.15, 0.001, 0.07);
    }
  }

  public playEnemyDefeat(): void {
    const p = this.rand(0.92, 1.08);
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
