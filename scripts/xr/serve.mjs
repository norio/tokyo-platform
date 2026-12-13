// Development server for trying WebXR on a headset over your local network.
// WebXR needs HTTPS, so this serves Vite over TLS with a local certificate
// authority, and prints the headset's diagnostics (src/xr.ts) here.
//
//   npm run xr                      # certificates in ./certs (created once)
//   XR_CERTS=/path/to/certs npm run xr   # reuse a CA your headset already trusts
//
// Install certs/ca.pem on the headset once (it's served at /__xr/ca.pem):
// on Vision Pro open that URL in Safari, then Settings > General > VPN & Device
// Management to install it, and General > About > Certificate Trust Settings
// to trust it.
import { createServer } from 'vite'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PORT=Number(process.env.PORT||5443)
const CERTS=path.resolve(process.env.XR_CERTS||'certs')

const lanAddresses=()=>Object.values(os.networkInterfaces()).flat()
  .filter(a=>a&&a.family==='IPv4'&&!a.internal).map(a=>a.address)
let host='localhost'
try { host=execFileSync('scutil',['--get','LocalHostName']).toString().trim()+'.local' } catch { /* not macOS */ }

// A local CA signs a separate server certificate: Apple's TLS stack rejects a
// single self-signed certificate that is both.
function certificate(){
  const f=n=>path.join(CERTS,n)
  if(!['ca.pem','key.pem','cert.pem'].every(n=>fs.existsSync(f(n)))){
    fs.mkdirSync(CERTS,{recursive:true})
    const san=['DNS:localhost',`DNS:${host}`,'IP:127.0.0.1',...lanAddresses().map(ip=>`IP:${ip}`)].join(',')
    console.log('Creating a local CA and a server certificate for',san)
    const ssl=(...args)=>execFileSync('openssl',args,{stdio:['ignore','ignore','inherit']})
    ssl('req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','800',
      '-keyout',f('ca-key.pem'),'-out',f('ca.pem'),'-subj','/CN=Koenji WebXR Local CA',
      '-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign')
    ssl('req','-newkey','rsa:2048','-nodes','-sha256','-keyout',f('key.pem'),'-out',f('server.csr'),'-subj','/CN='+host)
    fs.writeFileSync(f('server.ext'),['basicConstraints=critical,CA:FALSE','keyUsage=critical,digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth',`subjectAltName=${san}`].join('\n')+'\n')
    ssl('x509','-req','-in',f('server.csr'),'-CA',f('ca.pem'),'-CAkey',f('ca-key.pem'),'-CAcreateserial',
      '-days','397','-sha256','-extfile',f('server.ext'),'-out',f('cert.pem'))
  }
  return {key:fs.readFileSync(f('key.pem')),cert:Buffer.concat([fs.readFileSync(f('cert.pem')),fs.readFileSync(f('ca.pem'))])}
}

const headset={
  name:'xr-headset',
  configureServer(server){
    server.middlewares.use('/__xr/log',(req,res)=>{
      let body=''
      req.on('data',c=>{body+=c})
      req.on('end',()=>{
        console.log(new Date().toTimeString().slice(0,8),'[headset]',body)
        res.statusCode=204
        res.end()
      })
    })
    server.middlewares.use('/__xr/ca.pem',(req,res)=>{
      res.setHeader('Content-Type','application/x-x509-ca-cert')
      res.end(fs.readFileSync(path.join(CERTS,'ca.pem')))
    })
  }
}

const server=await createServer({
  plugins:[headset],
  server:{host:'0.0.0.0',port:PORT,strictPort:true,https:certificate()}
})
await server.listen()
console.log('\nOpen on the headset:')
for(const h of [host,...lanAddresses()])console.log(`  https://${h}:${PORT}/`)
console.log(`CA certificate for the headset: https://${host}:${PORT}/__xr/ca.pem\n`)
