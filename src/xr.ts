import * as T from 'three'
import { constrain } from './walk'
import { transit } from './transit'
import type { walker } from './walk'
import type { optics } from './optics'

// WebXR for the station: the scene goes through its full post-processing
// pipeline once per eye, with the headset's pose and projection, into an
// offscreen target. A small pass then draws that into the eye's viewport of
// the XR framebuffer, adding the teleport ring and stand-in hands.
//
// Movement (made for Apple Vision Pro, works with controllers too):
// - Right hand, back of the hand towards you: point at the floor to see a ring,
//   pinch to teleport there.
// - Left hand, back of the hand towards you: pinch to switch years.
// - With ?xrhands=0 (keeps your real hands visible on Vision Pro): look at the
//   floor and pinch with the right hand; hold to see the ring, release to jump.
//   Left-hand pinch switches years.
// - Controllers / gamepads: left stick walks, right stick snap-turns, trigger
//   teleports where the right controller points, A/X switches years.

type Hooks={
  renderer:T.WebGLRenderer
  camera:T.PerspectiveCamera
  film:ReturnType<typeof optics>
  walk:ReturnType<typeof walker>
  simulate:(dt:number)=>number
  layout:()=>void
}

const params=new URLSearchParams(location.search)
const SNAP=Math.PI/6
const MAX_TELEPORT=10
const STANDING_EYE=1.563   // the walker's eye height, for headsets without a floor

// ---------------------------------------------------------------- diagnostics
// In `npm run dev` these also reach the Mac's terminal (see vite.config.ts),
// since a headset's console is hard to watch from inside a session.
function rlog(...a:unknown[]) {
  const msg=a.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' ')
  console.info('[xr]',msg)
  if(import.meta.env.DEV)fetch('/__xr/log',{method:'POST',body:msg,keepalive:true}).catch(()=>{})
}

// ---------------------------------------------------------------- UI
function panel() {
  const el=document.createElement('div')
  el.id='xr'
  el.innerHTML=`
    <style>
      #xr{position:fixed;top:24px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:12px;padding:7px 8px 7px 14px;
        background:#101713d6;border:1px solid #ffffff30;border-radius:7px;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
        font-size:12px;letter-spacing:.04em;white-space:nowrap;opacity:0;visibility:hidden;transition:opacity .3s}
      .ready #xr{opacity:1;visibility:visible}
      body.immersive #xr{display:none}
      #xr label{display:flex;align-items:center;gap:6px;color:#d0d1cf}
      #xr select{background:#05090785;color:#f6f3ed;border:1px solid #ffffff30;border-radius:4px;padding:4px 6px;font:inherit}
      #xr #xrEnter{justify-content:center;min-width:86px;padding:6px 12px;border-radius:4px;background:#ffce91;color:#22170e;font-weight:600}
      #xr #xrEnter:hover{background:#fff}
      #xr #xrEnter[disabled]{opacity:.4;cursor:default}
      #xrStatus{color:#c8cbc8;max-width:240px;overflow:hidden;text-overflow:ellipsis}
      @media(max-width:760px){#xr label{display:none}}
    </style>
    <button id="xrEnter" disabled><span lang="en">Enter VR</span><span lang="ja">VR で見る</span></button>
    <label><span lang="en">Move</span><span lang="ja">移動</span> <select id="xrHands">
      <option value="1">Point + pinch (drawn hands)</option><option value="0">Look + pinch (real hands)</option>
    </select></label>
    <label><span lang="en">Frame rate</span><span lang="ja">フレームレート</span> <select id="xrFps">
      <option value="0">Fixed size</option><option value="30">30 fps</option><option value="45" selected>45 fps</option>
      <option value="60">60 fps</option><option value="90">90 fps</option>
    </select></label>
    <label><span lang="en">Max per eye</span><span lang="ja">片目の最大</span> <select id="xrPx">
      <option value="0.5">0.5 MP</option><option value="0.8">0.8 MP</option><option value="1.2" selected>1.2 MP</option>
      <option value="1.8">1.8 MP</option><option value="2.6">2.6 MP</option><option value="9">Full</option>
    </select></label>
    <span id="xrStatus"></span>`
  document.body.appendChild(el)
  const $=<E extends HTMLElement>(id:string)=>document.getElementById(id) as E
  const hands=$<HTMLSelectElement>('xrHands'), fps=$<HTMLSelectElement>('xrFps'), px=$<HTMLSelectElement>('xrPx')
  if(params.has('xrhands'))hands.value=params.get('xrhands')==='0'?'0':'1'
  if(params.has('xrfps'))fps.value=params.get('xrfps')!
  if(params.has('xrpx'))px.value=params.get('xrpx')!
  return {
    enter:$<HTMLButtonElement>('xrEnter'),
    status(msg:string){$('xrStatus').textContent=msg},
    get settings(){return {hands:hands.value==='1',target:Number(fps.value),maxBudget:Number(px.value)*1e6}}
  }
}

