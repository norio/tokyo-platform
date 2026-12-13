import * as T from 'three'
import { buildModel, futureModel } from './model'
import { batchScene } from './batch'
import { sectionStation } from './visibility'
import { ageMaps, breeze } from './patina'
import { stationUI, StartupError } from './ui'
import { illuminate } from './illumination'
import { trainSpeed } from './daylight'
import { checkTextureSupport, readTexture } from './ktx'
import { loadSurfaces } from './surface'
import { lightMaterials, loadProbes } from './materials'
import { optics } from './optics'
import { walker } from './walk'
import { passingTrain } from './train'
import { dust } from './dust'
import { windfall } from './windfall'
import { pondPlants } from './pond'
import { riverGrass } from './rivergrass'
import { shoals } from './fish'
import { transit } from './transit'
import { suspendedDebris } from './lift'
import { yieldPage } from './startup'

const startInFuture=new URLSearchParams(location.search).get('year')==='2126'
const ui=stationUI(startInFuture)

async function boot() {
  const canvas=document.querySelector('canvas')!
  const scene=new T.Scene()
  const camera=new T.PerspectiveCamera(61,innerWidth/innerHeight,.045,420)
  let renderer:T.WebGLRenderer
  try {
    renderer=new T.WebGLRenderer({canvas,powerPreference:'high-performance',reversedDepthBuffer:true})
  } catch(error) {
    throw new StartupError('webgl', '', error)
  }
  if(!renderer.extensions.has('EXT_color_buffer_float'))throw new StartupError('hdr')
  // A lost WebGL context can leave a pending shader query unanswered.
  let lost=false
  const onLost=()=>{
    lost=true
    ui.fail(new StartupError('lost'))
  }
  canvas.addEventListener('webglcontextlost',onLost)
  renderer.debug.onShaderError=(gl,program,vs,fs)=>{
    const log=[gl.getProgramInfoLog(program),gl.getShaderInfoLog(vs),gl.getShaderInfoLog(fs)].join('\n')
    throw Error('Shader error: '+log)
  }
  checkTextureSupport(renderer)
  ui.progress(2)
  let loaded=0
  function loadedAsset<A extends T.Texture>(asset:A){
    loaded++
    ui.progress(2+2*loaded)
    return asset
  }
  const texture=(name:string)=>readTexture(name).then(loadedAsset)
  const [sky,summer,probes,afterlight,weather]=await Promise.all([
    texture('sunrise'),texture('summer'),loadProbes().then(loadedAsset),loadProbes(true).then(loadedAsset),
    ageMaps(loadSurfaces(texture))
  ])
  ui.progress(39)
  await yieldPage()
  const raw=await buildModel()
  ui.progress(45)
  await yieldPage()
  const model=await batchScene(raw)
  ui.progress(48)
  await yieldPage()
  const ruins=await futureModel(raw)
  ui.progress(55)
  await yieldPage()
  pondPlants(ruins)
  await yieldPage()
  await riverGrass(ruins)
  const fish=shoals(ruins)
  fish(0)
  const leaves=windfall(ruins)
  leaves(0)
  lightMaterials(model,probes)
  lightMaterials(ruins,afterlight,false,weather)
  scene.add(model)
  const later=new T.Scene()
  later.add(ruins)
  ui.progress(58)
  await yieldPage()
  const filter=new T.PMREMGenerator(renderer)
  const sun=await illuminate(scene,renderer,sky,await sectionStation(model),filter,i=>ui.progress(62+4*i))
  ui.progress(72)
  await yieldPage()
  const futureSun=await illuminate(later,renderer,summer,await sectionStation(ruins),filter,i=>ui.progress(76+4*i),true)
  filter.dispose()
  ui.progress(86)
  await yieldPage()
  const train=await passingTrain(scene,probes)
  const particles=dust(scene,sun)
  const pollen=dust(later,futureSun)
  const lift=suspendedDebris(scene)
  ui.progress(88)
  await yieldPage()
  const film=optics(renderer,camera,{scene,sun},{scene:later,sun:futureSun},weather)
  const walk=walker(canvas,camera,ui)
  if(startInFuture){
    transit.travel()
    transit.age.value=1
  }
  function layout() {
    camera.aspect=innerWidth/innerHeight
    camera.fov=T.MathUtils.clamp(68-(camera.aspect-1)*9,52,67)
    camera.updateProjectionMatrix()
    film.resize(innerWidth,innerHeight)
  }
  const width=innerWidth,height=innerHeight,dpr=devicePixelRatio
  layout()
  // Compile both sets of shaders and allocate the transition targets before
  // the first crossing, while the loading sign still covers the canvas.
  walk(0,0)
  ui.progress(90)
  await film.prepare(i=>ui.progress(91+2*i))
  canvas.removeEventListener('webglcontextlost',onLost)
  if(lost)return
  if(width!==innerWidth||height!==innerHeight||dpr!==devicePixelRatio)layout()
  window.addEventListener('resize',layout)
  let prev=performance.now(),elapsed=0,dustTime=0
  // Everything but the walker and the camera, shared with the WebXR loop.
  function simulate(dt:number) {
    elapsed+=dt
    transit.advance(dt,camera.position.z)
    breeze.value=elapsed
    ui.display(elapsed,transit.age.value,transit.future)
    dustTime+=dt*(transit.running?transit.velocity.value/trainSpeed:1)
    if(transit.age.value<1){
      train(transit.railSeconds)
      lift()
      particles(dustTime)
    }
    if(transit.age.value>0){
      pollen(elapsed)
      leaves(elapsed)
      fish(elapsed)
    }
    return elapsed
  }
  function frame(now:number) {
    const dt=Math.max(0,Math.min((now-prev)*.001,.072))
    prev=now
    // In WebXR the session's own frame loop takes over.
    if(document.hidden||walk.immersive) {
      requestAnimationFrame(frame)
      return
    }
    simulate(dt)
    const speed=walk(dt,elapsed)
    film.draw(elapsed,speed)
    requestAnimationFrame(frame)
  }
  frame(prev)
  ui.progress(100)
  ui.ready()
  if(navigator.xr){
    const {immersive}=await import('./xr')
    await immersive({renderer,camera,film,walk,simulate,layout})
  }
}
boot().catch(error=>{
  console.error(error)
  ui.fail(error)
})
