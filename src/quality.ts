// One rendering budget for every screen. Desktop and phone fill the same
// number of pixels and run the same shaders; only the CSS size of the window
// differs. A phone used to be held to 1.6 device pixels per CSS pixel, which
// left a 2400x1080 panel drawing fewer than a million pixels.

export type Tier='low'|'auto'|'high'|'ultra'

export let touch=typeof matchMedia==='function'&&matchMedia('(hover: none) and (pointer: coarse)').matches

type Profile={
  pixels:number        // budget for the HDR frame and every pass derived from it
  supersample:number   // scale allowed beyond the device pixel ratio
  msaa:number
  aoTaps:number        // contact shadow samples per pixel
  shafts:number        // steps along each volumetric light shaft
  ssrSteps:number      // screen-space water reflection march
  ssrRefine:number     // bisection steps at a reflection hit
  track:number         // planar reflection size relative to the frame
  puddle:number
  anisotropy:number
  shadow:number        // width of the static sun shadow map
}

// "high" is the reference look: the values the desktop build has always used.
const profiles:Record<Exclude<Tier,'auto'>,Profile>={
  low:{pixels:1.3e6,supersample:1,msaa:2,aoTaps:12,shafts:20,ssrSteps:24,ssrRefine:3,track:.5,puddle:.4,anisotropy:4,shadow:4096},
  high:{pixels:3.5e6,supersample:1,msaa:4,aoTaps:18,shafts:32,ssrSteps:40,ssrRefine:5,track:.75,puddle:.54,anisotropy:8,shadow:8192},
  ultra:{pixels:5.2e6,supersample:1.25,msaa:4,aoTaps:28,shafts:48,ssrSteps:64,ssrRefine:8,track:1,puddle:.75,anisotropy:16,shadow:8192}
}

const key='koenji.quality'
const valid=(value:string|null):value is Tier=>value==='auto'||(!!value&&value in profiles)
function stored():Tier|undefined {
  try {
    const value=localStorage.getItem(key)
    return valid(value)?value:undefined
  } catch { return undefined }
}

const asked=new URLSearchParams(location.search).get('quality')
export const tier:Tier=valid(asked)?asked:stored()??'auto'
export const profile=tier==='auto'?profiles.high:profiles[tier]
// A device that only reports a touch screen on its first touch still counts.
export function markTouch(){ touch=true }
// Phones sustain a frame rate by trading resolution, never by changing the
// look. An explicit tier pins the resolution instead.
const adaptive=()=>tier==='auto'&&touch

export function choose(next:Tier){
  if(next===tier)return
  try { localStorage.setItem(key,next) } catch { /* This page only. */ }
  const url=new URL(location.href)
  url.searchParams.delete('quality')
  location.replace(url)
}

// Resolution governor. The frame time of a missed refresh is quantised by the
// display, so compare against a fixed budget rather than the refresh interval.
// A median ignores the isolated hitch of a texture upload or a shader link.
const steps=[1,.9,.8,.7,.6]
const frames:number[]=[]
let level=0,settle=0,wait=0,blocked=-1,strikes=0
export function govern(dt:number){
  if(!adaptive()||dt<=0)return false
  frames.push(Math.min(dt,.5)*1000)
  if(frames.length>24)frames.shift()
  settle+=dt
  wait+=dt
  // Reallocating the targets costs a frame. Let the new size settle first.
  if(wait<.25||settle<1.5||frames.length<24)return false
  wait=0
  const median=[...frames].sort((a,b)=>a-b)[12]
  if(median>21.5&&level<steps.length-1){
    if(level===blocked)strikes++
    blocked=level
    level++
    settle=0
    frames.length=0
    return true
  }
  // Climbing back to a size that already failed waits progressively longer.
  if(median<17.6&&level>0&&settle>(level-1===blocked?20*(strikes+1):5)){
    level--
    settle=0
    frames.length=0
    return true
  }
  return false
}
export const dynamic=()=>steps[level]

export function renderScale(w:number,h:number,dpr:number){
  // The desktop build keeps its 1.6 ceiling unless a tier or a touch screen
  // asks for the panel's own pixels.
  const ceiling=touch||tier!=='auto'?Math.max(1.6,dpr*profile.supersample):1.6
  return Math.min(ceiling,Math.sqrt(profile.pixels/(w*h)))*dynamic()
}
