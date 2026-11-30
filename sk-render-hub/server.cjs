'use strict';
const http=require('node:http'), {fork}=require('node:child_process'), crypto=require('node:crypto'), fs=require('node:fs');
const defs=[{id:'app-a',port:3001,name:'Test application A',host:process.env.APP_A_DOMAIN||''},{id:'app-b',port:3002,name:'Test application B',host:process.env.APP_B_DOMAIN||''}];
if(process.argv[2]==='worker'){
  const id=process.argv[3], port=Number(process.argv[4]);
  http.createServer((req,res)=>{
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({app:id,pid:process.pid,path:req.url,uptime:Math.floor(process.uptime())}));
  }).listen(port,'127.0.0.1');return;
}
const states=new Map(defs.map(d=>[d.id,{...d,wanted:true,child:null,logs:[],restarts:0}]));
function log(s,msg){s.logs.push(new Date().toISOString()+' '+String(msg).slice(0,500));if(s.logs.length>40)s.logs.shift();}
function start(s){if(s.child)return;s.wanted=true;const c=fork(__filename,['worker',s.id,String(s.port)],{stdio:['ignore','pipe','pipe','ipc'],env:{PATH:process.env.PATH,NODE_ENV:'production'}});s.child=c;log(s,'Started PID '+c.pid);c.stdout.on('data',x=>log(s,x));c.stderr.on('data',x=>log(s,x));c.on('error',e=>log(s,e.message));c.on('exit',(code,signal)=>{s.child=null;log(s,'Exited '+code+' '+signal);if(s.wanted){s.restarts++;setTimeout(()=>{if(s.wanted)start(s)},2000).unref();}});}
function stop(s){s.wanted=false;if(s.child)s.child.kill('SIGTERM');}
for(const s of states.values())start(s);
const admin=process.env.HUB_ADMIN_TOKEN||'';
function auth(req){const val=req.headers.authorization||'';if(!admin||!val.startsWith('Basic '))return false;const given=Buffer.from(val.slice(6),'base64').toString();const expected='admin:'+admin;const a=Buffer.from(given),b=Buffer.from(expected);return a.length===b.length&&crypto.timingSafeEqual(a,b);}
function json(res,status,obj){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(obj));}
function stats(){let memory=null;try{memory=Number(fs.readFileSync('/sys/fs/cgroup/memory.current','utf8').trim());}catch{}return {uptime:Math.floor(process.uptime()),memoryBytes:memory,hubRss:process.memoryUsage().rss,apps:[...states.values()].map(s=>({id:s.id,name:s.name,port:s.port,host:s.host,running:!!s.child,pid:s.child?.pid??null,restarts:s.restarts}))};}
function proxy(req,res,s,path){if(!s.child)return json(res,503,{error:'Application stopped'});const headers={...req.headers};delete headers.authorization;const p=http.request({hostname:'127.0.0.1',port:s.port,path,method:req.method,headers},up=>{res.writeHead(up.statusCode,up.headers);up.pipe(res)});p.on('error',()=>{if(!res.headersSent)json(res,503,{error:'Application starting or unavailable'});else res.destroy()});p.setTimeout(10000,()=>p.destroy());req.pipe(p);}
const html='<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>SK Render Hub</title><style>*{box-sizing:border-box}body{font:15px system-ui;background:#f4f2fa;color:#242337;margin:0}main{max-width:850px;margin:auto;padding:24px}h1{margin:0 0 8px}article{background:white;border:1px solid #e1ddef;padding:18px;border-radius:12px;margin:12px 0}button,a{font:inherit;color:#524397}button{background:white;border:1px solid #ddd;padding:7px 12px;border-radius:8px;margin:5px}pre{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#666}</style><main><h1>SK Render Hub</h1><small>Free instance · isolated proof of concept · no production credentials</small><article id="metrics">Loading…</article><section id="apps"></section><p><a href="/health">Health check</a> · <a href="/api/status">JSON status</a></p><small>Admin controls require the Render HUB_ADMIN_TOKEN (username admin). Changes to process state reset on deploy.</small></main><script>const el=id=>document.getElementById(id);async function refresh(){try{const r=await fetch("/api/status",{cache:"no-store"}),s=await r.json();el("metrics").textContent="Uptime: "+s.uptime+"s | Container memory: "+(s.memoryBytes===null?"unavailable":Math.round(s.memoryBytes/1048576)+" MB")+" | Hub RSS: "+Math.round(s.hubRss/1048576)+" MB";el("apps").replaceChildren();for(const a of s.apps){const card=document.createElement("article"),h=document.createElement("h3"),p=document.createElement("p"),link=document.createElement("a");h.textContent=a.name;p.textContent=(a.running?"Running":"Stopped")+" · port "+a.port+" · PID "+(a.pid||"-")+" · Restarts "+a.restarts;link.href="/apps/"+a.id+"/";link.textContent="Open test app";card.append(h,p,link);for(const op of ["start","stop","restart","logs"]){const b=document.createElement("button");b.textContent=op;b.onclick=async()=>{const r=await fetch("/admin/"+a.id+"/"+op,{method:op==="logs"?"GET":"POST"});const t=await r.text();alert(t);refresh()};card.append(b)}el("apps").append(card)}}catch(e){el("metrics").textContent="Status unavailable"}}refresh();setInterval(refresh,10000)</script></html>';
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost'),path=url.pathname,host=(req.headers.host||'').split(':')[0].toLowerCase();
  res.setHeader('x-content-type-options','nosniff');res.setHeader('referrer-policy','no-referrer');
  if(path==='/health')return json(res,200,{ok:true});
  const match=[...states.values()].find(s=>s.host&&s.host.toLowerCase()===host);
  if(match)return proxy(req,res,match,req.url);
  if(path==='/api/status')return json(res,200,stats());
  const a=path.match(/^\/apps\/(app-[ab])(?:\/(.*))?$/);
  if(a)return proxy(req,res,states.get(a[1]),'/'+(a[2]||'')+url.search);
  const m=path.match(/^\/admin\/(app-[ab])\/(start|stop|restart|logs)$/);
  if(m){if(!auth(req)){res.setHeader('www-authenticate','Basic realm="SK Render Hub"');return json(res,401,{error:'Admin authentication required'});}
    const s=states.get(m[1]),op=m[2];if(op==='logs'&&req.method==='GET')return json(res,200,{logs:s.logs});
    if(req.method!=='POST'||op==='logs')return json(res,405,{error:'Method not allowed'});
    if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return json(res,403,{error:'Cross-origin request denied'});
    if(op==='start')start(s);if(op==='stop')stop(s);if(op==='restart'){if(s.child){s.wanted=true;s.child.kill('SIGTERM');}else start(s);}return json(res,200,{ok:true,action:op});
  }
  if(path==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});return res.end(html);}
  return json(res,404,{error:'Not found'});
});
server.listen(Number(process.env.PORT||10000),'0.0.0.0',()=>console.log('SK Render Hub ready'));
for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{for(const s of states.values())stop(s);server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),3000).unref();});
