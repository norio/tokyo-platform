import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { sunDir, summerSun, nose, trainLength } from './daylight'
import { transit, reveal, collapse } from './transit'
import { timeFront } from './chronology'
import { reflectionView, shallows } from './water'
import { ripples } from './waterline'
import { gpuReady, uploadCanvases } from './startup'

const vertexShader=`
  varying vec2 st;
  void main(){ st=uv; gl_Position=vec4(position.xy,0.,1.); }
`
const reconstruct=/*glsl*/`
  varying vec2 st;
  uniform highp sampler2D zBuffer;
  uniform mat4 unproject;
  uniform mat4 cameraWorld;
  uniform vec3 sunDir;
  float noise(vec2 p) {return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
  vec3 point(vec2 uv) {
    float z=textureLod(zBuffer,uv,0.).r;
    // EXT_clip_control projects directly into [0,1] for reversed depth.
    #ifndef USE_REVERSED_DEPTH_BUFFER
    z=z*2.-1.;
    #endif
    vec4 h=unproject*vec4(uv*2.-1.,z,1.);
    return h.xyz/h.w;
  }
`
const contactGLSL=/*glsl*/`
  uniform vec2 px;
  float ambientOcclusion(vec2 uv, vec3 p){
    if(-p.z>40.) return 1.;
    vec3 a=point(uv+vec2(px.x,0.))-p;
    vec3 b=p-point(uv-vec2(px.x,0.));
    vec3 c=point(uv+vec2(0.,px.y))-p;
    vec3 d=p-point(uv-vec2(0.,px.y));
    vec3 normal=normalize(cross(abs(a.z)<abs(b.z)?a:b,abs(c.z)<abs(d.z)?c:d));
    float angle=6.283*noise(gl_FragCoord.xy);
    vec2 dir=vec2(cos(angle),sin(angle));
    float occ=0.;
    float r=min(128.,.38/(-p.z*px.y));
    mat2 turn=mat2(-.73737,.67549,-.67549,-.73737);
    for(int j=0;j<18;j++){
      float t=(float(j)+.5)/18.;
      vec2 tap=uv+round(dir*(1.5+r*t*t))*px;
      vec3 v=point(tap)-p;
      float dist=length(v);
      float horizon=max(0.,dot(normal,v)/max(dist,.0001)-.075);
      occ+=horizon*max(0.,1.-dist*dist*3.);
      dir=turn*dir;
    }
    return clamp(1.-occ*.128,.34,1.);
  }

  vec3 contact(vec3 pixel,vec2 uv,vec3 p){
    if(dot(pixel,vec3(.33))>=1.)return pixel;
    float ao=ambientOcclusion(uv,p);
    return pixel*mix(ao,1.,smoothstep(.35,1.,dot(pixel,vec3(.33))));
  }
`
const shafts=/*glsl*/`
  ${reconstruct}
  uniform highp sampler2DShadow shadowTex;
  uniform mat4 worldToSun;
  uniform float abandoned;
  void main(){
    vec3 ray=mat3(cameraWorld)*point(st);
    float d=min(39.,length(ray));
    vec3 view=normalize(ray);
    vec3 start=(worldToSun*cameraWorld[3]).xyz;
    vec3 stepSun=mat3(worldToSun)*view*d/32.;
    vec3 uv=start+stepSun*noise(gl_FragCoord.xy);
    float lit=0.;
    for(int i=0;i<32;i++){
      lit+=textureLod(shadowTex,uv,0.);
      uv+=stepSun;
    }
    float phase=1./(.056+max(0.,1.-dot(view,sunDir)));
    float fog=(lit/32.)*d*(.00052+.00040*phase);
    gl_FragColor=vec4(fog*mix(vec3(1.,.557,.187),vec3(.94,.98,.89),abandoned),1.);
  }
`

const downsample=/*glsl*/`
  varying vec2 st;
  uniform vec2 texel;
  uniform sampler2D frame;
  uniform float first;
  vec3 tap(vec2 offset){
    vec3 c=texture2D(frame,st+offset*texel).rgb;
    if(first>0.) c=max(min(c,vec3(9.))-vec3(.69),vec3(0.));
    return c;
  }
  void main(){
    vec3 total=4.*tap(vec2(0.));
    for(int i=0;i<4;i++){
      vec2 d=vec2(i>=2?-1.:1.,i%2==0?-1.:1.);
      total+=2.*tap(d*.95)+tap(d*2.16);
    }
    gl_FragColor=vec4(total/16.,1.);
  }
`

