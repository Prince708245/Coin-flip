'use strict';

(function () {
  // =========================================================================
  // DOM References
  // =========================================================================
  const rootEl = document.documentElement;
  const themeColorMeta = document.getElementById('theme-color-meta');
  const soundToggleBtn = document.getElementById('sound-toggle');
  const themeToggleBtn = document.getElementById('theme-toggle');
  const coinTrigger = document.getElementById('coin-trigger');
  const coinArcEl = document.getElementById('coin-arc');
  const coinEl = document.getElementById('coin');
  const coinShadowEl = document.getElementById('coin-shadow');
  const resultBadge = document.getElementById('result-badge');
  const flipBtn = document.getElementById('flip-btn');
  const headsCountEl = document.getElementById('heads-count');
  const tailsCountEl = document.getElementById('tails-count');
  const resetBtn = document.getElementById('reset-btn');
  const installBtn = document.getElementById('install-btn');

  // =========================================================================
  // App State
  // =========================================================================
  const STORAGE_KEYS = {
    theme: 'coinflip-theme',
    muted: 'coinflip-muted',
  };

  let currentRotation = 0; // Cumulative degrees; 0 mod 360 = Heads, 180 mod 360 = Tails
  let isFlipping = false;
  let headsCount = 0;
  let tailsCount = 0;
  let isMuted = false;
  let audioCtx = null;
  let landingTimeoutId = null;
  let deferredInstallPrompt = null;

  const darkMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  // =========================================================================
  // 1. Cryptographically Secure 50/50 RNG (Zero Bias)
  // =========================================================================
  function getSecureCoinOutcome() {
    const buffer = new Uint32Array(1);
    window.crypto.getRandomValues(buffer);
    return buffer[0] % 2; // 0 = Heads, 1 = Tails
  }

  // =========================================================================
  // 2. Mobile-Safe Web Audio API Metallic Coin Synthesis
  // =========================================================================
  function unlockAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }

    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(function () {
        // Ignore autoplay rejection if triggered outside user gesture
      });
    }

    return audioCtx;
  }

  function playMetallicFlickSound() {
    if (isMuted) return;
    const ctx = unlockAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.32, now);
    masterGain.connect(ctx.destination);

    // Metallic coin-disc inharmonic partials (realistic ring)
    const partials = [
      { freq: 2620, peak: 0.42, decay: 0.42 },
      { freq: 4180, peak: 0.34, decay: 0.34 },
      { freq: 6190, peak: 0.22, decay: 0.24 },
      { freq: 8420, peak: 0.12, decay: 0.16 },
    ];

    partials.forEach(function (p) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.freq, now);
      // Tiny pitch shimmer right after flick impulse
      osc.frequency.exponentialRampToValueAtTime(p.freq * 0.994, now + p.decay);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(p.peak, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + p.decay);

      osc.connect(gain);
      gain.connect(masterGain);

      osc.start(now);
      osc.stop(now + p.decay + 0.02);
    });

    // Crisp thumb-flick impulse burst (8ms high-pass noise transient)
    const sampleCount = Math.floor(ctx.sampleRate * 0.012);
    const noiseBuffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
    }

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(4200, now);
    filter.Q.setValueAtTime(2.0, now);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.35, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.012);

    noiseSrc.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(masterGain);
    noiseSrc.start(now);
  }

  function playMetallicLandingSound() {
    if (isMuted || !audioCtx) return;
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(function () {});
    }

    const now = audioCtx.currentTime;
    const taps = [
      { offset: 0, gainScale: 0.16, freqBase: 2240, decay: 0.09 },
      { offset: 0.055, gainScale: 0.075, freqBase: 2560, decay: 0.065 },
    ];

    taps.forEach(function (tap) {
      const start = now + tap.offset;
      [1, 1.58].forEach(function (ratio, idx) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(tap.freqBase * ratio, start);

        const peak = tap.gainScale * (idx === 0 ? 1 : 0.55);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(peak, start + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + tap.decay);

        osc.connect(gain);
        gain.connect(audioCtx.destination);

        osc.start(start);
        osc.stop(start + tap.decay + 0.015);
      });
    });
  }

  // =========================================================================
  // 3. Safe Haptics (Gracefully Skips Unsupported Browsers like iOS Safari)
  // =========================================================================
  function triggerHaptic(pattern) {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch (_) {
        // Silently ignore if blocked by browser policy
      }
    }
  }

  // =========================================================================
  // 4. Core Flip Physics, Input Lock, Result Badge & Tally
  // =========================================================================
  function getFlipDurationMs() {
    return reducedMotionQuery.matches ? 360 : 1200;
  }

  function updateTallyUI() {
    headsCountEl.textContent = String(headsCount);
    tailsCountEl.textContent = String(tailsCount);
    resetBtn.disabled = isFlipping || (headsCount === 0 && tailsCount === 0);
  }

  function hideResultBadge() {
    resultBadge.classList.remove('is-visible');
    resultBadge.textContent = '';
  }

  function showResultBadge(label) {
    resultBadge.textContent = label;
    // Ensure transition triggers cleanly after text insertion
    requestAnimationFrame(function () {
      resultBadge.classList.add('is-visible');
    });
  }

  function flipCoin() {
    if (isFlipping) return;

    // Unlock audio immediately inside the user click/tap gesture
    unlockAudioContext();

    isFlipping = true;
    flipBtn.disabled = true;
    resetBtn.disabled = true;
    coinTrigger.setAttribute('aria-disabled', 'true');

    // Clear previous result immediately on toss start
    hideResultBadge();

    // Unbiased 50/50 cryptographic toss
    const outcome = getSecureCoinOutcome(); // 0 = Heads, 1 = Tails
    const resultLabel = outcome === 0 ? 'HEADS' : 'TAILS';

    // Accumulative 3D rotation: always spin forward by at least 1800deg (5 full spins)
    const currentMod = ((currentRotation % 360) + 360) % 360;
    const targetMod = outcome === 0 ? 0 : 180;
    const parityDelta = currentMod === targetMod ? 0 : 180;
    currentRotation += 1800 + parityDelta;

    // Trigger tactile haptic + synthesized metallic ping on start
    triggerHaptic(15);
    playMetallicFlickSound();

    // Restart parabolic toss arc and shadow animations cleanly
    coinArcEl.classList.remove('is-tossing');
    coinShadowEl.classList.remove('is-tossing');
    void coinArcEl.offsetWidth; // Force reflow so repeated tosses animate freshly
    coinArcEl.classList.add('is-tossing');
    coinShadowEl.classList.add('is-tossing');

    // Apply cumulative 3D rotation
    coinEl.style.transform = 'rotateY(' + currentRotation + 'deg)';

    const duration = getFlipDurationMs();
    clearTimeout(landingTimeoutId);
    landingTimeoutId = window.setTimeout(function () {
      isFlipping = false;
      flipBtn.disabled = false;
      coinTrigger.removeAttribute('aria-disabled');

      if (outcome === 0) {
        headsCount += 1;
      } else {
        tailsCount += 1;
      }

      updateTallyUI();
      showResultBadge(resultLabel);
      playMetallicLandingSound();
      triggerHaptic([20, 30, 20]);
    }, duration);
  }

  function resetTally() {
    if (isFlipping) return;
    headsCount = 0;
    tailsCount = 0;
    hideResultBadge();
    updateTallyUI();
    triggerHaptic(10);
  }

  // =========================================================================
  // 5. Sound Mute Toggle
  // =========================================================================
  function applyMuteState(muted) {
    isMuted = muted;
    soundToggleBtn.classList.toggle('is-muted', isMuted);
    soundToggleBtn.setAttribute('aria-pressed', String(isMuted));
    soundToggleBtn.setAttribute('aria-label', isMuted ? 'Unmute sound' : 'Mute sound');
    try {
      localStorage.setItem(STORAGE_KEYS.muted, isMuted ? '1' : '0');
    } catch (_) {}
  }

  function initSoundPreference() {
    let savedMuted = false;
    try {
      savedMuted = localStorage.getItem(STORAGE_KEYS.muted) === '1';
    } catch (_) {}
    applyMuteState(savedMuted);
  }

  // =========================================================================
  // 6. Theme Management (Auto System Preference + Manual Toggle)
  // =========================================================================
  function getEffectiveTheme() {
    const explicit = rootEl.getAttribute('data-theme');
    if (explicit === 'dark' || explicit === 'light') {
      return explicit;
    }
    return darkMediaQuery.matches ? 'dark' : 'light';
  }

  function syncThemeMeta() {
    const effective = getEffectiveTheme();
    const statusColor = effective === 'dark' ? '#000000' : '#F2F2F7';
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', statusColor);
    }
    themeToggleBtn.setAttribute(
      'aria-label',
      effective === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
    );
  }

  function toggleTheme() {
    const current = getEffectiveTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    rootEl.setAttribute('data-theme', next);
    try {
      localStorage.setItem(STORAGE_KEYS.theme, next);
    } catch (_) {}
    syncThemeMeta();
  }

  // Keep status bar theme-color synced if OS preference changes while in auto mode
  if (typeof darkMediaQuery.addEventListener === 'function') {
    darkMediaQuery.addEventListener('change', syncThemeMeta);
  }

  // =========================================================================
  // 7. Dynamic 512x512 Crisp App Icon via Offscreen HTML5 Canvas
  // =========================================================================
  function generateDynamicAppIcons() {
    try {
      const size = 512;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const cx = size / 2;
      const cy = size / 2;

      // Deep iOS studio backdrop (fills full 512x512 square cleanly for Apple squircle mask)
      const bgGrad = ctx.createLinearGradient(0, 0, size, size);
      bgGrad.addColorStop(0, '#242428');
      bgGrad.addColorStop(1, '#0C0C0E');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, size, size);

      // Subtle warm ambient studio radial behind coin
      const ambient = ctx.createRadialGradient(cx, cy, 60, cx, cy, 240);
      ambient.addColorStop(0, 'rgba(232, 193, 102, 0.22)');
      ambient.addColorStop(1, 'rgba(232, 193, 102, 0)');
      ctx.fillStyle = ambient;
      ctx.fillRect(0, 0, size, size);

      // Soft coin drop shadow
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 32;
      ctx.shadowOffsetY = 14;

      // Outer brushed gold coin disc (16% safe margin on all sides)
      const coinRadius = 172;
      const coinGrad = ctx.createLinearGradient(
        cx - coinRadius,
        cy - coinRadius,
        cx + coinRadius,
        cy + coinRadius
      );
      coinGrad.addColorStop(0, '#FBF0C9');
      coinGrad.addColorStop(0.32, '#E5C472');
      coinGrad.addColorStop(0.68, '#C99E42');
      coinGrad.addColorStop(1, '#9E7624');

      ctx.beginPath();
      ctx.arc(cx, cy, coinRadius, 0, Math.PI * 2);
      ctx.fillStyle = coinGrad;
      ctx.fill();
      ctx.restore();

      // Subtle top-left metallic specular sheen
      const sheen = ctx.createRadialGradient(
        cx - 58,
        cy - 64,
        10,
        cx - 30,
        cy - 30,
        coinRadius * 1.15
      );
      sheen.addColorStop(0, 'rgba(255, 253, 244, 0.55)');
      sheen.addColorStop(0.45, 'rgba(255, 253, 244, 0.08)');
      sheen.addColorStop(1, 'rgba(255, 253, 244, 0)');
      ctx.beginPath();
      ctx.arc(cx, cy, coinRadius, 0, Math.PI * 2);
      ctx.fillStyle = sheen;
      ctx.fill();

      // Outer milled highlight rim
      ctx.beginPath();
      ctx.arc(cx, cy, coinRadius - 8, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 249, 224, 0.55)';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Inner recessed hairline ring
      ctx.beginPath();
      ctx.arc(cx, cy, coinRadius - 28, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(90, 63, 16, 0.34)';
      ctx.lineWidth = 3.5;
      ctx.stroke();

      // Minimalist engraved crown emblem
      ctx.save();
      ctx.translate(cx, cy + 4);
      ctx.fillStyle = '#5A3F10';
      ctx.strokeStyle = '#5A3F10';
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';

      // Crown body
      ctx.beginPath();
      ctx.moveTo(-66, 28);
      ctx.lineTo(-80, -36);
      ctx.lineTo(-34, -4);
      ctx.lineTo(0, -60);
      ctx.lineTo(34, -4);
      ctx.lineTo(80, -36);
      ctx.lineTo(66, 28);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Crown base bar (rounded pill)
      const barX = -66;
      const barY = 44;
      const barW = 132;
      const barH = 16;
      const barR = 8;
      ctx.beginPath();
      ctx.moveTo(barX + barR, barY);
      ctx.lineTo(barX + barW - barR, barY);
      ctx.quadraticCurveTo(barX + barW, barY, barX + barW, barY + barR);
      ctx.quadraticCurveTo(barX + barW, barY + barH, barX + barW - barR, barY + barH);
      ctx.lineTo(barX + barR, barY + barH);
      ctx.quadraticCurveTo(barX, barY + barH, barX, barY + barR);
      ctx.quadraticCurveTo(barX, barY, barX + barR, barY);
      ctx.closePath();
      ctx.fill();

      // Crown tip accents
      [
        { x: 0, y: -76, r: 7.5 },
        { x: -80, y: -52, r: 6 },
        { x: 80, y: -52, r: 6 },
      ].forEach(function (dot) {
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.restore();

      const pngDataUrl = canvas.toDataURL('image/png');
      const appleIcon = document.getElementById('apple-touch-icon');
      const favIcon = document.getElementById('favicon-icon');

      if (appleIcon) appleIcon.setAttribute('href', pngDataUrl);
      if (favIcon) favIcon.setAttribute('href', pngDataUrl);
    } catch (_) {
      // Canvas generation safely skipped if restricted
    }
  }

  // =========================================================================
  // 8. Native PWA Install Prompt (Android/Chromium)
  // =========================================================================
  function isRunningStandalone() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  }

  window.addEventListener('beforeinstallprompt', function (event) {
    if (isRunningStandalone()) return;
    event.preventDefault();
    deferredInstallPrompt = event;
    if (installBtn) {
      installBtn.hidden = false;
    }
  });

  window.addEventListener('appinstalled', function () {
    deferredInstallPrompt = null;
    if (installBtn) {
      installBtn.hidden = true;
    }
  });

  if (installBtn) {
    installBtn.addEventListener('click', function () {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      deferredInstallPrompt.userChoice.then(function () {
        deferredInstallPrompt = null;
        installBtn.hidden = true;
      });
    });
  }

  // =========================================================================
  // Event Wiring & Bootstrap
  // =========================================================================
  coinTrigger.addEventListener('click', flipCoin);
  flipBtn.addEventListener('click', flipCoin);
  resetBtn.addEventListener('click', resetTally);

  soundToggleBtn.addEventListener('click', function () {
    const nextMuted = !isMuted;
    applyMuteState(nextMuted);
    if (!nextMuted) {
      unlockAudioContext();
    }
  });

  themeToggleBtn.addEventListener('click', toggleTheme);

  // Spacebar shortcut for desktop convenience (ignored when another button is focused)
  document.addEventListener('keydown', function (event) {
    if (event.code !== 'Space' || event.repeat) return;
    const active = document.activeElement;
    if (
      active === soundToggleBtn ||
      active === themeToggleBtn ||
      active === resetBtn ||
      active === installBtn
    ) {
      return;
    }
    event.preventDefault();
    flipCoin();
  });

  // Initialize on load
  initSoundPreference();
  syncThemeMeta();
  updateTallyUI();
  generateDynamicAppIcons();
})();
