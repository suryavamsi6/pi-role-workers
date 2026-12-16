// Integration benchmark only. Real Pi processes + scripted local chat and classifier responses.
// No model-generated code runs. The oracle runs only checked-in source and test fixtures.
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join,dirname,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {tasks} from './tasks.mjs';

const pi=process.env.PI_BIN||'pi';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const workspace=mkdtempSync(join(tmpdir(),'role-replay-'));
const runs=Number(process.env.REPEATS||3);
assert.ok(Number.isInteger(runs)&&runs>=1&&runs<=30);
const modes=['solo','selective','selective+mock-judge'];
const limits={chatCalls:8,judgments:2,timeMs:30000};
const env={PATH:process.env.PATH,HOME:workspace,PI_CODING_AGENT_DIR:join(workspace,'profile'),
  PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1',ZERON_PI_WORKERS_MODE:'auto'};
mkdirSync(env.PI_CODING_AGENT_DIR);
const version=execFileSync(pi,['--version'],{env,encoding:'utf8',cwd:workspace}).trim();
// Fetch no keys or provider configs: only loopback model and in-process classifier stub.
const extension=join(workspace,'wrapper.mjs');
writeFileSync(extension,`
import entry from ${JSON.stringify(pathToFileURL(join(root,'workers.mjs')).href)};
const registry={
  findOfType:(type,provider,id)=>({type,provider,id}),
  classify:async (model,input)=>{
    const response=await fetch(process.env.BENCH_URL+'/decision',{method:'POST',body:JSON.stringify(input)});
    return response.json();
  }
};
export default pi=>entry(new Proxy(pi,{get(target,name){
  if(name!=='registerTool')return target[name];
  return tool=>pi.registerTool({...tool,execute:(...args)=>{
    const ctx=args.at(-1);
    args[args.length-1]=new Proxy(ctx,{get:(obj,key)=>key==='modelRegistry'?registry:obj[key]});
    return tool.execute(...args);
  }});
}}));
`);
function writeFiles(dir,files) {
  for(const [name,src] of Object.entries(files)){
    assert.ok(resolve(dir,name).startsWith(dir+sep));
    mkdirSync(dirname(join(dir,name)),{recursive:true}); writeFileSync(join(dir,name),src);
  }
}
function oracle(files,test) {
  const dir=mkdtempSync(join(workspace,'oracle-'));
  writeFiles(dir,{...files,'test.mjs':test});
  try { execFileSync(process.execPath,['test.mjs'],{cwd:dir,env,stdio:'pipe',timeout:3000});return true; }
  catch(e) { if(e.status!==1 || !/AssertionError/.test(String(e.stderr)))throw e;return false; }
}
function stream(res,calls,content) {
  const chunk=(delta,finish_reason=null)=>'data: '+JSON.stringify({
    id:'local',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]
  })+'\n\n';
  const delta=calls.length?{tool_calls:calls.map(([name,args],index)=>({index,id:'call_'+index,type:'function',function:{name,arguments:JSON.stringify(args)}}))}:{content};
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.end(chunk({role:'assistant',...delta})+chunk({},calls.length?'tool_calls':'stop')+'data: [DONE]\n\n');
}
async function trial(task,mode,repeat) {
  const dir=mkdtempSync(join(workspace,'source-'));
  writeFiles(dir,task.files);
  const roles=mode==='solo'||task.kind==='sequential'?[]:task.kind==='parallel'?['Explorer','Reviewer']:['Reviewer'];
  const judge=mode===modes[2];
  const row={id:task.id,mode,repeat,roles,chatCalls:0,judgments:0,chatRequestBytes:0,judgeRequestBytes:0};
  const files=Object.keys(task.files);
  let error;
  const server=createServer(async(req,res)=>{
    try {
      let data='';for await(const chunk of req)data+=chunk;
      const body=JSON.parse(data);
      if(req.url==='/decision') {
        assert.ok(++row.judgments<=limits.judgments);
        row.judgeRequestBytes+=Buffer.byteLength(data);
        assert.ok(roles.includes(body.state.role));
        res.end(JSON.stringify({stopReason:'stop',answers:{supported:{type:'bool',probability:body.state.role==='Reviewer'?0.1:0.95}}}));return;
      }
      assert.ok(++row.chatCalls<=limits.chatCalls);
      row.chatRequestBytes+=Buffer.byteLength(data);
      const {messages,tools}=body;
      const isChild=tools.some(t=>t.function.name==='worker_read');
      const results=messages.filter(m=>m.role==='tool');
      if(isChild){
        const assignment=JSON.stringify(messages.find(m=>m.role==='user').content);
        const role=roles.find(r=>assignment.includes('inspect-'+r));
        assert.ok(role);
        const file=files[roles.indexOf(role)%files.length];
        if(!results.length)return stream(res,[['worker_read',{path:file}]]);
        assert.ok(JSON.stringify(results).includes(task.files[file].trim().split('\n')[0].slice(0,8)));
        return stream(res,[],file+':1 Check the behavior against the requested change. The test is proposed, not executed.');
      }
      if(!results.length) {
        if(roles.length)return stream(res,roles.map((role,i)=>['pi_spawn_agent',{role,task:'inspect-'+role+' '+files[i%files.length]+': '+task.prompt,background:false}]));
        return stream(res,[['read',{path:files[0]}]]);
      }
      if(roles.length)for(const role of roles) {
        const report=results.map(m=>JSON.parse(m.content)).find(r=>r.role===role);
        assert.equal(report?.status,'done',JSON.stringify(results).slice(0,500));
        if(judge)assert.equal(report.judge?.verdict,role==="Reviewer"?"review":"supported",JSON.stringify(report));
        else assert.equal(report.judge,undefined);
      }
      return stream(res,[],'replay-ready');
    } catch(e){error??=e;stream(res,[],'failure');}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  writeFiles(env.PI_CODING_AGENT_DIR,{
    'models.json':JSON.stringify({providers:{bench:{api:'openai-completions',baseUrl:url+'/v1',apiKey:'fixture',models:[{id:'fixture'}]}}}),
    'zeron-pi-workers.json':JSON.stringify({roles:{},...(judge?{judge:{provider:'typesafe',model:'jev-latest',shareReport:true}}:{})})
  });
  try {
    const start=performance.now();
    const execution=promisify(execFile)(pi,['--print','--no-session','--no-extensions','--no-mcp','--no-skills','--no-context-files','--no-themes','--no-prompt-templates','--tools',mode==='solo'?'read':'read,pi_spawn_agent','--provider','bench','--model','fixture',...(mode==='solo'?[]:['-e',extension]),task.prompt],
      {cwd:dir,env:{...env,BENCH_URL:url},timeout:limits.timeMs});
    execution.child.stdin.end(); const {stdout}=await execution;
    row.wallMs=Math.round(performance.now()-start);
    if(error)throw error;
    assert.match(stdout,/replay-ready/);
    assert.equal(row.judgments,judge?roles.length:0);
    assert.equal(row.chatCalls,2+2*roles.length);
  } finally {server.closeAllConnections();server.close();}
  // Both hand-authored candidate controls are evaluated only in separate oracle directories.
  // They never depend on the chat or judge output and cannot measure model ability.
  for(const candidate of ['reference','decoy']){
    const files={...task.files,...task[candidate]};
    const smoke=oracle(files,task.smoke),hidden=oracle(files,task.hidden);
    assert.ok(smoke);assert.equal(hidden,candidate==='reference');
    row[candidate]={smoke,hidden};
  }
  return row;
}
const rows=[];
const median=xs=>{const s=xs.slice().sort((a,b)=>a-b);return (s[(s.length-1)>>1]+s[s.length>>1])/2;};
try {
  for(let r=0;r<runs;r++)for(const [i,t] of [...tasks].reverse().entries())for(let k=0;k<modes.length;k++){
    const mode=modes[(i+r+k)%modes.length];
    rows.push(await trial(t,mode,r+1));
  }
  const summaries=modes.map(mode=>{
    const rs=rows.filter(r=>r.mode===mode);
    const sum=k=>rs.reduce((s,r)=>s+r[k],0);
    return {mode,trials:rs.length,medianMs:median(rs.map(r=>r.wallMs)),chatCalls:sum('chatCalls'),judgments:sum('judgments'),chatRequestBytes:sum('chatRequestBytes'),judgeRequestBytes:sum('judgeRequestBytes'),externalProviderCostUSD:0};
  });
  console.log(JSON.stringify({kind:'scripted integration replay; NOT model quality',version,node:process.version,limits,summaries,rows},null,2));
} finally {rmSync(workspace,{recursive:true,force:true});}
