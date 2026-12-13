import { StampCounterEngine } from './cv/engine.js';
import { renderOverlay, pointInQuad } from './ui/overlayRenderer.js';

const engine = new StampCounterEngine('budai-music-23');

// DOM Elements
const viewport = document.getElementById('viewport');
const video = document.getElementById('cameraVideo');
const photoPreview = document.getElementById('photoPreview');
const frozenCanvas = document.getElementById('frozenCanvas');
const overlayCanvas = document.getElementById('overlayCanvas');
const overlayCtx = overlayCanvas.getContext('2d');

const cameraPrompt = document.getElementById('cameraPrompt');
const promptTitle = document.getElementById('promptTitle');
const promptMessage = document.getElementById('promptMessage');
const btnStartCamera = document.getElementById('btnStartCamera');
const btnPromptSample = document.getElementById('btnPromptSample');

const countValue = document.getElementById('countValue');
const totalCellsValue = document.getElementById('totalCellsValue');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const fpsBadge = document.getElementById('fpsBadge');
const milestoneBadge = document.getElementById('milestoneBadge');
const milestoneChips = Array.from(document.querySelectorAll('.ms-chip'));

const overrideBanner = document.getElementById('overrideBanner');
const overrideText = document.getElementById('overrideText');
const btnResetOverrides = document.getElementById('btnResetOverrides');

const cameraControlsRow = document.getElementById('cameraControlsRow');
const lensControls = document.getElementById('lensControls');
const zoomControls = document.getElementById('zoomControls');
const cameraInfoBox = document.getElementById('cameraInfoBox');
const btnTorch = document.getElementById('btnTorch');
const btnFreeze = document.getElementById('btnFreeze');
const iconPause = document.getElementById('iconPause');
const iconPlay = document.getElementById('iconPlay');
const btnSettings = document.getElementById('btnSettings');

const tabCamera = document.getElementById('tabCamera');
const tabSample = document.getElementById('tabSample');
const tabUpload = document.getElementById('tabUpload');
const btnRemark = document.getElementById('btnRemark');
const fileInput = document.getElementById('fileInput');

const remarkBackdrop = document.getElementById('remarkBackdrop');
const remarkSheet = document.getElementById('remarkSheet');
const btnCloseRemark = document.getElementById('btnCloseRemark');

const settingsBackdrop = document.getElementById('settingsBackdrop');
const settingsSheet = document.getElementById('settingsSheet');
const btnCloseSettings = document.getElementById('btnCloseSettings');
const alignAuto = document.getElementById('alignAuto');
const alignGuide = document.getElementById('alignGuide');
const sensitivitySlider = document.getElementById('sensitivitySlider');
const sensitivityValue = document.getElementById('sensitivityValue');
const chkShowEmpty = document.getElementById('chkShowEmpty');
const chkShowNumbers = document.getElementById('chkShowNumbers');
const chkShowDebug = document.getElementById('chkShowDebug');
const chkHaptics = document.getElementById('chkHaptics');

// Offscreen canvas for CV frame extraction
const workCanvas = document.createElement('canvas');
const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

// App State
const STORAGE_LENS_KEY = 'chop-counter:preferred-device-id';
const STORAGE_ZOOM_KEY = 'chop-counter:preferred-zoom';

const state = {
  sourceMode: 'camera', // 'camera' | 'sample' | 'upload'
  stream: null,
  videoTrack: null,
  rearDevices: [],
  activeDeviceId: localStorage.getItem(STORAGE_LENS_KEY) || null,
  zoomRange: null, // { min, max, step }
  currentZoom: null,
  torchOn: false,
  frozen: false,
  rafId: null,
  lastProcessTs: 0,
  lastResult: null,
  lastCount: -1,
  // Cached RGBA buffer for static photo / frozen frame so sensitivity & overrides re-evaluate instantaneously
  staticFrame: null, // { rgba, width, height }
  showEmpty: true,
  showNumbers: true,
  showDebug: false,
  haptics: true,
};

totalCellsValue.textContent = String(engine.template.cells.length);

