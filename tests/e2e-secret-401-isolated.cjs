'use strict'
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),net=require('node:net'),{spawn,execFileSync}=require('node:child_process');
const ROOT='/Volumes/Time Machine/DSH-IM/imRocket';
const APP=path.join(ROOT,'dist','mac-universal','iMrocket.app');
const BIN=path.join(APP,'Contents','MacOS','iMrocketNative'), RES=path.join(APP,'Contents','Resources');
const freePort=()=>new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0; const ok=(c,m)=>{if(c){pass++;console.log('  PASS '+m)}else{fail++;console.log('  FAIL '+m)}};
(async()=>{
  const base=fs.mkdtempSync('/tmp/s401-'),ud=path.join(base,'ud'),sock=path.join(base,'c.sock');
  fs.mkdirSync(ud,{recursive:true});fs.mkdirSync(path.join(base,'ns'),{recursive:true});
  fs.writeFileSync(path.join(base,'ns','services'),'Wi-Fi\n');
  const nsBin=path.join(base,'ns-bin');execFileSync('/usr/bin/clang',['-O2',path.join(ROOT,'tests/fixtures/fake-networksetup.c'),'-o',nsBin]);
  const mixedPort=await freePort(),controllerPort=await freePort();
  fs.writeFileSync(path.join(ud,'settings.json'),JSON.stringify({mixedPort,controllerPort,sysProxyOn:false,kernel:'mihomo',mode:'rule',tun:{enable:false}}));
  fs.writeFileSync(path.join(ud,'subscriptions.json'),'[]');
  const env={...process.env,IMROCKET_USER_DATA:ud,IMROCKET_SOCKET:sock,IMROCKET_HELPER_SOCKET:path.join(base,'h.sock'),IMROCKET_NETWORKSETUP:nsBin,FAKE_NS_DIR:path.join(base,'ns'),IMROCKET_RESOURCES_DIR:RES,IMROCKET_STUDIO_BIN:path.join(APP,'Contents/Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket'),IMROCKET_WORKER_ELECTRON:path.join(APP,'Contents/Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket')};
  delete env.ELECTRON_RUN_AS_NODE;
  const c=spawn(BIN,[],{env});
  const reqS=(m,p)=>new Promise(r=>{const q=http.request({socketPath:sock,method:m,path:p},x=>{let b='';x.on('data',d=>b+=d);x.on('end',()=>r(b))});q.on('error',e=>r('ERR'+e));q.end()});
  let up=false;
  for(let i=0;i<45;i++){const r=await reqS('GET','/ping');if(r.includes('ok')){up=true;break}await sleep(500)}
  ok(up,'隔离原生壳启动就绪');
  // 故意删除 controller.secret 文件再连接，测试原生 secret() 兜底（settings.controllerSecret 已在写配置后同步）
  await reqS('POST','/on');
  await sleep(6000);
  let st=JSON.parse(await reqS('GET','/status'));
  ok(st.coreRunning===true,'开启连接后内核在运行 corePid='+st.corePid);
  const firstPid=st.corePid;
  const secFile=path.join(ud,'controller.secret');
  const s0=JSON.parse(fs.readFileSync(path.join(ud,'settings.json'),'utf8'));
  console.log('  settings.controllerSecret len =', String(s0.controllerSecret||'').length);
  if(s0.controllerSecret) fs.rmSync(secFile,{force:true});
  // 观察 40 秒：旧 bug 会在 30s 巡检时因 401 重启内核换 PID，修复后 PID 保持不变
  let restarted=false, saw401Restart=false;
  for(let i=0;i<40;i++){
    await sleep(1000);
    st=JSON.parse(await reqS('GET','/status'));
    if(st.corePid!==firstPid){restarted=true;break}
  }
  const nlog=fs.existsSync(path.join(ud,'native.log'))?fs.readFileSync(path.join(ud,'native.log'),'utf8'):'';
  saw401Restart=nlog.includes('status=401');
  ok(!restarted && !saw401Restart,'删除 controller.secret 后 40 秒内内核未因 401 重启（无重启循环） corePid='+st.corePid);
  await reqS('POST','/off');
  c.kill('SIGKILL');
  const pl=execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8'}).split('\n').filter(l=>l.includes(ud));
  for(const l of pl){try{process.kill(parseInt(l.trim()),'SIGKILL')}catch{}}
  fs.rmSync(base,{recursive:true,force:true});
  console.log('SECRET401_E2E pass='+pass+' fail='+fail);
  process.exit(fail?1:0);
})();
