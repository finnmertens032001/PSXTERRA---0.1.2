/**
 * Pure synthesized Web Audio API ambience (zero external audio files):
 * - Wind noise band-passed & modulated by global wind speed
 * - River/water rushing noise scaling with distance to nearby water
 * - Subtle daytime birdsong chirps & nighttime cricket pulses
 * - Surface-aware footsteps (grass | dirt | rock | asphalt)
 * Unlocked strictly on user gesture; respects master volume and mute state.
 */

export type FootstepSurface = 'grass' | 'dirt' | 'rock' | 'asphalt' | 'splash';

export class AmbienceAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private envFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private waterGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private rainLowFilter: BiquadFilterNode | null = null;
  private rainHighGain: GainNode | null = null;
  private snowWindGain: GainNode | null = null;
  private snowWindFilter: BiquadFilterNode | null = null;
  private underwaterGain: GainNode | null = null;
  private gladePadGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private torchPlaceBuf: AudioBuffer | null = null;
  private torchBreakBuf: AudioBuffer | null = null;
  private torchExtinguishBuf: AudioBuffer | null = null;
  private torchRelightBuf: AudioBuffer | null = null;
  private enabled = true;
  private volume = 0.45;
  private unlocked = false;
  private isUnderwater = false;
  private birdTimer = 2.0;
  private cricketTimer = 0.6;

  constructor(enabled: boolean, volume: number) {
    this.enabled = enabled;
    this.volume = Math.max(0, Math.min(1, volume));
  }

  unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.enabled ? this.volume : 0;
      this.masterGain.connect(ctx.destination);

      // Low-pass muffling filter for underwater ambience (20 kHz = transparent above water)
      const envFilter = ctx.createBiquadFilter();
      envFilter.type = 'lowpass';
      envFilter.frequency.value = 20000;
      envFilter.Q.value = 0.7;
      envFilter.connect(this.masterGain);
      this.envFilter = envFilter;

      // Shared 2-second white noise buffer
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      // Looping filtered wind
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = buf;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 0.85;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.05;
      windSrc.connect(windFilter).connect(windGain).connect(envFilter);
      windSrc.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      // Looping river/stream noise
      const waterSrc = ctx.createBufferSource();
      waterSrc.buffer = buf;
      waterSrc.loop = true;
      const waterFilter = ctx.createBiquadFilter();
      waterFilter.type = 'lowpass';
      waterFilter.frequency.value = 950;
      const waterGain = ctx.createGain();
      waterGain.gain.value = 0;
      waterSrc.connect(waterFilter).connect(waterGain).connect(envFilter);
      waterSrc.start();
      this.waterGain = waterGain;

      // Looping rainfall body (warm low/mid wash) + patter shimmer (routed through underwater lowpass)
      const rainSrc = ctx.createBufferSource();
      rainSrc.buffer = buf;
      rainSrc.loop = true;
      const rainLowFilter = ctx.createBiquadFilter();
      rainLowFilter.type = 'lowpass';
      rainLowFilter.frequency.value = 1800;
      const rainGain = ctx.createGain();
      rainGain.gain.value = 0;
      rainSrc.connect(rainLowFilter).connect(rainGain).connect(envFilter);
      rainSrc.start();
      this.rainLowFilter = rainLowFilter;
      this.rainGain = rainGain;

      const rainHighSrc = ctx.createBufferSource();
      rainHighSrc.buffer = buf;
      rainHighSrc.loop = true;
      const rainHighFilter = ctx.createBiquadFilter();
      rainHighFilter.type = 'bandpass';
      rainHighFilter.frequency.value = 4200;
      rainHighFilter.Q.value = 0.7;
      const rainHighGain = ctx.createGain();
      rainHighGain.gain.value = 0;
      rainHighSrc.connect(rainHighFilter).connect(rainHighGain).connect(envFilter);
      rainHighSrc.start(0, 0.7);
      this.rainHighGain = rainHighGain;

      // Soft muffled whistling air layer for snowfall / mountain blizzard
      const snowSrc = ctx.createBufferSource();
      snowSrc.buffer = buf;
      snowSrc.loop = true;
      const snowWindFilter = ctx.createBiquadFilter();
      snowWindFilter.type = 'bandpass';
      snowWindFilter.frequency.value = 580;
      snowWindFilter.Q.value = 2.1;
      const snowWindGain = ctx.createGain();
      snowWindGain.gain.value = 0;
      snowSrc.connect(snowWindFilter).connect(snowWindGain).connect(envFilter);
      snowSrc.start(0, 1.15);
      this.snowWindFilter = snowWindFilter;
      this.snowWindGain = snowWindGain;

      // Looping low submerged rumble (only audible underwater)
      const uwSrc = ctx.createBufferSource();
      uwSrc.buffer = buf;
      uwSrc.loop = true;
      const uwFilter = ctx.createBiquadFilter();
      uwFilter.type = 'lowpass';
      uwFilter.frequency.value = 145;
      uwFilter.Q.value = 1.1;
      const uwGain = ctx.createGain();
      uwGain.gain.value = 0;
      uwSrc.connect(uwFilter).connect(uwGain).connect(this.masterGain);
      uwSrc.start();
      this.underwaterGain = uwGain;

      // Meditative warm harmonic pad (strictly faded in inside Sunny Glade at Golden Hour)
      const gladePadGain = ctx.createGain();
      gladePadGain.gain.value = 0;
      const padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 620;
      padFilter.connect(gladePadGain).connect(envFilter);
      const freqs = [174.61, 261.63, 329.63]; // Soft F major calm open chord
      for (const f of freqs) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = f;
        const og = ctx.createGain();
        og.gain.value = f === 174.61 ? 0.38 : 0.22;
        osc.connect(og).connect(padFilter);
        osc.start();
      }
      this.gladePadGain = gladePadGain;

      // Pre-render torch SFX once into reusable AudioBuffers (zero node churn during play)
      this.bakeTorchBuffers(ctx);

      this.unlocked = true;
    } catch {
      // Ignore blocked audio contexts gracefully
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? this.volume : 0, this.ctx.currentTime, 0.08);
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && this.enabled) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.08);
    }
  }

  setUnderwater(underwater: boolean, depthM = 0): void {
    this.isUnderwater = underwater;
    if (!this.unlocked || !this.ctx) return;
    const now = this.ctx.currentTime;
    const dNorm = Math.max(0, Math.min(1, depthM / 10));
    if (this.envFilter) {
      const targetFreq = underwater ? 380 - dNorm * 170 : 20000;
      this.envFilter.frequency.setTargetAtTime(targetFreq, now, underwater ? 0.09 : 0.07);
    }
    if (this.underwaterGain) {
      this.underwaterGain.gain.setTargetAtTime(underwater ? 0.24 + dNorm * 0.14 : 0, now, 0.12);
    }
  }

  update(
    dt: number,
    windSpeed: number,
    nightFactor: number,
    waterDistM: number,
    gladeAura = 0,
    rainIntensity = 0,
    snowIntensity = 0,
    stormIntensity = 0,
  ): void {
    if (!this.unlocked || !this.ctx || !this.enabled || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const calm = Math.max(0, Math.min(1, gladeAura));
    const rain = Math.max(0, Math.min(1, rainIntensity));
    const snow = Math.max(0, Math.min(1, snowIntensity));
    const storm = Math.max(0, Math.min(1, stormIntensity));

    if (this.windGain && this.windFilter) {
      const calmWind = windSpeed * (1 - calm * 0.55);
      const wg = Math.min(0.32, 0.04 + calmWind * 0.068 + storm * 0.045);
      this.windGain.gain.setTargetAtTime(wg, now, 0.28);
      this.windFilter.frequency.setTargetAtTime(220 + calmWind * 215 + storm * 120, now, 0.3);
    }

    if (this.rainGain && this.rainLowFilter && this.rainHighGain) {
      const rg = rain * (0.19 + storm * 0.07);
      this.rainGain.gain.setTargetAtTime(rg, now, 0.32);
      this.rainLowFilter.frequency.setTargetAtTime(1150 + rain * 1550, now, 0.35);
      this.rainHighGain.gain.setTargetAtTime(rain * rain * 0.085, now, 0.32);
    }

    if (this.snowWindGain && this.snowWindFilter) {
      const sg = snow * Math.min(1, 0.35 + windSpeed * 0.32) * 0.14;
      this.snowWindGain.gain.setTargetAtTime(sg, now, 0.45);
      this.snowWindFilter.frequency.setTargetAtTime(420 + windSpeed * 185, now, 0.5);
    }

    if (this.gladePadGain) {
      const gladeWeather = 1 - Math.min(1, rain * 1.4 + snow * 0.8 + storm * 0.8);
      this.gladePadGain.gain.setTargetAtTime(calm * (1 - nightFactor) * gladeWeather * 0.042, now, 0.6);
    }

    if (this.waterGain) {
      const near = waterDistM < 110 ? Math.max(0, 1 - waterDistM / 110) : 0;
      this.waterGain.gain.setTargetAtTime(near * near * 0.22, now, 0.2);
    }

    // Silence wildlife during heavy rain, snowstorms, or strong thunder
    const quietWeather = rain > 0.32 || snow > 0.42 || storm > 0.5;

    // Occasional birdsong during daylight (slightly warmer & livelier inside Sunny Glade at Golden Hour)
    if (nightFactor < 0.35 && !quietWeather) {
      this.birdTimer -= dt * (1 + calm * 0.65);
      if (this.birdTimer <= 0) {
        this.birdTimer = (calm > 0.3 ? 1.8 : 2.6) + Math.random() * (calm > 0.3 ? 3.2 : 5.2);
        this.playBirdChirp();
      }
    }

    // Soft rhythmic crickets at night
    if (nightFactor > 0.52 && !quietWeather) {
      this.cricketTimer -= dt;
      if (this.cricketTimer <= 0) {
        this.cricketTimer = 0.55 + Math.random() * 0.9;
        this.playCricketPulse();
      }
    }
  }

  /**
   * Synthesized thunder: close lightning has a sharp cracking snap + booming roll,
   * while distant thunder rolls low and soft across the horizon with no crack.
   */
  playThunder(intensity = 0.8, distance01 = 0.5, isDistant = false): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dest = this.envFilter ?? this.masterGain;
    const k = Math.max(0.2, Math.min(1, intensity));
    const d = Math.max(0, Math.min(1, distance01));
    const far = isDistant || d >= 0.55;

    // Deep low-pass rolling rumble
    const rumbleDur = far ? 4.2 + Math.random() * 1.8 : 2.8 + Math.random() * 1.5;
    const rSrc = this.ctx.createBufferSource();
    rSrc.buffer = this.noiseBuffer;
    rSrc.loop = true;
    const rFilter = this.ctx.createBiquadFilter();
    rFilter.type = 'lowpass';
    const startCut = far ? 220 + (1 - d) * 140 : 620 - d * 240;
    rFilter.frequency.setValueAtTime(Math.max(130, startCut), now);
    rFilter.frequency.exponentialRampToValueAtTime(far ? 78 : 95, now + rumbleDur);
    rFilter.Q.value = far ? 0.85 : 1.1;

    const rGain = this.ctx.createGain();
    const peak = (far ? 0.28 : 0.42) * k * (1 - d * 0.35);
    const attack = far ? 0.45 + Math.random() * 0.35 : 0.045;
    rGain.gain.setValueAtTime(0.001, now);
    rGain.gain.linearRampToValueAtTime(peak, now + attack);
    // Secondary rolling swell for realistic echo off ridges
    const echoAt = now + attack + 0.55 + Math.random() * 0.45;
    rGain.gain.linearRampToValueAtTime(peak * 0.48, echoAt - 0.22);
    rGain.gain.linearRampToValueAtTime(peak * 0.72, echoAt);
    rGain.gain.exponentialRampToValueAtTime(0.001, now + rumbleDur);

    rSrc.connect(rFilter).connect(rGain).connect(dest);
    rSrc.start(now, Math.random() * 1.4, rumbleDur + 0.15);

    // Close strike crack + mid slap (omitted for distant sheet thunder)
    if (!far) {
      const cSrc = this.ctx.createBufferSource();
      cSrc.buffer = this.noiseBuffer;
      const cFilter = this.ctx.createBiquadFilter();
      cFilter.type = 'bandpass';
      cFilter.frequency.setValueAtTime(1650 - d * 700, now);
      cFilter.frequency.exponentialRampToValueAtTime(220, now + 0.42);
      cFilter.Q.value = 0.65;
      const cGain = this.ctx.createGain();
      const cPeak = 0.32 * k * (1 - d * 0.6);
      cGain.gain.setValueAtTime(0.001, now);
      cGain.gain.linearRampToValueAtTime(cPeak, now + 0.012);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      cSrc.connect(cFilter).connect(cGain).connect(dest);
      cSrc.start(now, Math.random() * 1.2, 0.52);

      // Sub-bass pressure punch
      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(76, now);
      sub.frequency.exponentialRampToValueAtTime(32, now + 0.42);
      const subG = this.ctx.createGain();
      subG.gain.setValueAtTime(0.001, now);
      subG.gain.linearRampToValueAtTime(0.22 * k * (1 - d * 0.5), now + 0.025);
      subG.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      sub.connect(subG).connect(dest);
      sub.start(now);
      sub.stop(now + 0.5);
    }
  }

  playFootstep(surface: FootstepSurface, running: boolean): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dest = this.envFilter ?? this.masterGain;

    if (surface === 'splash') {
      // Wet splashing footstep: bright short burst + lower slosh body
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1450 + Math.random() * 450, now);
      bp.frequency.exponentialRampToValueAtTime(520, now + 0.16);
      bp.Q.value = 0.85;
      const gain = this.ctx.createGain();
      const peak = running ? 0.22 : 0.14;
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(peak, now + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
      src.connect(bp).connect(gain).connect(dest);
      src.start(now, Math.random() * 1.2, 0.22);
      return;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = surface === 'rock' || surface === 'asphalt' ? 'bandpass' : 'lowpass';
    filter.frequency.value =
      surface === 'grass' ? 700 : surface === 'dirt' ? 1100 : surface === 'rock' ? 1650 : 1900;
    filter.Q.value = surface === 'rock' || surface === 'asphalt' ? 1.8 : 0.9;

    const gain = this.ctx.createGain();
    const peak = (running ? 0.16 : 0.1) * (surface === 'grass' ? 0.75 : 1.0);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    src.connect(filter).connect(gain).connect(dest);
    src.start(now, Math.random() * 1.4, 0.11);
  }

  playSplash(intensity = 0.6): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const k = Math.max(0.15, Math.min(1, intensity));
    const dest = this.masterGain;

    // Surface spray burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1750 + k * 650, now);
    filter.frequency.exponentialRampToValueAtTime(280, now + 0.34 + k * 0.25);
    filter.Q.value = 0.7;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.18 + k * 0.22, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38 + k * 0.28);
    src.connect(filter).connect(gain).connect(dest);
    src.start(now, Math.random() * 1.0, 0.72);

    // Low plunge thump
    const osc = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150 + k * 60, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.22);
    thumpGain.gain.setValueAtTime(0.001, now);
    thumpGain.gain.linearRampToValueAtTime(0.14 * k, now + 0.015);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(thumpGain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  playSwimStroke(): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dest = this.isUnderwater ? this.masterGain : (this.envFilter ?? this.masterGain);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(this.isUnderwater ? 260 : 620, now);
    filter.frequency.exponentialRampToValueAtTime(this.isUnderwater ? 140 : 280, now + 0.28);
    filter.Q.value = 1.0;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(this.isUnderwater ? 0.14 : 0.12, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    src.connect(filter).connect(gain).connect(dest);
    src.start(now, Math.random() * 1.2, 0.36);
  }

  playSurfaceGasp(): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(920, now);
    filter.frequency.exponentialRampToValueAtTime(2200, now + 0.16);
    filter.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.035);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.26);
  }

  private bakeTorchBuffers(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const makeBuf = (durSec: number, fill: (out: Float32Array, sr: number) => void): AudioBuffer => {
      const len = Math.max(1, Math.round(sr * durSec));
      const b = ctx.createBuffer(1, len, sr);
      fill(b.getChannelData(0), sr);
      return b;
    };

    // Place: soft wooden thud + warm ignition puff
    this.torchPlaceBuf = makeBuf(0.19, (out, rate) => {
      let ph = 0;
      let lp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.095) {
          const freq = 165 * Math.pow(72 / 165, t / 0.085);
          ph += freq / rate;
          const tri = 4 * Math.abs((ph % 1) - 0.5) - 1;
          const env = t < 0.008 ? t / 0.008 : Math.exp(-(t - 0.008) * 38);
          sample += tri * env * 0.18;
        }
        if (t >= 0.015 && t < 0.18) {
          const nt = t - 0.015;
          const n = Math.random() * 2 - 1;
          lp += (n - lp) * (0.28 - Math.min(0.18, nt * 0.9));
          const env = nt < 0.017 ? nt / 0.017 : Math.exp(-(nt - 0.017) * 26);
          sample += lp * env * 0.22;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Break: crisp wood snap + quick spark crackle
    this.torchBreakBuf = makeBuf(0.14, (out, rate) => {
      let ph = 0;
      let prev = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.075) {
          const freq = 280 * Math.pow(95 / 280, t / 0.065);
          ph += freq / rate;
          const sq = (ph % 1) < 0.5 ? 1 : -1;
          const env = t < 0.005 ? t / 0.005 : Math.exp(-(t - 0.005) * 48);
          sample += sq * env * 0.085;
        }
        if (t < 0.13) {
          const n = Math.random() * 2 - 1;
          const hp = n - prev * 0.72;
          prev = n;
          const env = t < 0.008 ? t / 0.008 : Math.exp(-(t - 0.008) * 34);
          sample += hp * env * 0.18;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Extinguish: soft falling steam hiss
    this.torchExtinguishBuf = makeBuf(0.25, (out, rate) => {
      let lp = 0;
      let prev = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const n = Math.random() * 2 - 1;
        const hp = n - prev * 0.55;
        prev = n;
        const cut = Math.max(0.08, 0.55 - t * 1.9);
        lp += (hp - lp) * cut;
        const env = t < 0.014 ? t / 0.014 : Math.exp(-(t - 0.014) * 16);
        out[i] = Math.max(-1, Math.min(1, lp * env * 0.24));
      }
    });

    // Relight: brief flint tick + warm flare puff
    this.torchRelightBuf = makeBuf(0.22, (out, rate) => {
      let prev = 0;
      let lp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.05) {
          const n = Math.random() * 2 - 1;
          const hp = n - prev * 0.85;
          prev = n;
          const env = t < 0.005 ? t / 0.005 : Math.exp(-(t - 0.005) * 85);
          sample += hp * env * 0.14;
        }
        if (t >= 0.025 && t < 0.21) {
          const nt = t - 0.025;
          const n = Math.random() * 2 - 1;
          lp += (n - lp) * (0.16 + Math.min(0.18, nt * 0.8));
          const env = nt < 0.025 ? nt / 0.025 : Math.exp(-(nt - 0.025) * 24);
          sample += lp * env * 0.24;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });
  }

  private playCachedBuffer(buf: AudioBuffer | null): void {
    if (!buf || !this.unlocked || !this.ctx || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.envFilter ?? this.masterGain);
    src.start();
  }

  playTorchPlace(): void {
    this.playCachedBuffer(this.torchPlaceBuf);
  }

  playTorchBreak(): void {
    this.playCachedBuffer(this.torchBreakBuf);
  }

  playTorchExtinguish(): void {
    this.playCachedBuffer(this.torchExtinguishBuf);
  }

  playTorchRelight(): void {
    this.playCachedBuffer(this.torchRelightBuf);
  }

  private playBirdChirp(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const base = 2200 + Math.random() * 1400;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.32, now + 0.06);
    osc.frequency.exponentialRampToValueAtTime(base * 0.92, now + 0.12);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.032, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain).connect(this.envFilter ?? this.masterGain);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  private playCricketPulse(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 3900 + Math.random() * 450;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.014, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain).connect(this.envFilter ?? this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.unlocked = false;
  }
}