// ---- Service Worker Registration ----
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// ---- Viewport Fit Mode ----
function setViewportFit(mode) {
  viewport.classList.toggle('mode-cover', mode === 'cover');
  viewport.classList.toggle('mode-contain', mode === 'contain');
}

function setActiveTab(tab) {
  tabCamera.classList.toggle('active', tab === 'camera');
  tabSample.classList.toggle('active', tab === 'sample');
  tabUpload.classList.toggle('active', tab === 'upload');
}

// ---- HUD & Overlay Update ----
function updateHud(result) {
  const count = result ? result.stampedCount : 0;
  if (count !== state.lastCount) {
    countValue.textContent = String(count);
    countValue.classList.remove('pulse');
    void countValue.offsetWidth;
    countValue.classList.add('pulse');
    if (
      state.haptics &&
      state.lastCount >= 0 &&
      result?.locked &&
      navigator.vibrate
    ) {
      navigator.vibrate(14);
    }
    state.lastCount = count;
  }

  // Status indicator
  statusDot.className = 'status-dot';
  if (state.frozen) {
    statusDot.classList.add('frozen');
    statusText.textContent = 'FROZEN';
  } else if (state.sourceMode !== 'camera') {
    statusDot.classList.add(result?.locked ? 'locked' : 'searching');
    statusText.textContent = result?.locked ? 'PHOTO • LOCKED' : 'NO CARD FOUND';
  } else if (result?.locked) {
    statusDot.classList.add('locked');
    statusText.textContent = engine.alignMode === 'guide' ? 'LIVE • GUIDE' : 'LIVE • LOCKED';
  } else {
    statusDot.classList.add('searching');
    statusText.textContent = 'SEARCHING';
  }

  if (result && typeof result.elapsedMs === 'number') {
    fpsBadge.classList.remove('hidden');
    fpsBadge.textContent = `${Math.round(result.elapsedMs)} ms`;
  }

  // Milestones
  if (result?.reachedMilestone) {
    milestoneBadge.classList.add('achieved');
    milestoneBadge.textContent = `✓ ${result.reachedMilestone.label} · ${result.reachedMilestone.reward}`;
  } else if (result?.nextMilestone) {
    milestoneBadge.classList.remove('achieved');
    const remain = Math.max(0, result.nextMilestone.count - count);
    milestoneBadge.textContent = `${remain} more to ${result.nextMilestone.label}`;
  } else {
    milestoneBadge.classList.remove('achieved');
    milestoneBadge.textContent = 'Present card to lens';
  }

  for (const chip of milestoneChips) {
    const req = Number(chip.dataset.ms);
    chip.classList.toggle('reached', Boolean(result?.locked) && count >= req);
  }

  // Override banner
  const overrideCount = engine.overrides.size;
  if (overrideCount > 0) {
    overrideBanner.classList.remove('hidden');
    overrideText.textContent = `${overrideCount} block${overrideCount > 1 ? 's' : ''} manually overridden`;
  } else {
    overrideBanner.classList.add('hidden');
  }
}

function redrawOverlay(result) {
  if (!overlayCanvas.width || !overlayCanvas.height) return;
  renderOverlay(overlayCtx, overlayCanvas.width, overlayCanvas.height, result, engine.template, {
    alignMode: engine.alignMode,
    showEmpty: state.showEmpty,
    showDebug: state.showDebug,
    showNumbers: state.showNumbers,
  });
}

// ---- Static Image Evaluation (Sample Card, Uploaded Photo, or Frozen Live Frame) ----
function evaluateStaticFrame() {
  if (!state.staticFrame) return;
  const { rgba, width, height } = state.staticFrame;
  overlayCanvas.width = width;
  overlayCanvas.height = height;
  const result = engine.processFrame(rgba, width, height, { singleShot: true });
  state.lastResult = result;
  updateHud(result);
  redrawOverlay(result);
}

function loadImageElement(imgSrc) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = imgSrc;
  });
}

