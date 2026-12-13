import { touch, markTouch } from './quality'

// Landscape touch controls. The left thumb steers a floating stick, the right
// thumb drags the view, and the pad repeats the keys that have no gesture.
// Mouse and keyboard input stay untouched on the canvas.

export const touchInput={x:0,y:0,run:false,crouch:false}

const pending={x:0,y:0}
const turned={x:0,y:0}
export function takeLook(){
  turned.x=pending.x
  turned.y=pending.y
  pending.x=pending.y=0
  return turned
}

type Actions={begin:()=>void,cross:()=>void,restart:()=>void,mute:()=>void,help:()=>void}

export function setupTouch(canvas:HTMLCanvasElement,actions:Actions){
  const root=document.documentElement
  const stick=document.getElementById('stick')!
  const knob=document.getElementById('knob')!
  const radius=58,dead=.14,split=.45
  let moveId=-1,originX=0,originY=0,lookId=-1,lastX=0,lastY=0

  function rest(){
    stick.style.transform=`translate(${Math.round(innerWidth*.13)}px,${innerHeight-104}px)`
    knob.style.transform=''
  }
  function idle(){
    moveId=lookId=-1
    touchInput.x=touchInput.y=0
    touchInput.run=false
    pending.x=pending.y=0
    stick.classList.remove('on')
    rest()
  }
  const show=()=>root.classList.add('touch')
  if(touch)show()
  rest()
  window.addEventListener('resize',rest)
  window.addEventListener('blur',idle)
  // A hybrid device joins on its first touch, and a long press must never
  // open the browser menu over the scene.
  window.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse')return
    if(!touch){
      // A hybrid device joins on its first touch. Re-measure the canvas for it.
      markTouch()
      window.dispatchEvent(new Event('resize'))
    }
    show()
  },true)
  window.addEventListener('contextmenu',e=>e.preventDefault())
  document.addEventListener('gesturestart',e=>e.preventDefault())

  function release(e:PointerEvent){
    if(e.pointerId===moveId){
      moveId=-1
      touchInput.x=touchInput.y=0
      touchInput.run=false
      stick.classList.remove('on')
      rest()
    }
    if(e.pointerId===lookId)lookId=-1
  }
  canvas.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse'||!document.body.classList.contains('ready'))return
    e.preventDefault()
    canvas.setPointerCapture(e.pointerId)
    actions.begin()
    // The screen would dim while the viewer stands still on the platform.
    void navigator.wakeLock?.request?.('screen').catch(()=>{})
    if(e.clientX<innerWidth*split&&moveId<0){
      moveId=e.pointerId
      originX=e.clientX
      originY=e.clientY
      stick.classList.add('on')
      stick.style.transform=`translate(${originX}px,${originY}px)`
      knob.style.transform=''
    }else if(lookId<0){
      lookId=e.pointerId
      lastX=e.clientX
      lastY=e.clientY
    }
  })
  canvas.addEventListener('pointermove',e=>{
    if(e.pointerId===moveId){
      let dx=(e.clientX-originX)/radius,dy=(e.clientY-originY)/radius
      const len=Math.hypot(dx,dy)
      if(len>1){dx/=len;dy/=len}
      const reach=Math.min(1,len)
      // The direction keeps its unit length, so only the magnitude is remapped.
      const scale=reach>dead?(reach-dead)/(1-dead)/reach:0
      touchInput.x=dx*scale
      touchInput.y=-dy*scale
      // Pushing the stick to its rim is the fast walk.
      touchInput.run=reach>.93
      knob.style.transform=`translate(${dx*radius}px,${dy*radius}px)`
    }else if(e.pointerId===lookId){
      pending.x+=e.clientX-lastX
      pending.y+=e.clientY-lastY
      lastX=e.clientX
      lastY=e.clientY
    }
  })
  canvas.addEventListener('pointerup',release)
  canvas.addEventListener('pointercancel',release)

  const button=(id:string,action:()=>void)=>{
    const element=document.getElementById(id)!
    element.addEventListener('click',e=>{
      e.preventDefault()
      if(document.body.classList.contains('ready'))action()
    })
    return element
  }
  const crouch=button('t-crouch',()=>{
    touchInput.crouch=!touchInput.crouch
    crouch.setAttribute('aria-pressed',String(touchInput.crouch))
  })
  button('tYears',actions.cross)
  button('t-mute',actions.mute)
  button('t-reset',actions.restart)
  button('t-help',actions.help)
  const full=button('t-full',async()=>{
    try {
      if(document.fullscreenElement){
        await document.exitFullscreen()
        return
      }
      await document.documentElement.requestFullscreen({navigationUI:'hide'})
      // Only a fullscreen page may pin the orientation, and not every
      // browser ships the call.
      const orientation=screen.orientation as ScreenOrientation&{lock?:(mode:string)=>Promise<void>}
      await orientation?.lock?.('landscape').catch(()=>{})
    } catch { /* The browser refused. */ }
  })
  document.addEventListener('fullscreenchange',()=>{
    full.setAttribute('aria-pressed',String(!!document.fullscreenElement))
  })
}
