import * as T from 'three'
import { solarPower, skyGLSL, sunDir, summerSun, summerPower } from './daylight'
import { singularity, turbulence } from './singularity'
import { transit } from './transit'
import { gpuReady, uploadCanvases } from './startup'
import { profile } from './quality'

function skyDome(panorama:T.Texture,future:boolean) {
  const sky = new T.Mesh(new T.SphereGeometry(1,48,24),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,
    defines:future?{SUMMER:1}:{},
    uniforms:{sunDir:{value:future?summerSun:sunDir},panorama:{value:panorama},transit:future?{value:new T.Vector4(-1,0,0,0)}:transit.field,eddies:{value:turbulence()}},
    vertexShader:`
      varying vec3 dir;
      void main(){
        dir=position;
        vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
        #ifdef USE_REVERSED_DEPTH_BUFFER
        gl_Position=vec4(p.xy,0.,p.w);
        #else
        gl_Position=p.xyww;
        #endif
      }`,
    fragmentShader:/*glsl*/`
      varying vec3 dir;
      ${skyGLSL}
      ${singularity}
      void main() {
        vec3 ray=normalize(dir);
        float d=distance(ray,sunDir);
        vec3 hdr=max(skyRadiance(ray),vec3(0.));
        #ifdef SUMMER
        // Separate the neutral scattering in cumulus clouds from blue sky.
        float clouds=smoothstep(.46,.93,hdr.r/max(.001,hdr.b));
        vec3 clear=mix(vec3(.097,.41,1.04),vec3(.012,.146,.69),smoothstep(.02,.75,ray.y));
        vec3 blue=clear*(.67+min(2.,hdr.b)*1.34);
        vec3 sky=mix(blue,hdr*vec3(1.83,2.02,2.26),clouds);
        sky+=vec3(1.,.94,.82)*(.006/(.002+d*d)+35.*(1.-smoothstep(.005,.008,d)));
        gl_FragColor=vec4(min(sky,vec3(42.)),1.);
        #else
        vec3 zenith=vec3(.19,.40,.78);
        vec3 high=mix(zenith,hdr*vec3(.38,.46,.65),.71);
        vec3 horizon=mix(vec3(.89,.485,.232),vec3(.27,.51,.85),smoothstep(.015,.52,ray.y));
        vec3 sky=mix(horizon,high,smoothstep(.23,.57,ray.y));
        sky+=vec3(1.,.465,.091)*(.047/(.014+d*d)+38.*(1.-smoothstep(.007,.009,d)));
        sky+=vec3(1.,.53,.19)*min(vec3(.53),hdr*.049)*exp(-2.9*d);
        gl_FragColor=vec4(eclipseSky(ray,sky),1.);
        #endif
      }`
  }))
  sky.frustumCulled=false
  sky.renderOrder=1000
  return sky
}

// Use the final reflection shader during the probe capture too. The empty
// target contributes no light until the station has been filtered into it.
// Three r187 filters the 384px faces to a 256px PMREM ending at 8px.
function reflectionTarget() {
  const target=new T.WebGLCubeRenderTarget(256,{
    type:T.HalfFloatType,minFilter:T.LinearMipmapLinearFilter,
    colorSpace:T.LinearSRGBColorSpace,depthBuffer:false
  })
  target.texture.isPMREMTexture=true
  const levels:T.CompressedTextureMipmap[]=[]
  for(let size=target.width;size>=8;size>>=1){
    levels.push({width:size,height:size} as T.CompressedTextureMipmap)
  }
  target.texture.mipmaps=levels
  return target
}

export async function illuminate(scene:T.Scene, renderer:T.WebGLRenderer, panorama:T.Texture,
                           select:(camera:T.Camera,target:T.WebGLRenderTarget|null)=>void,
                           filter:T.PMREMGenerator,progress:(step:number)=>void,future=false) {
  const dusk=new T.Color(.65,.556,.46), night=new T.Color(.037,.082,.106)
  if(future)dusk.setRGB(.255,.529,.83)
  const fog=scene.fog=new T.FogExp2(dusk,.0076)
  let captured=false
  scene.onBeforeRender=(_renderer,_scene,camera)=>{
    if(captured)select(camera,renderer.getRenderTarget())
    const fade=future?0:transit.field.value.y
    fog.color.lerpColors(dusk,night,fade)
    fog.density=future?.0079:.0076+.003*fade
  }
  const sun=new T.DirectionalLight(future?summerPower:solarPower,1)
  sun.position.copy(future?summerSun:sunDir).multiplyScalar(128)
  sun.castShadow=true
  const {shadow}=sun
  const max=renderer.capabilities.maxTextureSize
  const w=Math.min(profile.shadow,max)
  shadow.mapSize.set(w,w/2)
  Object.assign(shadow.camera,{left:-46,right:46,bottom:-22,top:24,near:2,far:223})
  if(future)Object.assign(shadow.camera,{left:-54,right:54,bottom:-38,top:38})
  shadow.camera.updateProjectionMatrix()
  shadow.normalBias=.008
  shadow.bias=-.000013
  shadow.radius=1.58
  renderer.shadowMap.enabled=true
  renderer.shadowMap.type=T.PCFShadowMap
  renderer.shadowMap.autoUpdate=false
  renderer.shadowMap.needsUpdate=true
  scene.add(sun,sun.target,skyDome(panorama,future))

  // Pre-filter the sunlit station itself, including emission and baked bounce,
  // for the view-dependent reflections in glass and brushed metal.
  const cube=new T.WebGLCubeRenderTarget(384,{type:T.HalfFloatType})
  const capture=new T.CubeCamera(.05,385,cube)
  capture.position.set(2,1.57,8.4)
  const radiance=reflectionTarget()
  renderer.initRenderTarget(radiance)
  scene.environment=radiance.texture
  scene.environmentIntensity=0
  renderer.setRenderTarget(cube)
  progress(0)
  filter.compileCubemapShader()
  const compiled=renderer.compileAsync(scene,capture.children[0] as T.Camera)
  renderer.setRenderTarget(null)
  await Promise.all([compiled,uploadCanvases(renderer,scene)])
  progress(1)
  capture.update(renderer,scene)
  captured=true
  await gpuReady(renderer)
  progress(2)
  // PCF only samples depth. The static shadow pass is finished, so release
  // its full-size colour attachment and framebuffer, retaining the depth map.
  const target=shadow.map!
  const depth=target.depthTexture
  target.depthTexture=null
  target.dispose()
  target.depthTexture=depth
  filter.fromCubemap(cube.texture,radiance)
  scene.environmentIntensity=.88
  await gpuReady(renderer)
  cube.dispose()
  return sun
}