async function openPhotoSource(imgSrc, modeName) {
  stopCamera();
  state.sourceMode = modeName;
  state.frozen = false;
  engine.clearOverrides();
  engine.resetTracking();
  setActiveTab(modeName);
  setViewportFit('contain');

  cameraPrompt.classList.add('hidden');
  video.classList.add('hidden');
  frozenCanvas.classList.add('hidden');
  btnFreeze.classList.add('hidden');
  btnTorch.classList.add('hidden');
  cameraControlsRow.classList.add('hidden');
  lensControls.classList.add('hidden');
  zoomControls.classList.add('hidden');
  photoPreview.classList.remove('hidden');

  try {
    const img = await loadImageElement(imgSrc);
    photoPreview.src = img.src;

    // Extract RGBA at up to 960px max side for fast, sharp analysis
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(64, Math.round(img.naturalWidth * scale));
    const h = Math.max(64, Math.round(img.naturalHeight * scale));
    workCanvas.width = w;
    workCanvas.height = h;
    workCtx.drawImage(img, 0, 0, w, h);
    const imgData = workCtx.getImageData(0, 0, w, h);

    state.staticFrame = { rgba: imgData.data, width: w, height: h };
    evaluateStaticFrame();
  } catch (err) {
    console.error('Failed to load image:', err);
    statusText.textContent = 'LOAD FAILED';
  }
}

// ---- Live Camera Loop ----
function stopCamera() {
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  if (state.stream) {
    for (const track of state.stream.getTracks()) {
      track.stop();
    }
    state.stream = null;
    state.videoTrack = null;
  }
  state.torchOn = false;
  btnTorch.classList.remove('active');
  video.srcObject = null;
}

function updateCameraControlsRowVisibility() {
  const anyVisible =
    !lensControls.classList.contains('hidden') ||
    !zoomControls.classList.contains('hidden');
  cameraControlsRow.classList.toggle('hidden', !anyVisible);
}

function updateCameraInfoBox() {
  if (!state.videoTrack || !video.videoWidth || !video.videoHeight) {
    cameraInfoBox.classList.add('hidden');
    return;
  }
  const settings = state.videoTrack.getSettings?.() || {};
  const orient = video.videoHeight >= video.videoWidth ? 'portrait' : 'landscape';
  const zoomStr = state.currentZoom != null ? ` · ${state.currentZoom.toFixed(1)}×` : '';
  const lbl = state.videoTrack.label || 'Rear camera';
  cameraInfoBox.textContent = `Active lens: ${lbl} (${video.videoWidth}×${video.videoHeight} ${orient}${zoomStr}, ${state.rearDevices.length || 1} rear detected)`;
  cameraInfoBox.classList.remove('hidden');
}

function formatLensLabel(device, idx) {
  const lbl = (device.label || '').toLowerCase();
  if (lbl.includes('ultra') || lbl.includes('0.5') || lbl.includes('0.6')) return '0.6× UW';
  if (lbl.includes('tele')) return 'Tele';
  if (lbl.includes('macro')) return 'Macro';
  return `Lens ${idx + 1}`;
}

function renderLensControls() {
  if (state.rearDevices.length <= 1) {
    lensControls.classList.add('hidden');
    updateCameraControlsRowVisibility();
    return;
  }
  lensControls.innerHTML = '';
  state.rearDevices.forEach((dev, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'zoom-btn';
    if (dev.deviceId === state.activeDeviceId) btn.classList.add('active');
    btn.textContent = formatLensLabel(dev, idx);
    btn.addEventListener('click', () => selectRearLens(dev.deviceId));
    lensControls.appendChild(btn);
  });
  lensControls.classList.remove('hidden');
  updateCameraControlsRowVisibility();
}

async function refreshRearCameraList() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === 'videoinput');
    const rearOnly = videoInputs.filter((d) => {
      const lbl = (d.label || '').toLowerCase();
      if (!lbl) return true;
      return !lbl.includes('front') && !lbl.includes('user') && !lbl.includes('selfie');
    });
    state.rearDevices = rearOnly.length > 0 ? rearOnly : videoInputs;

    const currentSettings = state.videoTrack?.getSettings?.() || {};
    if (currentSettings.deviceId) {
      state.activeDeviceId = currentSettings.deviceId;
    }
    renderLensControls();
  } catch {
    lensControls.classList.add('hidden');
    updateCameraControlsRowVisibility();
  }
}

