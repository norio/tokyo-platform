import { waterSSR } from './waterline'
import { tier, choose, touch, type Tier } from './quality'

const messages={
  ja:{
    controls:{reflectionTitle:'水面反射',planar:'平面反射'},
    canvas:'高円寺駅のホーム。クリックして開始。マウスで見回す。WASD で移動、Shift で早歩き、C でかがむ、T で時代を切り替え、R で最初から、M で消音、H で操作表示、Esc でマウスを解放。2126年は F で水面反射を切り替え。',
    touchCanvas:'高円寺駅のホーム。タップして開始。左スティックで移動、右側をドラッグで見回す。スティックを倒しきると早歩き。ボタンで時代を切り替え、かがみ、消音、最初からやり直し。',
    touchMove:'左スティックで移動',touchLook:'右側をドラッグで見回す',touchRun:'倒しきると早歩き',
    touchStart:'タップで開始',
    quality:'画質',tiers:{low:'省電力',auto:'自動',high:'高',ultra:'最高'},
    pad:{crouch:'かがむ',mute:'消音',reset:'最初から',full:'全画面',help:'操作'},
    nowTitle:'高円寺　17時24分 ｜ Kōenji, Tokyo',futureTitle:'高円寺　2126年の夏 ｜ Kōenji, Tokyo',
    now:'現代',future:'100年後',station:'高円寺',forward:'100年後へ',back:'現代に戻る',
    webgl:'WebGL 2 を起動できません。ブラウザのハードウェア アクセラレーションを有効にしてください。',
    hdr:'HDR 描画に対応した GPU が必要です。',
    lost:'描画の準備中に GPU との接続が切れました。ページを再読み込みしてください。',
    compression:'圧縮テクスチャの表示には次の拡張機能が必要です。',
    load:'駅のデータを読み込めませんでした。ページを再読み込みしてください。'
  },
  en:{
    controls:{reflectionTitle:'Water reflections',planar:'Planar'},
    canvas:'Kōenji Station platform. Click to start. Look around with the mouse. Use WASD to move, Shift to walk faster, C to crouch, T to switch years, R to restart, M to mute, H to show controls, and Esc to release the mouse. In 2126, press F to switch water reflections.',
    touchCanvas:'Kōenji Station platform. Tap to start. Move with the left stick and drag the right side to look around. Push the stick fully to walk faster. The buttons switch years, crouch, mute and restart.',
    touchMove:'Move with the left stick',touchLook:'Drag the right side to look',touchRun:'Push the stick fully to walk faster',
    touchStart:'Tap to start',
    quality:'Quality',tiers:{low:'Saver',auto:'Auto',high:'High',ultra:'Ultra'},
    pad:{crouch:'Crouch',mute:'Mute',reset:'Restart',full:'Fullscreen',help:'Controls'},
    nowTitle:'Kōenji Station at 17:24 | Tokyo',futureTitle:'Kōenji Station in Summer 2126 | Tokyo',
    now:'Present day',future:'100 years later',station:'Kōenji',forward:'Travel to 2126',back:'Back to 2026',
    webgl:'WebGL 2 could not start. Enable hardware acceleration in your browser.',
    hdr:'This scene requires a GPU that supports HDR rendering.',
    lost:'The graphics context was lost during startup. Reload the page to try again.',
    compression:'Your GPU needs this extension to display compressed textures.',
    load:'Could not load the station. Reload the page to try again.'
  }
}

export class StartupError extends Error {
  constructor(readonly reason:'webgl'|'hdr'|'compression'|'lost',readonly detail='',cause?:unknown){
    super(reason+' '+detail,{cause})
  }
}