export async function immersive(hooks:Hooks) {
  const xr=navigator.xr
  let supported=false
  try { supported=!!xr && await xr.isSessionSupported('immersive-vr') } catch { /* no WebXR */ }
  if(!supported && !params.has('xr'))return
  const ui=panel()
  window.addEventListener('error',e=>rlog('window error:',e.message,e.filename+':'+e.lineno))
  window.addEventListener('unhandledrejection',e=>rlog('unhandled rejection:',String(e.reason?.stack||e.reason)))
  rlog('page ready',{ua:navigator.userAgent,supported,secure:isSecureContext})
  if(!supported){
    ui.status(isSecureContext?'No immersive WebXR here':'WebXR needs HTTPS')
    return
  }
  ui.enter.disabled=false
  let busy=false
  ui.enter.onclick=()=>{
    if(busy)return
    busy=true
    // Start the soundscape inside the click, while it counts as a user gesture.
    hooks.walk.begin()
    enter(hooks,ui).catch(e=>{
      rlog('enter failed:',String(e?.stack||e))
      ui.status('VR failed: '+(e?.message||e))
    }).finally(()=>{busy=false})
  }
}

async function enter(hooks:Hooks, ui:ReturnType<typeof panel>) {
  const {renderer,camera}=hooks
  const settings=ui.settings
  const session=await navigator.xr!.requestSession('immersive-vr',{
    optionalFeatures:settings.hands?['hand-tracking','local-floor']:['local-floor']
  })
  const gl=renderer.getContext() as WebGL2RenderingContext
  await gl.makeXRCompatible()
  const layer=new XRWebGLLayer(session,gl,{antialias:false,depth:true,stencil:false,alpha:false,
    framebufferScaleFactor:Number(params.get('xrfb')||.75)})
  session.updateRenderState({baseLayer:layer,depthNear:camera.near,depthFar:camera.far})
  // 'local-floor' puts the platform on your real floor at your real height.
  let ref:XRReferenceSpace, floorSpace=params.get('xrheight')!=='standing'
  try {
    ref=await session.requestReferenceSpace(floorSpace?'local-floor':'local')
  } catch {
    floorSpace=false
    ref=await session.requestReferenceSpace('local')
  }
  rlog('session started',{...settings,floorSpace,fb:[layer.framebufferWidth,layer.framebufferHeight],
    reversedDepth:renderer.capabilities.reversedDepthBuffer})
  run(hooks,ui,session,ref,layer,gl,floorSpace,settings)
}