async function applyZoom(zoomValue) {
  if (!state.videoTrack || !state.zoomRange) return;
  const clamped = Math.max(state.zoomRange.min, Math.min(state.zoomRange.max, zoomValue));
  try {
    await state.videoTrack.applyConstraints({
      advanced: [{ zoom: clamped }],
    });
    state.currentZoom = clamped;
    try {
      localStorage.setItem(STORAGE_ZOOM_KEY, String(clamped));
    } catch {}
    renderZoomControls();
    updateCameraInfoBox();
  } catch (err) {
    console.warn('Zoom constraint failed:', err);
  }
}

function renderZoomControls() {
  if (!state.zoomRange || state.zoomRange.max <= state.zoomRange.min + 0.05) {
    zoomControls.classList.add('hidden');
    updateCameraControlsRowVisibility();
    return;
  }
  const { min, max } = state.zoomRange;
  // Build clean zoom stops starting from widest optical/hardware zoom
  const candidates = [min];
  if (min < 0.95 && max >= 1.0) candidates.push(1.0);
  if (max >= 1.5 && min < 1.35) candidates.push(1.5);
  if (max >= 2.0) candidates.push(2.0);

  // Deduplicate close values
  const stops = [];
  for (const val of candidates) {
    if (!stops.some((s) => Math.abs(s - val) < 0.12)) {
      stops.push(Number(val.toFixed(1)));
    }
  }
  if (stops.length < 2) {
    zoomControls.classList.add('hidden');
    updateCameraControlsRowVisibility();
    return;
  }

  zoomControls.innerHTML = '';
  for (const stop of stops) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'zoom-btn';
    const isActive =
      state.currentZoom != null && Math.abs(state.currentZoom - stop) < 0.12;
    if (isActive) btn.classList.add('active');
    btn.textContent = `${stop % 1 === 0 ? stop.toFixed(0) : stop.toFixed(1)}×`;
    btn.addEventListener('click', () => applyZoom(stop));
    zoomControls.appendChild(btn);
  }
  zoomControls.classList.remove('hidden');
  updateCameraControlsRowVisibility();
}

async function setupTrackCapabilities() {
  state.zoomRange = null;
  state.currentZoom = null;
  zoomControls.classList.add('hidden');
  updateCameraControlsRowVisibility();

  if (!state.videoTrack || typeof state.videoTrack.getCapabilities !== 'function') {
    btnTorch.classList.add('hidden');
    return;
  }

  const caps = state.videoTrack.getCapabilities();
  btnTorch.classList.toggle('hidden', !caps.torch);

  if (caps.zoom && typeof caps.zoom.min === 'number' && typeof caps.zoom.max === 'number') {
    state.zoomRange = {
      min: caps.zoom.min,
      max: caps.zoom.max,
      step: caps.zoom.step || 0.1,
    };
    // Always default to widest possible zoom (min)
    const savedRaw = Number(localStorage.getItem(STORAGE_ZOOM_KEY));
    const initialZoom =
      Number.isFinite(savedRaw) && savedRaw >= caps.zoom.min && savedRaw <= caps.zoom.max
        ? savedRaw
        : caps.zoom.min;
    await applyZoom(initialZoom);
  }
}

/**
 * Negotiate an uncropped full-height portrait stream (videoHeight > videoWidth) on portrait phones.
 * Prevents Android Chromium from cropping the top & bottom of the 3:4 portrait sensor into a 4:3 landscape strip.
 */
