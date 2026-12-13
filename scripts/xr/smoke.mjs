// Smoke test for WebXR mode with a fake headset (scripts/xr/fake-xr.js):
// enter VR, teleport with the right hand, switch years with the left, and
// write both eyes to previews/xr-*.jpg.  `node scripts/xr/smoke.mjs`
// Options as env vars: SHOTS=50,90,400 FRAMES=420 HANDS=10 RIGHT=60 LEFT=100
// GAZE=40 (look + pinch at that frame), QUERY='?year=2126&xrhands=0',
// PLANAR=1 (planar water reflections instead of SSR, in 2126)
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const env=(k,d)=>process.env[k]??d
const cfg={
  hands:Number(env('HANDS',10)),rightPinch:Number(env('RIGHT',60)),leftPinch:Number(env('LEFT',100)),
  shots:env('SHOTS','50,90,400').split(',').map(Number),
  gaze:process.env.GAZE?Number(process.env.GAZE):null
}
const frames=Number(env('FRAMES',Math.max(...cfg.shots)+20))
// Accept the page's diagnostics (they're also printed from the console).
const quiet={name:'xr-log',configureServer(s){s.middlewares.use('/__xr/log',(req,res)=>{res.statusCode=204;res.end()})}}
const server=await createServer({plugins:[quiet],server:{host:'127.0.0.1',port:5390,strictPort:true},logLevel:'warn'})
await server.listen()
const errors=[], logs=[]
let browser
try {
  await mkdir('previews',{recursive:true})
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-gpu','--autoplay-policy=no-user-gesture-required']})
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.on('pageerror',e=>errors.push(String(e)))
  page.on('console',m=>{
    if(m.type()==='error')errors.push(m.text())
    if(m.text().startsWith('[xr]')){logs.push(m.text());console.log(m.text())}
  })
  await page.addInitScript(`window.__fakeXRConfig=${JSON.stringify(cfg)};`+await readFile(new URL('./fake-xr.js',import.meta.url),'utf8'))
  await page.goto('http://127.0.0.1:5390/'+env('QUERY',''))
  await page.locator('body.ready').waitFor({timeout:90000})
  if(process.env.PLANAR)await page.click('#planar')
  await page.locator('#xrEnter:not([disabled])').waitFor({timeout:10000})
  await page.screenshot({path:'previews/xr-desktop-before.jpg',quality:85})
  await page.click('#xrEnter')
  await page.waitForFunction(n=>window.__fakeXR.frames>=n,frames,{timeout:240000,polling:500})
  const state=await page.evaluate(()=>({frames:window.__fakeXR.frames,errors:window.__fakeXR.errors,shots:window.__fakeXR.shots}))
  for(const [n,url] of Object.entries(state.shots)){
    await writeFile(`previews/xr-eyes-${n}.jpg`,Buffer.from(url.split(',')[1],'base64'))
    console.log('wrote previews/xr-eyes-'+n+'.jpg')
  }
  await page.evaluate(()=>window.__fakeXR.session.end())
  await page.waitForTimeout(1500)
  await page.screenshot({path:'previews/xr-desktop-after.jpg',quality:85})
  console.log('frames',state.frames,'immersive after exit:',await page.evaluate(()=>document.body.classList.contains('immersive')))
  if(state.errors.length)console.log('frame errors:',state.errors)
} finally {
  await browser?.close()
  await server.close()
}
console.log(errors.length?'page errors:\n'+errors.join('\n'):'no page errors')
console.log(logs.some(l=>l.includes('teleport'))?'teleport: yes':'teleport: NO',
  logs.some(l=>l.includes('switch years'))?'| switch years: yes':'| switch years: NO')