function run(hooks:Hooks, ui:ReturnType<typeof panel>, session:XRSession, ref:XRReferenceSpace,
             layer:XRWebGLLayer, gl:WebGL2RenderingContext, floorSpace:boolean,
             settings:ReturnType<typeof panel>['settings']) {
  const {renderer,camera,film,walk,simulate}=hooks
  const reversed=renderer.capabilities.reversedDepthBuffer
  // Hand GL back to three after raw calls. resetState() also switches off
  // reversed depth (clip control and the depth clear value), which the whole
  // station relies on.
  const resetThree=()=>{
    renderer.resetState()
    if(reversed){
      renderer.state.buffers.depth.setReversed(true)
      renderer.state.buffers.depth.setClear(1)
    }
  }
  document.body.classList.add('immersive')
  walk.immersive=true
  film.immersive.value=true
  ui.status('In VR')

  // --- projection: the eye's own (off-centre) frustum, in three's depth
  // convention (reversed Z when the renderer uses it).
  const eyeProjection=new T.Matrix4()
  function setProjection(m:Float32Array) {
    const n=camera.near, f=camera.far
    const left=n*(m[8]-1)/m[0], right=n*(m[8]+1)/m[0]
    const bottom=n*(m[9]-1)/m[5], top=n*(m[9]+1)/m[5]
    eyeProjection.makePerspective(left,right,top,bottom,n,f,T.WebGLCoordinateSystem,camera.reversedDepth)
    camera.projectionMatrix.copy(eyeProjection)
    camera.projectionMatrixInverse.copy(eyeProjection).invert()
  }
  // Anything that rebuilds the projection from fov/aspect (a window resize)
  // gets the current eye's instead.
  camera.updateProjectionMatrix=function(){
    this.projectionMatrix.copy(eyeProjection)
    this.projectionMatrixInverse.copy(eyeProjection).invert()
  }

  // --- resolution: fixed at the menu value, or adjusted to hold a frame rate.
  const TARGET=settings.target, MIN_BUDGET=.3e6
  const maxBudget=settings.maxBudget
  let pixelBudget=TARGET?Math.min(maxBudget,.6e6):maxBudget
  let sizedFor='', outW=0, outH=0
  const out=new T.WebGLRenderTarget(2,2,{depthBuffer:false})
  // Tell three this target is a display, so the final passes encode sRGB
  // exactly as they do for the canvas.
  ;(out as unknown as {isXRRenderTarget:boolean}).isXRRenderTarget=true
  out.texture.colorSpace=T.SRGBColorSpace
  const onResize=()=>{sizedFor=''}
  window.addEventListener('resize',onResize)
  function ensureSize(vp:XRViewport) {
    const key=vp.width+'x'+vp.height+'@'+pixelBudget
    if(key===sizedFor)return
    sizedFor=key
    const scale=Math.min(1,Math.sqrt(pixelBudget/(vp.width*vp.height)))
    outW=Math.max(16,Math.round(vp.width*scale))
    outH=Math.max(16,Math.round(vp.height*scale))
    film.resizeTargets(outW,outH)
    out.setSize(outW,outH)
    rlog('eye viewport',vp.width+'x'+vp.height,'-> rendering',outW+'x'+outH)
  }

  // --- rig: the headset's reference space placed on the platform.
  // world = T(origin) · R(yaw) · calib, where calib re-centres the headset's
  // pose so that its starting point maps onto the rig origin.
  const calib=new T.Matrix4(), rig=new T.Matrix4(), world=new T.Matrix4()
  const calibPos=new T.Vector3(), rawHead=new T.Vector3()
  const origin=new T.Vector2(walk.position.x,walk.position.y)
  let yaw=walk.yaw, calibYaw=0, calibrated=false, jumped=true
  const lift=floorSpace?0:STANDING_EYE
  const tmp=new T.Matrix4(), headM=new T.Matrix4(), eyeM=new T.Matrix4()
  const v=new T.Vector3()
  const yawOf=(m:T.Matrix4)=>{v.set(0,0,-1).transformDirection(m);return Math.atan2(-v.x,-v.z)}
  const rebuildCalib=()=>calib.makeRotationY(-calibYaw).multiply(tmp.makeTranslation(-calibPos.x,-calibPos.y,-calibPos.z))
  const rebuildWorld=()=>{
    rig.makeRotationY(yaw).setPosition(origin.x,lift,origin.y)
    world.multiplyMatrices(rig,calib)
  }
  function calibrate(pose:XRViewerPose) {
    tmp.fromArray(pose.transform.matrix)
    const p=pose.transform.position
    calibYaw=yawOf(tmp)
    calibPos.set(p.x,floorSpace?0:p.y,p.z)
    rebuildCalib()
    calibrated=true
  }
  ref.addEventListener('reset',()=>{calibrated=false})
  // Re-centre the rig under the head, then move it: used by teleports.
  function moveHeadTo(x:number,z:number) {
    calibPos.x=rawHead.x; calibPos.z=rawHead.z
    rebuildCalib()
    origin.set(x,z)
    rebuildWorld()
    jumped=true
  }
  // Snap-turn around the head rather than the rig origin.
  function turn(by:number,head:T.Vector3) {
    const dx=head.x-origin.x, dz=head.z-origin.y
    const c=Math.cos(by), s=Math.sin(by)
    origin.set(head.x-(dx*c+dz*s),head.z-(-dx*s+dz*c))
    yaw+=by
    rebuildWorld()
    jumped=true
  }

  // --- teleport targets: the floor is flat (y = 0); walk from under the head
  // towards the hit point and stop at the walker's own walls and benches.
  const probe=new T.Vector2()
  function pick(from:T.Vector3, dir:T.Vector3, head:T.Vector3):T.Vector3|null {
    if(dir.y>-.06)return null
    const t=-from.y/dir.y
    if(!(t>0))return null
    let x=from.x+dir.x*t, z=from.z+dir.z*t
    const start=new T.Vector2(head.x,head.z)
    constrain(start)
    let len=Math.hypot(x-start.x,z-start.y)
    if(len>MAX_TELEPORT){x=start.x+(x-start.x)*MAX_TELEPORT/len; z=start.y+(z-start.y)*MAX_TELEPORT/len; len=MAX_TELEPORT}
    const n=Math.max(1,Math.ceil(len/.1))
    let best:T.Vector3|null=null
    for(let i=1;i<=n;i++){
      const qx=start.x+(x-start.x)*i/n, qz=start.y+(z-start.y)*i/n
      probe.set(qx,qz)
      constrain(probe)
      if(Math.hypot(probe.x-qx,probe.y-qz)>.01)break
      best=(best||new T.Vector3()).set(qx,0,qz)
    }
    if(!best || Math.hypot(best.x-head.x,best.z-head.z)<.4)return null
    return best
  }
  let fadeStart=-1e9
  function teleport(p:T.Vector3) {
    rlog('teleport',{from:[+head.x.toFixed(2),+head.z.toFixed(2)],to:[+p.x.toFixed(2),+p.z.toFixed(2)]})
    moveHeadTo(p.x,p.z)
    fadeStart=performance.now()
  }
  const crossYears=()=>{walk.cross();rlog('switch years')}

  // --- hands
  type Hand={pinched:boolean,armed:boolean,dir:T.Vector3|null,mark:T.Vector3|null,raw:Float32Array|null}
  const hands:Record<string,Hand>={}
  let handsActive=false, loggedHands=false
  const JOINTS:XRHandJoint[]=['wrist','thumb-metacarpal','thumb-phalanx-proximal','thumb-phalanx-distal','thumb-tip']
  for(const f of ['index-finger','middle-finger','ring-finger','pinky-finger'])
    for(const j of ['metacarpal','phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'])JOINTS.push(`${f}-${j}` as XRHandJoint)
  function readJoints(frame:XRFrame, hand:XRHand) {
    const raw=new Float32Array(100)
    for(let i=0;i<25;i++){
      const space=hand.get(JOINTS[i]), p=space&&frame.getJointPose?.(space,ref)
      if(!p)return null
      const t=p.transform.position
      raw.set([t.x,t.y,t.z,p.radius||.008],i*4)
    }
    return raw
  }
  const jw=(raw:Float32Array,i:number)=>new T.Vector3(raw[i*4],raw[i*4+1],raw[i*4+2]).applyMatrix4(world)

  // Right hand aims (shoulder through palm) and pinches to teleport; left hand
  // pinches to switch years. Only while the back of the hand faces you: palm
  // up, visionOS shows its own home control and a pinch would go there.
  function updateHands(frame:XRFrame, head:T.Vector3, headYaw:number) {
    handsActive=false
    const seen=new Set<string>()
    for(const src of session.inputSources){
      if(!src.hand||(src.handedness!=='left'&&src.handedness!=='right'))continue
      const right=src.handedness==='right'
      const st=hands[src.handedness]??={pinched:false,armed:false,dir:null,mark:null,raw:null}
      seen.add(src.handedness)
      st.raw=readJoints(frame,src.hand)
      if(!st.raw){st.mark=null;st.dir=null;continue}
      handsActive=true
      const wrist=jw(st.raw,0), idxMeta=jw(st.raw,5), palm=jw(st.raw,10), pinkyMeta=jw(st.raw,20)
      const thumb=jw(st.raw,4), index=jw(st.raw,9)
      const normal=idxMeta.clone().sub(wrist).cross(pinkyMeta.clone().sub(wrist)).normalize().multiplyScalar(right?1:-1)
      const facing=normal.dot(head.clone().sub(palm).normalize())   // > 0: palm towards you
      const gap=thumb.distanceTo(index)
      const was=st.pinched
      st.pinched=was?gap<.035:gap<.018
      if(!st.pinched)st.armed=facing<-.1
      if(!loggedHands){loggedHands=true;rlog('hand tracking active',src.handedness,{facing:+facing.toFixed(2)})}
      if(right){
        const shoulder=new T.Vector3(Math.cos(headYaw)*.17,-.2,-Math.sin(headYaw)*.17).add(head)
        const dir=palm.clone().sub(shoulder).normalize()
        st.dir=st.dir?st.dir.lerp(dir,.45).normalize():dir
        if(st.pinched&&!was&&st.armed&&st.mark){teleport(st.mark);st.mark=null}
        if(!st.pinched)st.mark=st.armed?pick(palm,st.dir,head):null
      }else if(st.pinched&&!was&&st.armed){
        crossYears()
      }
    }
    for(const k of Object.keys(hands))if(!seen.has(k)){hands[k].mark=null;hands[k].raw=null}
  }

  // --- look + pinch (transient pointers): hold to see the ring where you
  // looked (move the hand to adjust), release to jump. Left hand: switch years.
  const gazes=new Map<XRInputSource,{mark:T.Vector3|null}>()
  session.addEventListener('selectstart',e=>{
    keepAudio()
    if(e.inputSource.targetRayMode==='transient-pointer' && !handsActive)gazes.set(e.inputSource,{mark:null})
  })
  session.addEventListener('select',e=>{
    keepAudio()
    const src=e.inputSource
    if(src.targetRayMode!=='transient-pointer'||handsActive)return
    const g=gazes.get(src)
    if(src.handedness==='left')crossYears()
    else if(g?.mark)teleport(g.mark)
  })
  session.addEventListener('selectend',e=>{gazes.delete(e.inputSource)})
  const rayPose=(frame:XRFrame,space:XRSpace)=>{
    const p=frame.getPose(space,ref)
    if(!p)return null
    tmp.fromArray(p.transform.matrix).premultiply(world)
    const from=new T.Vector3().setFromMatrixPosition(tmp)
    const dir=new T.Vector3(0,0,-1).transformDirection(tmp)
    return {from,dir}
  }

  // --- controllers and gamepads
  const edges=new Map<string,boolean>()
  const edge=(key:string,down:boolean)=>{const was=edges.get(key);edges.set(key,down);return down&&!was}
  const snapArmed:Record<string,boolean>={}
  const dead=(x:number,d=.15)=>Math.abs(x)<d?0:(x-Math.sign(x)*d)/(1-d)
  function snapFrom(x:number,key:string) {
    if(snapArmed[key]!==false&&Math.abs(x)>.7){snapArmed[key]=false;return Math.sign(x)}
    if(Math.abs(x)<.3)snapArmed[key]=true
    return 0
  }
  let padMark:T.Vector3|null=null
  function readPads(frame:XRFrame, head:T.Vector3) {
    let fwd=0, side=0, snap=0, fast=false
    padMark=null
    for(const src of session.inputSources){
      if(src.targetRayMode==='transient-pointer'){
        const g=gazes.get(src)
        if(g&&src.handedness!=='left'){
          const r=rayPose(frame,src.targetRaySpace)
          g.mark=r?pick(r.from,r.dir,head):null
        }
        continue
      }
      if(!src.gamepad||src.hand)continue
      const g=src.gamepad, ax=g.axes
      const sx=ax.length>=4?ax[2]:ax[0]||0, sy=ax.length>=4?ax[3]:ax[1]||0
      const key=src.handedness
      if(edge(key+'-ab',!!g.buttons[4]?.pressed))crossYears()
      if(src.handedness==='right'){
        snap+=snapFrom(sx,'xr')
        const r=rayPose(frame,src.targetRaySpace)
        padMark=r?pick(r.from,r.dir,head):null
        if(edge('xr-trigger',!!g.buttons[0]?.pressed)&&padMark){teleport(padMark);padMark=null}
      }else{
        fwd+=-dead(sy); side+=dead(sx)
        fast||=!!g.buttons[3]?.pressed
      }
    }
    // Bluetooth gamepads (PlayStation, Xbox) outside the XR input list.
    for(const g of navigator.getGamepads?.()||[]){
      if(!g||!g.connected||g.mapping!=='standard')continue
      fwd+=-dead(g.axes[1]); side+=dead(g.axes[0])
      snap+=snapFrom(g.axes[2]||0,'pad'+g.index)
      fast||=!!g.buttons[10]?.pressed||(g.buttons[6]?.value||0)>.5
      if(edge('pad-a'+g.index,!!g.buttons[0]?.pressed))crossYears()
    }
    const m=Math.hypot(fwd,side)
    if(m>1){fwd/=m;side/=m}
    return {fwd,side,snap:Math.sign(snap),fast}
  }

  // --- stand-in hands and rings for the present pass
  const handJoints=new Float32Array(200), handBounds=new Float32Array(8), marks=new Float32Array(8)
  function pack() {
    handJoints.fill(0); handBounds.fill(0); marks.fill(0)
    ;(['left','right'] as const).forEach((k,h)=>{
      const raw=hands[k]?.raw
      if(!raw)return
      const c=new T.Vector3()
      for(let i=0;i<25;i++){
        v.set(raw[i*4],raw[i*4+1],raw[i*4+2]).applyMatrix4(world)
        handJoints.set([v.x,v.y,v.z,raw[i*4+3]],(h*25+i)*4)
        c.add(v)
      }
      c.multiplyScalar(1/25)
      let r=0
      for(let i=0;i<25;i++)r=Math.max(r,c.distanceTo(v.fromArray(handJoints,(h*25+i)*4)))
      handBounds.set([c.x,c.y,c.z,r+.03],h*4)
    })
    const shown=[hands.right?.mark??padMark??[...gazes.values()].find(g=>g.mark)?.mark??null]
    shown.forEach((m,i)=>{if(m)marks.set([m.x,m.y,m.z,1],i*4)})
  }

  // --- audio: entering the immersive space blurs the page, and Safari may
  // suspend the AudioContext. The walker ignores blur while immersive; wake
  // the context on pinches (user gestures) and every so often.
  function keepAudio() {walk.audio.start()}

  // --- frame loop
  const prog=presentProgram(gl)
  const invVP=new T.Matrix4()
  let last=0, frameNo=0, statT=0, statN=0, statWork=0, ended=false
  const seenErrors=new Set<string>()
  function onFrame(t:number, frame:XRFrame) {
    if(ended)return
    session.requestAnimationFrame(onFrame)
    try { step(t,frame) } catch(e) {
      const m=String((e as Error)?.stack||e)
      if(!seenErrors.has(m)){seenErrors.add(m);rlog('frame error:',m)}
    }
  }
  const head=new T.Vector3()
  let headYaw=0, headPitch=0
  function step(t:number, frame:XRFrame) {
    const w0=performance.now()
    const pose=frame.getViewerPose(ref)
    if(!pose)return
    frameNo++
    if(frameNo%45===0)keepAudio()
    if(frameNo===1)rlog('first pose',{views:pose.views.length,viewports:pose.views.map(v=>vp(layer.getViewport(v)))})
    const dt=last?Math.max(5e-4,Math.min(.1,(t-last)/1000)):1/90
    last=t
    if(!calibrated){calibrate(pose);rebuildWorld()}

    // Clear the whole XR framebuffer, as three does each frame.
    gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer)
    gl.disable(gl.SCISSOR_TEST)
    gl.colorMask(true,true,true,true); gl.depthMask(true)
    gl.clearColor(0,0,0,1); gl.clearDepth(1)
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    resetThree()

    const pt=pose.transform.position
    rawHead.set(pt.x,pt.y,pt.z)
    const locate=()=>{
      headM.multiplyMatrices(world,tmp.fromArray(pose.transform.matrix))
      head.setFromMatrixPosition(headM)
      headYaw=yawOf(headM)
      v.set(0,0,-1).transformDirection(headM)
      headPitch=Math.asin(T.MathUtils.clamp(v.y,-1,1))
    }
    rebuildWorld()
    locate()
    updateHands(frame,head,headYaw)
    const pad=readPads(frame,head)
    if(pad.snap)turn(-pad.snap*SNAP,head)
    if(pad.fwd||pad.side){
      // Walk where you look, with the walker's own collisions.
      const speed=pad.fast?3.12:1.69
      const s=Math.sin(headYaw), c=Math.cos(headYaw)
      const to=new T.Vector2(head.x+(-s*pad.fwd+c*pad.side)*speed*dt,head.z+(-c*pad.fwd-s*pad.side)*speed*dt)
      constrain(to)
      origin.x+=to.x-head.x; origin.y+=to.y-head.z
      rebuildWorld()
    }
    locate()
    pack()

    // The station, sky and particles advance once per frame, from the head.
    camera.position.copy(head)
    const elapsed=simulate(dt)
    walk.follow(dt,elapsed,head.x,head.z,headYaw,jumped)
    jumped=false

    ensureSize(layer.getViewport(pose.views[0])!)
    pose.views.forEach(view=>{
      eyeM.multiplyMatrices(world,tmp.fromArray(view.transform.matrix))
      eyeM.decompose(camera.position,camera.quaternion,camera.scale)
      camera.scale.set(1,1,1)
      setProjection(view.projectionMatrix)
      camera.updateMatrixWorld()
      film.draw(elapsed,0,out)
      invVP.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).invert()
      present(layer.getViewport(view)!)
    })

    autoResolution(t)
    statWork+=performance.now()-w0; statN++
    if(t-statT>5000){
      if(statT)rlog('perf',{fps:+(statN*1000/(t-statT)).toFixed(1),cpuMs:+(statWork/statN).toFixed(1),eye:[outW,outH],age:transit.age.value})
      statT=t; statN=0; statWork=0
    }
  }

  function present(vp:XRViewport) {
    const tex=(renderer.properties.get(out.texture) as {__webglTexture:WebGLTexture}).__webglTexture
    const depth=(renderer.properties.get(film.depth) as {__webglTexture:WebGLTexture}).__webglTexture
    gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer)
    gl.viewport(vp.x,vp.y,vp.width,vp.height)
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST)
    gl.colorMask(true,true,true,true)
    gl.useProgram(prog.program)
    gl.bindVertexArray(prog.vao)
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,tex); gl.uniform1i(prog.u.tex,0)
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D,depth); gl.uniform1i(prog.u.depthTex,1)
    gl.uniform1i(prog.u.reversed,reversed?1:0)
    gl.uniformMatrix4fv(prog.u.invVP,false,invVP.elements)
    gl.uniform4fv(prog.u.marks,marks)
    gl.uniform4fv(prog.u.joints,handJoints)
    gl.uniform4fv(prog.u.handBounds,handBounds)
    gl.uniform3f(prog.u.eye,camera.position.x,camera.position.y,camera.position.z)
    gl.uniform1f(prog.u.time,performance.now()/1000)
    gl.uniform1f(prog.u.fade,Math.min(1,(performance.now()-fadeStart)/180))
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindVertexArray(null)
    resetThree()
  }

  // Every 1.5 s: below 90% of the target, cut pixels roughly in proportion;
  // above 97% for two windows in a row, add 12%.
  let dynT=0, dynN=0, good=0
  function autoResolution(t:number) {
    if(!TARGET)return
    dynN++
    if(t-dynT<1500)return
    if(dynT){
      const fps=dynN*1000/(t-dynT)
      let next=pixelBudget
      if(fps<TARGET*.9){next=pixelBudget*Math.max(.6,Math.min(.92,fps/TARGET));good=0}
      else if(fps>TARGET*.97){if(++good>=2){next=pixelBudget*1.12;good=0}}
      else good=0
      next=Math.round(Math.min(maxBudget,Math.max(MIN_BUDGET,next))/1e4)*1e4
      if(Math.abs(next/pixelBudget-1)>.05){
        pixelBudget=next
        rlog('auto resolution',{fps:+fps.toFixed(1),perEyeMP:+(pixelBudget/1e6).toFixed(2)})
      }
    }
    dynT=t; dynN=0
  }

  session.addEventListener('end',()=>{
    ended=true
    rlog('session ended after',frameNo,'frames')
    window.removeEventListener('resize',onResize)
    delete (camera as Partial<T.PerspectiveCamera>).updateProjectionMatrix
    film.immersive.value=false
    out.dispose()
    gl.deleteProgram(prog.program)
    gl.deleteVertexArray(prog.vao)
    walk.place(head.x,head.z,headYaw,headPitch)
    walk.immersive=false
    document.body.classList.remove('immersive')
    hooks.layout()
    ui.status('')
  })
  session.requestAnimationFrame(onFrame)
}