async function ensurePortraitFullSensor(track) {
  const isPhonePortrait = window.innerHeight > window.innerWidth;
  if (!isPhonePortrait || !track?.applyConstraints) return;
  if (video.videoHeight >= video.videoWidth) return;

  // Try exact 3:4 portrait (full uncropped sensor), then 9:16 portrait fallback
  const attempts = [
    { aspectRatio: { exact: 3 / 4 }, resizeMode: 'none' },
    { aspectRatio: { exact: 3 / 4 } },
    { aspectRatio: { exact: 9 / 16 } },
    { aspectRatio: { ideal: 3 / 4 }, width: { ideal: 960 }, height: { ideal: 1280 } },
    { aspectRatio: { ideal: 9 / 16 }, width: { ideal: 1080 }, height: { ideal: 1920 } },
  ];

  for (const constraint of attempts) {
    try {
      await track.applyConstraints(constraint);
      await new Promise((r) => setTimeout(r, 120));
      if (video.videoHeight > video.videoWidth) {
        return;
      }
    } catch {
      // Try next constraint
    }
  }
}

async function startCamera(explicitDeviceId = null) {
  stopCamera();
  state.sourceMode = 'camera';
  state.frozen = false;
  state.staticFrame = null;
  engine.clearOverrides();
  engine.resetTracking();
  setActiveTab('camera');
  // Use contain (zero CSS crop!) so 100% of the camera's physical field of view is visible
  setViewportFit('contain');

  photoPreview.classList.add('hidden');
  frozenCanvas.classList.add('hidden');
  video.classList.remove('hidden');
  iconPause.classList.remove('hidden');
  iconPlay.classList.add('hidden');
  btnFreeze.classList.remove('active');

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showCameraPrompt(
      'Camera Unavailable',
      'Live phone camera requires HTTPS (or localhost). You can still test the detector right now using the sample card or any photo.'
    );
    return;
  }

  const targetDeviceId = explicitDeviceId || state.activeDeviceId;
  const isPhonePortrait = window.innerHeight > window.innerWidth;
  // Request native 3:4 portrait sensor with resizeMode: 'none' to prevent Android landscape-crop zoom
  const buildConstraints = (deviceId, includeAspect = true) => {
    const base = deviceId
      ? { deviceId: { exact: deviceId } }
      : { facingMode: { ideal: 'environment' } };
    if (includeAspect && isPhonePortrait) {
      return {
        video: {
          ...base,
          aspectRatio: { ideal: 3 / 4 },
          width: { ideal: 1200 },
          height: { ideal: 1600 },
          resizeMode: 'none',
        },
        audio: false,
      };
    }
    return {
      video: {
        ...base,
        width: { ideal: 1280 },
        height: { ideal: 960 },
      },
      audio: false,
    };
  };

  try {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(buildConstraints(targetDeviceId, true));
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia(buildConstraints(targetDeviceId, false));
      } catch {
        // Saved deviceId may no longer be valid; fall back to default rear camera
        state.activeDeviceId = null;
        try {
          localStorage.removeItem(STORAGE_LENS_KEY);
        } catch {}
        stream = await navigator.mediaDevices.getUserMedia(buildConstraints(null, true));
      }
    }

    state.stream = stream;
    state.videoTrack = stream.getVideoTracks()[0] || null;
    video.srcObject = stream;
    await video.play();

    // If Android Chrome still handed us a landscape-cropped stream on a portrait phone, negotiate portrait!
    await ensurePortraitFullSensor(state.videoTrack);

    cameraPrompt.classList.add('hidden');
    btnFreeze.classList.remove('hidden');

    await setupTrackCapabilities();
    await refreshRearCameraList();
    updateCameraInfoBox();

    state.lastProcessTs = 0;
    state.rafId = requestAnimationFrame(cameraTick);
  } catch (err) {
    console.warn('Camera permission/open failed:', err);
    const reason =
      err?.name === 'NotAllowedError'
        ? 'Camera permission was denied. Allow camera access in your browser settings, or test with the sample card below.'
        : 'Could not open a camera on this device. Test the real-time detector with the sample card or upload a photo.';
    showCameraPrompt('Camera Access Needed', reason);
  }
}

async function selectRearLens(deviceId) {
  if (!deviceId || deviceId === state.activeDeviceId) return;
  state.activeDeviceId = deviceId;
  try {
    localStorage.setItem(STORAGE_LENS_KEY, deviceId);
    localStorage.removeItem(STORAGE_ZOOM_KEY);
  } catch {}
  await startCamera(deviceId);
}