export function stationUI(startInFuture:boolean){
  const reflections=document.getElementById('reflections')!
  const ssr=document.getElementById('ssr')!
  const planar=document.getElementById('planar')!
  const year=document.getElementById('year')!
  const era=document.getElementById('era')!
  const next=document.getElementById('destination')!
  const cross=document.querySelector<HTMLButtonElement>('#cross')!
  const returnHint=document.getElementById('returnHint')!
  const loading=document.getElementById('loading')!
  const line=loading.querySelector<HTMLElement>('.line')!
  const stats=document.getElementById('stats')!
  const tiers=document.querySelectorAll<HTMLButtonElement>('#quality button')
  const padYears=document.getElementById('tYears')!
  let text=messages.en
  let age=startInFuture?1:0, future=startInFuture, finish=0
  let failure:StartupError | 'load' | undefined
  let peekTimer=0
  const travelKey='koenji.travelUsed'
  let travelUsed=false
  try { travelUsed=localStorage.getItem(travelKey)==='1' } catch { /* Storage may be blocked. */ }

  // A tier changes compile-time sample counts, so the choice reloads the page.
  tiers.forEach(button=>button.addEventListener('click',()=>choose(button.dataset.tier as Tier)))
  const statsKey='koenji.stats'
  let showStats=true
  try { showStats=localStorage.getItem(statsKey)!=='0' } catch { /* This page only. */ }
  stats.hidden=!showStats
  stats.addEventListener('click',()=>{
    showStats=!showStats
    stats.hidden=!showStats
    try { localStorage.setItem(statsKey,showStats?'1':'0') } catch { /* This page only. */ }
  })

  function setSSR(enabled:boolean){
    waterSSR.value=enabled
    ssr.setAttribute('aria-pressed',String(enabled))
    planar.setAttribute('aria-pressed',String(!enabled))
  }
  ssr.onclick=()=>setSSR(true)
  planar.onclick=()=>setSSR(false)
  setSSR(waterSSR.value)

  function updateTime(){
    reflections.hidden=age===0
    year.textContent=String(2026+Math.round(age*100))
    era.textContent=age===1?text.future:age===0?text.now:text.station
    next.textContent=future?text.back:text.forward
    padYears.textContent=next.textContent
    const title=age>=.5?text.futureTitle:text.nowTitle
    if(document.title!==title)document.title=title
  }

  function localize(){
    text=document.documentElement.lang==='ja'?messages.ja:messages.en
    for(const [id,label] of Object.entries(text.controls))document.getElementById(id)!.textContent=label
    for(const [id,label] of Object.entries(text.pad))document.getElementById('t-'+id)!.textContent=label
    for(const [id,label] of Object.entries(text.tiers))document.querySelector(`#quality [data-tier=${id}]`)!.textContent=label
    document.getElementById('qualityTitle')!.textContent=text.quality
    for(const id of ['touchMove','touchLook','touchRun','touchStart'])document.getElementById(id)!.textContent=text[id as 'touchMove']
    document.querySelector('canvas')!.setAttribute('aria-label',touch?text.touchCanvas:text.canvas)
    tiers.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.tier===tier)))
    updateTime()
    if(failure){
      document.getElementById('status')!.textContent=failure==='load'?text.load:
        [text[failure.reason],failure.detail].filter(Boolean).join(' ')
    }
  }
  localize()
  window.addEventListener('languagechange',localize)

  return {
    ready(){
      cross.disabled=false
      // The pad can drive the walker as soon as the scene is playable.
      document.querySelectorAll<HTMLButtonElement>('#pad button').forEach(button=>button.disabled=false)
      document.body.classList.add('ready')
    },
    acknowledgeTravel(){
      if(travelUsed)return
      travelUsed=true
      returnHint.classList.remove('show')
      try { localStorage.setItem(travelKey,'1') } catch { /* Remember for this page only. */ }
    },
    toggleReflections(){
      if(reflections.hidden)return
      setSSR(!waterSSR.value)
      if(!document.body.classList.contains('help')){
        reflections.classList.add('peek')
        clearTimeout(peekTimer)
        peekTimer=window.setTimeout(()=>reflections.classList.remove('peek'),1600)
      }
    },
    progress(percent:number){
      line.style.setProperty('--progress',String(percent/100))
      line.setAttribute('aria-valuenow',String(Math.round(percent)))
    },
    display(t:number,value:number,target:boolean){
      if(age!==value||future!==target){
        // Only a completed crossing can prompt. Loading directly in 2126 doesn't count.
        returnHint.classList.toggle('show',value===1 && target && !travelUsed)
        finish=t+2.15
        age=value
        future=target
        updateTime()
      }
      document.body.classList.toggle('travel',t<finish)
    },
    fail(error:unknown){
      if(failure instanceof StartupError&&failure.reason==='lost')return
      failure=error instanceof StartupError?error:'load'
      loading.classList.add('failed')
      localize()
    }
  }
}