const cameraFilm=/*glsl*/`
  ${reconstruct}
  ${contactGLSL}
  uniform sampler2D sceneHDR, beams, blur0,blur1,blur2,blur3,blur4;
  uniform float time,exposure,abandoned;
  uniform float motion;
  // WebXR: no lens model, shutter smear or vignette. They belong to a screen,
  // not to a pair of eyes.
  uniform bool immersive;
  uniform mat4 previousView;
  uniform float frontZ,trainLength,trainSpeed,delta;
  uniform vec3 sunUV;
  uniform vec4 transit;

  // Reproject surfaces during the shutter interval. The moving cars have
  // a separate object-space velocity from the stationary station enclosure.
  vec3 expose(vec2 uv,vec3 position,vec3 center) {
    vec3 world=(cameraWorld*vec4(position,1.)).xyz;
    bool onCar=abandoned<.5 && abs(world.x+5.99)<1.55 && world.z<frontZ && world.z>frontZ-trainLength
      && world.y>-.9 && world.y<3.99;
    if(onCar) world.z-=trainSpeed*delta;
    vec4 before=previousView*vec4(world,1.);
    vec2 velocity=uv-(before.xy/before.w*.5+.5);
    vec2 smear=velocity*min(.72,.006/max(.001,delta));
    float extent=length(smear/px);
    if(immersive || extent<1. || before.w<.01) return center;
    smear*=min(1.,11./extent);
    vec3 sum=vec3(0.);
    float n=0.;
    for(int i=-3;i<=3;i++){
      vec2 q=uv+smear*(float(i)*.16667);
      float w=1.-smoothstep(.01,.15,abs(point(q).z/position.z-1.));
      sum+=textureLod(sceneHDR,q,0.).rgb*w;
      n+=w;
    }
    return mix(center,sum/max(n,1.),.76*smoothstep(1.,3.5,extent));
  }

  vec3 sunlight(vec2 uv){
    if(sunUV.z<.01 || max(abs(sunUV.x-.5),abs(sunUV.y-.5))>.49)return vec3(0.);
    float amount=0.;
    for(int i=0;i<5;i++){
      vec2 tap=vec2(cos(float(i)*1.257),sin(float(i)*1.257));
      float z=textureLod(zBuffer,sunUV.xy+tap*.004,0.).r;
      #ifdef USE_REVERSED_DEPTH_BUFFER
      amount+=.2*step(z,.000008);
      #else
      amount+=.2*step(.999992,z);
      #endif
    }
    vec2 r=(uv-sunUV.xy)*vec2(px.y/px.x,1.);
    float l=length(r);
    float a=atan(r.y,r.x);
    float star=pow(abs(cos(a*5.+.325)),68.)*exp(-47.*l);
    vec2 ghost=uv-.5+(sunUV.xy-.5)*.64;
    float ring=smoothstep(.048,.072,length(ghost))*(1.-smoothstep(.072,.085,length(ghost)));
    vec3 halo=vec3(1.,.462,.104)*(.128*exp(-4.9*l)+.52*exp(-24.*l))+vec3(1.,.77,.47)*star*3.4;
    return (halo+vec3(.002,.003,.001)*ring)*amount;
  }

  vec3 shoulder(vec3 x) {
    // Softly desaturate the shoulder of bright highlights before display encoding.
    x=max(x-vec3(.004),vec3(0.));
    float y=dot(x,vec3(.24,.68,.08));
    x=mix(x,vec3(y),.09*smoothstep(1.,4.,y));
    vec3 f=(x*(2.46*x+.04))/(x*(2.43*x+.76)+.147);
    return clamp(f,0.,1.);
  }
  void main(){
    vec2 lens=st*2.-1.;
    float r2=dot(lens,lens);
    vec2 warped=immersive?lens:lens*(.935+.032*r2);
    vec2 uv=.5+.5*warped;
    vec2 ca=immersive?vec2(0.):warped*r2*(.00037+.00014*motion);
    float night=transit.y;
    float pulse=0.;
    if(transit.x>0.){
      float beat=transit.x-${reveal};
      float snap=transit.x-${collapse};
      float age=beat>6.?snap:beat;
      vec2 source=sunUV.z>.04?clamp(sunUV.xy,vec2(-.3),vec2(1.3)):vec2(.5);
      vec2 radial=uv-source;
      float r=length(radial*vec2(px.y/px.x,1.));
      float wave=(r-age*2.76)*11.;
      pulse=smoothstep(-.16,.012,age)*exp(-max(0.,age)*6.8);
      float shell=exp(-abs(wave))*smoothstep(-.04,.06,age)*(1.-smoothstep(.27,.82,age));
      if(!immersive){
        uv+=.024*radial*shell+.011*pulse*lens-.008*transit.z*lens;
        ca+=.008*radial*shell+.003*pulse*lens;
      }
    }
    vec3 pixel=vec3(texture2D(sceneHDR,uv+ca).r,texture2D(sceneHDR,uv).g,texture2D(sceneHDR,uv-ca).b);
    vec3 p=point(uv);
    pixel=expose(uv,p,pixel);
    if(abandoned<.5)pixel=contact(pixel,uv,p);
    vec3 flare=.25*texture2D(blur0,uv).rgb+.23*texture2D(blur1,uv).rgb+
               .22*texture2D(blur2,uv).rgb+.3*texture2D(blur3,uv).rgb+.35*texture2D(blur4,uv).rgb;
    vec3 shafts=texture2D(beams,uv).rgb;
    float voidMask=0.;
    if(night>.0){
      vec3 view=normalize(mat3(cameraWorld)*p);
      vec3 center=normalize(sunDir+vec3(.041,.061,.03)*transit.z);
      voidMask=night*(1.-smoothstep(.099,.143,length(view-center)/max(.001,transit.z)));
    }
    pixel+=(1.-.94*voidMask)*((.105+.046*night-.042*abandoned)*flare+shafts*mix(vec3(1.-.18*abandoned),vec3(.42,.17,.074)*transit.z,night));
    pixel+=(1.-night)*sunlight(uv)*mix(vec3(1.),vec3(.71,1.26,2.1),abandoned)+pulse*vec3(.19,.154,.102);
    if(!immersive)pixel*=1.-(.204-.095*abandoned)*r2;
    vec3 film=shoulder(exposure*pixel);
    float luma=dot(film,vec3(.23,.69,.08));
    film=mix(vec3(luma),film,mix(.868,1.086,abandoned));
    film*=mix(vec3(1.),mix(vec3(.78,.996,1.17),vec3(1.014,1.005,.978),smoothstep(.03,.55,luma)),abandoned);
    film+=(vec3(.0015,.006,.012)+abandoned*vec3(.006,.012,.013))*(1.-smoothstep(.0,.32,luma));
    float depth=abandoned>.5?texture2D(sceneHDR,uv).a:max(1.,-p.z);
    gl_FragColor=vec4(max(film,vec3(0.)),depth);
    #include <colorspace_fragment>
    float grain=noise(gl_FragCoord.xy+fract(time*13.)*243.)-.5;
    gl_FragColor.rgb+=grain*(.025-.012*luma-.009*abandoned)*(immersive?.35:1.);
  }
`