function showCameraPrompt(title, message) {
  promptTitle.textContent = title;
  promptMessage.textContent = message;
  cameraPrompt.classList.remove('hidden');
  btnFreeze.classList.add('hidden');
  btnTorch.classList.add('hidden');
  cameraControlsRow.classList.add('hidden');
  lensControls.classList.add('hidden');
  zoomControls.classList.add('hidden');
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  updateHud(null);
}

function cameraTick(ts) {
  state.rafId = requestAnimationFrame(cameraTick);
  if (state.frozen || state.sourceMode !== 'camera') return;
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

  // Run CV at ~20 Hz (~50ms cadence) for crisp real-time tracking & low mobile battery drain
  if (ts - state.lastProcessTs < 48) return;
  state.lastProcessTs = ts;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const maxDim = 720;
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);

  if (workCanvas.width !== w || workCanvas.height !== h) {
    workCanvas.width = w;
    workCanvas.height = h;
  }
  if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
    overlayCanvas.width = w;
    overlayCanvas.height = h;
  }

  workCtx.drawImage(video, 0, 0, w, h);
  const imgData = workCtx.getImageData(0, 0, w, h);
  const result = engine.processFrame(imgData.data, w, h, { singleShot: false });
  state.lastResult = result;

  updateHud(result);
  redrawOverlay(result);
}

// ---- Freeze / Resume Live Camera Frame ----
function toggleFreeze() {
  if (state.sourceMode !== 'camera' || !state.stream) return;
  state.frozen = !state.frozen;
  btnFreeze.classList.toggle('active', state.frozen);
  iconPause.classList.toggle('hidden', state.frozen);
  iconPlay.classList.toggle('hidden', !state.frozen);

  if (state.frozen) {
    const w = workCanvas.width || video.videoWidth;
    const h = workCanvas.height || video.videoHeight;
    frozenCanvas.width = w;
    frozenCanvas.height = h;
    frozenCanvas.getContext('2d').drawImage(video, 0, 0, w, h);
    frozenCanvas.classList.remove('hidden');
    const imgData = workCtx.getImageData(0, 0, w, h);
    state.staticFrame = { rgba: imgData.data, width: w, height: h };
    evaluateStaticFrame();
  } else {
    frozenCanvas.classList.add('hidden');
    state.staticFrame = null;
    engine.clearOverrides();
  }
}

async function toggleTorch() {
  if (!state.videoTrack) return;
  try {
    state.torchOn = !state.torchOn;
    await state.videoTrack.applyConstraints({
      advanced: [{ torch: state.torchOn }],
    });
    btnTorch.classList.toggle('active', state.torchOn);
  } catch {
    state.torchOn = false;
    btnTorch.classList.remove('active');
  }
}

// ---- Tap-on-Block Manual Override (exact object-fit coordinate transform) ----
function clientPointToOverlayCoords(clientX, clientY) {
  const rect = overlayCanvas.getBoundingClientRect();
  const cw = overlayCanvas.width;
  const ch = overlayCanvas.height;
  if (!cw || !ch || !rect.width || !rect.height) return null;

  const isCover = viewport.classList.contains('mode-cover');
  const scale = isCover
    ? Math.max(rect.width / cw, rect.height / ch)
    : Math.min(rect.width / cw, rect.height / ch);

  const drawnW = cw * scale;
  const drawnH = ch * scale;
  const offsetX = (rect.width - drawnW) * 0.5;
  const offsetY = (rect.height - drawnH) * 0.5;

  return {
    x: (clientX - rect.left - offsetX) / scale,
    y: (clientY - rect.top - offsetY) / scale,
  };
}

