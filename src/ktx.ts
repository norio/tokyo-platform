import * as T from 'three'
import { StartupError } from './ui'
import { profile } from './quality'
import { ZSTDDecoder } from 'three/addons/libs/zstddec.module.js'
import {
  read, KHR_SUPERCOMPRESSION_ZSTD, VK_FORMAT_BC5_UNORM_BLOCK,
  VK_FORMAT_BC6H_UFLOAT_BLOCK, VK_FORMAT_BC7_SRGB_BLOCK
} from 'ktx-parse'

// Native desktop blocks. Zstd only removes transport compression. There is
// no RGBA staging image, Basis transcoder or runtime mip generation.
const decoder=new ZSTDDecoder()
const formats=new Map<number,T.CompressedPixelFormat>([
  [VK_FORMAT_BC5_UNORM_BLOCK,T.RED_GREEN_RGTC2_Format],
  [VK_FORMAT_BC6H_UFLOAT_BLOCK,T.RGB_BPTC_UNSIGNED_Format],
  [VK_FORMAT_BC7_SRGB_BLOCK,T.RGBA_BPTC_Format]
])

export function checkTextureSupport(renderer:T.WebGLRenderer){
  for(const ext of ['EXT_texture_compression_bptc','EXT_texture_compression_rgtc']){
    if(!renderer.extensions.has(ext))throw new StartupError('compression',ext)
  }
}

export async function readTexture(name:string){
  const url=import.meta.env.BASE_URL+'textures/'+name+'.ktx2'
  const [bytes]=await Promise.all([
    fetch(url).then(r=>{if(!r.ok)throw Error('読込エラー '+url);return r.arrayBuffer()}),
    decoder.init()
  ])
  const file=read(new Uint8Array(bytes))
  const {pixelWidth:w,pixelHeight:h,vkFormat}=file
  const format=formats.get(vkFormat)
  if(!format||file.supercompressionScheme!==KHR_SUPERCOMPRESSION_ZSTD)
    throw Error('未対応のKTX2形式 '+name)
  const hdr=vkFormat===VK_FORMAT_BC6H_UFLOAT_BLOCK
  const levels=file.levels.map(({levelData,uncompressedByteLength},i)=>{
    const width=Math.max(1,w>>i),height=Math.max(1,h>>i)
    const size=16*Math.ceil(width/4)*Math.ceil(height/4)
    if(uncompressedByteLength!==size)throw Error('KTX2ブロック数エラー '+name)
    const data=decoder.decode(levelData,size)
    if(data.length!==size)throw Error('KTX2展開エラー '+name)
    return {data,width,height}
  })
  const map=new T.CompressedTexture(levels,w,h,format)
  map.name=name
  map.colorSpace=hdr?T.LinearSRGBColorSpace:vkFormat===VK_FORMAT_BC7_SRGB_BLOCK?T.SRGBColorSpace:T.NoColorSpace
  map.wrapS=T.RepeatWrapping
  if(hdr)map.minFilter=T.LinearFilter
  else{
    map.wrapT=T.RepeatWrapping
    map.anisotropy=profile.anisotropy
  }
  map.needsUpdate=true
  return map
}
