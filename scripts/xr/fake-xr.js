// A stand-in WebXR headset for smoke-testing src/xr.ts in desktop Chrome.
// Injected before the page loads (see scripts/xr/smoke.mjs). Two 1600x1500
// eyes with off-centre frustums, 64 mm IPD, head 1.6 m above a local floor,
// and scripted hands:
//   cfg.hands      frame the tracked hands appear (back of the hand up)
//   cfg.rightPinch frame the right hand pinches (teleport)
//   cfg.leftPinch  frame the left hand pinches (switch years)
//   cfg.gaze       frame a look + pinch (transient pointer) starts, held
//                  20 frames, looking 30 degrees down (for ?xrhands=0)
//   cfg.shots      frames to copy the XR framebuffer into state.shots
(() => {
  const cfg = Object.assign({ hands: 10, rightPinch: 60, leftPinch: 100, shots: [50, 90] }, window.__fakeXRConfig || {});
  const EYE_W = 1600, EYE_H = 1500, IPD = 0.064, HEAD_Y = 1.6;
  const persp = (fovY, aspect, near, far, shift = 0) => {
    const f = 1 / Math.tan(fovY / 2);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, shift, 0.03, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
  };
  const T = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  const listeners = {};
  const emit = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
  const state = window.__fakeXR = { frames: 0, shots: {}, errors: [], cfg };

  WebGL2RenderingContext.prototype.makeXRCompatible = async function () {};
  class FakeLayer {
    constructor(session, gl) {
      this.gl = gl;
      const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, EYE_W * 2, EYE_H);
      this.framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
      this.framebufferWidth = EYE_W * 2; this.framebufferHeight = EYE_H;
    }
    getViewport(view) { return { x: view.eye === 'left' ? 0 : EYE_W, y: 0, width: EYE_W, height: EYE_H }; }
  }
  window.XRWebGLLayer = FakeLayer;

  // Hand joints in headset space. Palm down, fingers forward, wrist at w.
  const hand = (side) => ({ side, size: 25, get: (name) => ({ name, side }) });
  const sources = {
    right: { targetRayMode: 'tracked-pointer', handedness: 'right', hand: hand('right'), targetRaySpace: {} },
    left: { targetRayMode: 'tracked-pointer', handedness: 'left', hand: hand('left'), targetRaySpace: {} },
  };
  function joint(name, side) {
    const s = side === 'left' ? -1 : 1;
    const W = [0.2 * s, 1.26, -0.3];
    const fingers = { index: -0.02, middle: 0, ring: 0.02, pinky: 0.04 };
    const along = { metacarpal: -0.04, 'phalanx-proximal': -0.09, 'phalanx-intermediate': -0.12, 'phalanx-distal': -0.14, tip: -0.16 };
    const thumb = { metacarpal: [-0.03, -0.03], 'phalanx-proximal': [-0.05, -0.06], 'phalanx-distal': [-0.06, -0.08], tip: [-0.065, -0.1] };
    const pinchAt = side === 'left' ? cfg.leftPinch : cfg.rightPinch;
    const pinched = state.frames >= pinchAt && state.frames < pinchAt + 6;
    let o = null;
    if (name === 'wrist') o = [0, 0, 0];
    else if (name.startsWith('thumb-')) { const k = thumb[name.slice(6)]; o = [k[0], -0.01, k[1]]; if (name === 'thumb-tip' && pinched) o = [-0.015, -0.01, -0.16]; }
    else { const f = name.split('-finger-'); if (fingers[f[0]] != null) o = [fingers[f[0]], -0.01 * (along[f[1]] / -0.16), along[f[1]]]; }
    return o && [W[0] + o[0] * s, W[1] + o[1], W[2] + o[2]];
  }

  const gazeSource = { targetRayMode: 'transient-pointer', handedness: 'right', targetRaySpace: { gaze: true } };
  const c = Math.cos(-0.5), s = Math.sin(-0.5);
  const gazeMatrix = new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, HEAD_Y, 0, 1]);
  const session = {
    inputSources: [], renderState: {},
    updateRenderState(s) { Object.assign(this.renderState, s); },
    async requestReferenceSpace() { return { addEventListener() {} }; },
    addEventListener(t, fn) { (listeners[t] ||= []).push(fn); },
    end() { this.ended = true; emit('end', {}); },
    requestAnimationFrame(cb) {
      return requestAnimationFrame((t) => {
        if (this.ended) return;
        state.frames++;
        if (cfg.gaze != null && state.frames === cfg.gaze) {
          this.inputSources = [gazeSource];
          emit('inputsourceschange', { added: [gazeSource], removed: [] });
          emit('selectstart', { inputSource: gazeSource });
        }
        if (cfg.gaze != null && state.frames === cfg.gaze + 20) {
          emit('select', { inputSource: gazeSource });
          emit('selectend', { inputSource: gazeSource });
          this.inputSources = [];
          emit('inputsourceschange', { added: [], removed: [gazeSource] });
        }
        if (state.frames === cfg.hands) {
          this.inputSources = [sources.left, sources.right];
          emit('inputsourceschange', { added: this.inputSources, removed: [] });
        }
        try { cb(t, frame); } catch (e) { state.errors.push(String(e && e.stack || e)); throw e; }
        if (cfg.shots.includes(state.frames)) capture(this.renderState.baseLayer);
      });
    },
  };
  const views = ['left', 'right'].map((eye, i) => ({
    eye,
    transform: { matrix: T((i ? 1 : -1) * IPD / 2, HEAD_Y, 0), position: { x: (i ? 1 : -1) * IPD / 2, y: HEAD_Y, z: 0 } },
    projectionMatrix: persp(1.75, EYE_W / EYE_H, 0.045, 420, (i ? -1 : 1) * 0.08),
  }));
  const frame = {
    getViewerPose() { return { transform: { matrix: T(0, HEAD_Y, 0), position: { x: 0, y: HEAD_Y, z: 0 } }, views }; },
    getJointPose(space) {
      const p = joint(space.name, space.side);
      return p ? { radius: 0.009, transform: { position: { x: p[0], y: p[1], z: p[2] } } } : null;
    },
    getPose(space) { return space.gaze ? { transform: { matrix: gazeMatrix, position: { x: 0, y: HEAD_Y, z: 0 } } } : null; },
  };
  function capture(layer) {
    const gl = layer.gl;
    const w = EYE_W * 2, h = EYE_H, px = new Uint8Array(w * h * 4);
    const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
    const c = document.createElement('canvas'); c.width = w / 2; c.height = h / 2;
    const ctx = c.getContext('2d'), img = ctx.createImageData(w / 2, h / 2);
    for (let y = 0; y < h / 2; y++) for (let x = 0; x < w / 2; x++) {
      const s = ((h - 1 - y * 2) * w + x * 2) * 4, d = (y * (w / 2) + x) * 4;
      img.data[d] = px[s]; img.data[d + 1] = px[s + 1]; img.data[d + 2] = px[s + 2]; img.data[d + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    state.shots[state.frames] = c.toDataURL('image/jpeg', 0.85);
  }
  Object.defineProperty(navigator, 'xr', {
    configurable: true,
    value: {
      isSessionSupported: async (mode) => mode === 'immersive-vr',
      requestSession: async () => { state.session = session; return session; },
    },
  });
})();