overlayCanvas.addEventListener('click', (ev) => {
  if (!state.lastResult?.locked || !state.lastResult.cells.length) return;
  const pt = clientPointToOverlayCoords(ev.clientX, ev.clientY);
  if (!pt) return;

  for (const cell of state.lastResult.cells) {
    if (pointInQuad(pt.x, pt.y, cell.corners)) {
      engine.toggleOverride(cell.id, cell.isStamped);
      if (state.staticFrame) {
        evaluateStaticFrame();
      } else {
        // Immediate visual response before next video tick
        cell.isStamped = engine.overrides.has(cell.id)
          ? engine.overrides.get(cell.id)
          : cell.detectedStamped;
        cell.overridden = engine.overrides.has(cell.id);
        state.lastResult.stampedCount = state.lastResult.cells.reduce(
          (acc, c) => acc + (c.isStamped ? 1 : 0),
          0
        );
        updateHud(state.lastResult);
        redrawOverlay(state.lastResult);
      }
      break;
    }
  }
});

// ---- Settings & Remark Sheets ----
function openSettings() {
  closeRemark();
  settingsBackdrop.classList.remove('hidden');
  settingsSheet.classList.remove('hidden');
}

function closeSettings() {
  settingsBackdrop.classList.add('hidden');
  settingsSheet.classList.add('hidden');
}

function openRemark() {
  closeSettings();
  remarkBackdrop.classList.remove('hidden');
  remarkSheet.classList.remove('hidden');
}

function closeRemark() {
  remarkBackdrop.classList.add('hidden');
  remarkSheet.classList.add('hidden');
}

function updateSensitivityLabel(val) {
  if (val <= -0.35) sensitivityValue.textContent = 'Strict';
  else if (val >= 0.35) sensitivityValue.textContent = 'Faint Ink';
  else sensitivityValue.textContent = 'Balanced';
}

// ---- Wire Controls ----
tabCamera.addEventListener('click', () => startCamera());
btnStartCamera.addEventListener('click', () => startCamera());
tabSample.addEventListener('click', () => openPhotoSource('./assets/sample-card.jpg', 'sample'));
btnPromptSample.addEventListener('click', () => openPhotoSource('./assets/sample-card.jpg', 'sample'));

tabUpload.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  openPhotoSource(url, 'upload');
  fileInput.value = '';
});

btnFreeze.addEventListener('click', toggleFreeze);
btnTorch.addEventListener('click', toggleTorch);
btnSettings.addEventListener('click', openSettings);
btnCloseSettings.addEventListener('click', closeSettings);
settingsBackdrop.addEventListener('click', closeSettings);

btnRemark.addEventListener('click', openRemark);
btnCloseRemark.addEventListener('click', closeRemark);
remarkBackdrop.addEventListener('click', closeRemark);

btnResetOverrides.addEventListener('click', () => {
  engine.clearOverrides();
  if (state.staticFrame) evaluateStaticFrame();
});

alignAuto.addEventListener('click', () => {
  engine.setAlignMode('auto');
  alignAuto.classList.add('active');
  alignGuide.classList.remove('active');
  if (state.staticFrame) evaluateStaticFrame();
});

alignGuide.addEventListener('click', () => {
  engine.setAlignMode('guide');
  alignGuide.classList.add('active');
  alignAuto.classList.remove('active');
  if (state.staticFrame) evaluateStaticFrame();
});

sensitivitySlider.addEventListener('input', () => {
  const val = Number(sensitivitySlider.value);
  engine.setSensitivity(val);
  updateSensitivityLabel(val);
  if (state.staticFrame) evaluateStaticFrame();
});

chkShowEmpty.addEventListener('change', () => {
  state.showEmpty = chkShowEmpty.checked;
  if (state.lastResult) redrawOverlay(state.lastResult);
});

chkShowNumbers.addEventListener('change', () => {
  state.showNumbers = chkShowNumbers.checked;
  if (state.lastResult) redrawOverlay(state.lastResult);
});

chkShowDebug.addEventListener('change', () => {
  state.showDebug = chkShowDebug.checked;
  if (state.lastResult) redrawOverlay(state.lastResult);
});

chkHaptics.addEventListener('change', () => {
  state.haptics = chkHaptics.checked;
});

// ---- Initial Boot ----
// Auto-start live camera immediately (falls back gracefully to prompt + Sample Card if unavailable)
startCamera();