function makeTarget(depthBuffer=false,alpha=false) {
  return new T.WebGLRenderTarget(1,1,{
    depthBuffer,samples:depthBuffer?4:0,
    format:alpha?T.RGBAFormat:T.RGBFormat,
    type:alpha?T.HalfFloatType:T.UnsignedInt101111Type,
    storeMultisampledColorBuffer:false,storeMultisampledDepthBuffer:false
  })
}

type World={scene:T.Scene,sun:T.DirectionalLight}
export function optics(renderer:T.WebGLRenderer, camera:T.PerspectiveCamera, current:World, future:World,
                       weather:{erosion:T.IUniform,bank:T.IUniform,waves:T.IUniform}) {
  const frame=makeTarget(true)
  // Floating-point depth keeps centimetre-scale detail on the far skyline.
  frame.depthTexture=new T.DepthTexture(1,1,T.FloatType)
  const rays=makeTarget()
  const blur=Array.from({length:5},()=>makeTarget())
  const px=new T.Vector2()
  const common={zBuffer:{value:frame.depthTexture},sunDir:{value:sunDir},
    unproject:{value:camera.projectionMatrixInverse},cameraWorld:{value:camera.matrixWorld}}
  const immersive={value:false}
  function quad(fragmentShader:string,uniforms:Record<string,T.IUniform>) {
    const material=new T.ShaderMaterial({vertexShader,fragmentShader,uniforms,depthTest:false,depthWrite:false})
    return new FullScreenQuad(material)
  }
  const shadowTex={value:current.sun.shadow.map!.depthTexture}
  const worldToSun={value:current.sun.shadow.matrix}
  const abandoned={value:0}
  const volume=quad(shafts,{...common,shadowTex,worldToSun,abandoned})
  const down={texel:{value:new T.Vector2()},frame:{value:frame.texture},first:{value:1}}
  const blurQuad=quad(downsample,down)
  const previous=new T.Matrix4(),screenSun=new T.Vector3()
  const settings={time:{value:0},motion:{value:0},exposure:{value:1.08},
    sunUV:{value:screenSun},previousView:{value:previous},delta:{value:0},
    frontZ:nose,trainLength:{value:trainLength},trainSpeed:transit.velocity,
    transit:{value:transit.field.value},abandoned}
  const reflected=reflectionView(weather.bank.value)
  const flooded=makeTarget(false,true)
  const water=quad(reconstruct+contactGLSL+shallows,{
    ...common,project:{value:camera.projectionMatrix},shadowTex,worldToSun,time:settings.time,erosion:weather.erosion,bank:weather.bank,
    waves:weather.waves,steps:{value:ripples},px:{value:px},
    ...reflected.uniforms,stationProbe:{value:future.scene.environment},dry:{value:frame.texture}
  })
  const sceneHDR={value:frame.texture}
  const film=quad(cameraFilm,{
    ...common,...settings,immersive,px:{value:px},sceneHDR,beams:{value:rays.texture},
    ...Object.fromEntries(blur.map((rt,i)=>['blur'+i,{value:rt.texture}]))
  })
  const present=makeTarget(false,true), ruins=makeTarget(false,true)
  const still=new T.Vector4(-1,0,0,0)
  const crossing=quad(timeFront,{present:{value:present.texture},ruins:{value:ruins.texture},
    erosion:weather.erosion,age:transit.age,time:settings.time})
  function renderWorld(world:World,output:T.WebGLRenderTarget|null) {
      const after=world===future
      common.sunDir.value=after?summerSun:sunDir
      shadowTex.value=world.sun.shadow.map!.depthTexture
      worldToSun.value=world.sun.shadow.matrix
      settings.transit.value=after?still:transit.field.value
      settings.abandoned.value=after?1:0
      settings.exposure.value=after?1.15:1.08
      renderer.setRenderTarget(frame)
      renderer.render(world.scene,camera)
      if(after){
        reflected.draw(renderer,world.scene,camera,settings.time.value)
        renderer.setRenderTarget(flooded)
        water.render(renderer)
      }
      renderer.setRenderTarget(rays)
      volume.render(renderer)
      const radiance=after?flooded:frame
      sceneHDR.value=radiance.texture
      let src=radiance
      for (const rt of blur) {
        down.texel.value.set(1/src.width,1/src.height)
        down.frame.value=src.texture
        down.first.value=src===radiance?1:0
        renderer.setRenderTarget(rt)
        blurQuad.render(renderer)
        src=rt
      }
      screenSun.copy(common.sunDir.value).transformDirection(camera.matrixWorldInverse)
      const depth=-screenSun.z
      screenSun.applyMatrix4(camera.projectionMatrix).multiplyScalar(.5).addScalar(.5)
      screenSun.z=depth
      renderer.setRenderTarget(output)
      film.render(renderer)
  }
  function resizeTargets(width:number,height:number){
      px.set(1/width,1/height)
      for(const rt of [frame,present,ruins,flooded])rt.setSize(width,height)
      reflected.track.setSize(Math.ceil(width*.75),Math.ceil(height*.75))
      reflected.puddle.setSize(Math.ceil(width*.54),Math.ceil(height*.54))
      rays.setSize(Math.ceil(width/2),Math.ceil(height/2))
      blur.forEach((rt,i)=>rt.setSize(Math.max(1,width>>(i+1)),Math.max(1,height>>(i+1))))
  }
  return {
    resize(w:number,h:number) {
      const scale=Math.min(1.6,window.devicePixelRatio,Math.sqrt(3500000/(w*h)))
      const width=Math.ceil(w*scale), height=Math.ceil(h*scale)
      renderer.setSize(width,height,false)
      resizeTargets(width,height)
    },
    // WebXR renders each eye at its own size, independent of the canvas.
    resizeTargets,
    immersive,
    depth:frame.depthTexture,
    async prepare(progress:(step:number)=>void){
      // Programs depend on the output colour space. Compile the HDR passes
      // against a linear target, and the two screen passes against the canvas.
      const passes=new T.Scene()
      // Match the position/UV attributes of FullScreenQuad for the program cache.
      const geometry=new T.PlaneGeometry().deleteAttribute('normal')
      for(const pass of [volume,blurQuad,water,film])passes.add(new T.Mesh(geometry,pass.material))
      renderer.setRenderTarget(frame)
      const pending=[renderer.compileAsync(current.scene,camera),renderer.compileAsync(future.scene,camera),
        renderer.compileAsync(passes,camera)]
      renderer.setRenderTarget(null)
      passes.clear()
      for(const pass of [film,crossing])passes.add(new T.Mesh(geometry,pass.material))
      await Promise.all([...pending,renderer.compileAsync(passes,camera),uploadCanvases(renderer,current.scene)])
      geometry.dispose()
      progress(1)
      renderWorld(current,present)
      await gpuReady(renderer)
      progress(2)
      renderWorld(future,ruins)
      await gpuReady(renderer)
      progress(3)
      renderer.setRenderTarget(null)
      crossing.render(renderer)
      previous.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
      await gpuReady(renderer)
    },
    draw(t:number,motion:number,output:T.WebGLRenderTarget|null=null){
      settings.delta.value=t-settings.time.value
      settings.time.value=t
      settings.motion.value=motion
      const age=transit.age.value
      if(age===0||age===1) renderWorld(age===0?current:future,output)
      else{
        renderWorld(current,present)
        renderWorld(future,ruins)
        renderer.setRenderTarget(output)
        crossing.render(renderer)
      }
      previous.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    }
  }
}