function presentProgram(gl:WebGL2RenderingContext) {
  const shader=(type:number,src:string)=>{
    const s=gl.createShader(type)!
    gl.shaderSource(s,src); gl.compileShader(s)
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s)||'shader')
    return s
  }
  const program=gl.createProgram()!
  gl.attachShader(program,shader(gl.VERTEX_SHADER,`#version 300 es
    out vec2 uv;
    void main(){
      uv=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
      gl_Position=vec4(uv*2.-1.,0.,1.);
    }`))
  gl.attachShader(program,shader(gl.FRAGMENT_SHADER,`#version 300 es
    precision highp float;
    uniform sampler2D tex;
    uniform highp sampler2D depthTex;
    uniform bool reversed;
    uniform mat4 invVP;
    uniform vec4 marks[2];       // teleport targets on the floor, w = 1 when shown
    uniform vec4 joints[50];     // both hands, 25 joints each: xyz world, w radius
    uniform vec4 handBounds[2];  // bounding sphere per hand, w = 0 when not tracked
    uniform vec3 eye;
    uniform float time,fade;
    in vec2 uv;
    out vec4 color;
    // Bones as joint pairs: thumb, four fingers, then the palm webbing.
    const int BA[31]=int[31](0,1,2,3, 0,5,6,7,8, 0,10,11,12,13, 0,15,16,17,18, 0,20,21,22,23, 6,11,16, 1, 5,10,15);
    const int BB[31]=int[31](1,2,3,4, 5,6,7,8,9, 10,11,12,13,14, 15,16,17,18,19, 20,21,22,23,24, 11,16,21, 6, 10,15,20);
    float capsule(vec3 ro,vec3 rd,vec3 pa,vec3 pb,float r){
      vec3 ba=pb-pa, oa=ro-pa;
      float baba=dot(ba,ba), bard=dot(ba,rd), baoa=dot(ba,oa), rdoa=dot(rd,oa), oaoa=dot(oa,oa);
      float a=baba-bard*bard, b=baba*rdoa-baoa*bard, c=baba*oaoa-baoa*baoa-r*r*baba;
      float h=b*b-a*c;
      if(h>=0.){
        float t=(-b-sqrt(h))/a;
        float y=baoa+t*bard;
        if(y>0.&&y<baba)return t;
        vec3 oc=y<=0.?oa:ro-pb;
        b=dot(rd,oc); c=dot(oc,oc)-r*r; h=b*b-c;
        if(h>0.)return -b-sqrt(h);
      }
      return -1.;
    }
    vec3 unproject(float z){
      vec4 p=invVP*vec4(uv*2.-1.,z,1.);
      return p.xyz/p.w;
    }
    void main(){
      vec3 c=texture(tex,uv).rgb;
      float d=texture(depthTex,uv).r;
      bool surface=reversed?d>0.:d<1.;
      vec3 w=unproject(reversed?d:d*2.-1.);
      if(surface){
        // The ring is projected onto the scene, so it hides behind benches.
        for(int i=0;i<2;i++){
          vec4 m=marks[i];
          if(m.w<.5)continue;
          float r=length(w.xz-m.xz);
          float onFloor=1.-smoothstep(.12,.3,abs(w.y-m.y));
          float aa=fwidth(r)*1.5+1e-4;
          float R=.3+.015*sin(time*4.);
          float ring=smoothstep(R-.05-aa,R-.05,r)*(1.-smoothstep(R,R+aa,r));
          float dotMark=1.-smoothstep(.045,.045+aa,r);
          float fill=(1.-smoothstep(R-.05,R,r))*.14;
          float a=clamp(ring+dotMark*.9+fill,0.,1.)*onFloor;
          c=mix(c,vec3(1.,.81,.57),a*.95);
        }
      }
      // Hands: ray-trace the bone capsules, depth-tested against the scene.
      vec3 rd=normalize(unproject(.5)-eye);
      float sceneT=surface?length(w-eye):1e9;
      float bestT=1e9; vec3 bestN=vec3(0.);
      for(int h=0;h<2;h++){
        vec4 bnd=handBounds[h];
        if(bnd.w<=0.)continue;
        vec3 oc=eye-bnd.xyz;
        float b=dot(oc,rd);
        if(b*b-(dot(oc,oc)-bnd.w*bnd.w)<0.)continue;
        for(int i=0;i<31;i++){
          vec4 A=joints[h*25+BA[i]], B=joints[h*25+BB[i]];
          float r=i>=24?.011:clamp(min(A.w,B.w),.006,.012);
          float t=capsule(eye,rd,A.xyz,B.xyz,r);
          if(t>0.&&t<bestT){
            bestT=t;
            vec3 q=eye+rd*t-A.xyz, ba=B.xyz-A.xyz;
            bestN=normalize(q-clamp(dot(q,ba)/dot(ba,ba),0.,1.)*ba);
          }
        }
      }
      if(bestT<sceneT){
        float ndv=clamp(dot(bestN,-rd),0.,1.);
        vec3 hc=vec3(.93,.9,.85)*(.4+.6*ndv)+vec3(1.,.9,.75)*pow(1.-ndv,3.)*.5;
        c=mix(c,hc,.8);
      }
      color=vec4(c*fade,1.);
    }`))
  gl.linkProgram(program)
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)||'link')
  const names=['tex','depthTex','reversed','invVP','marks','joints','handBounds','eye','time','fade'] as const
  const u=Object.fromEntries(names.map(n=>[n,gl.getUniformLocation(program,n)])) as Record<typeof names[number],WebGLUniformLocation|null>
  return {program,vao:gl.createVertexArray()!,u}
}

function vp(v:XRViewport|undefined) {return v?{x:v.x,y:v.y,w:v.width,h:v.height}:null}
