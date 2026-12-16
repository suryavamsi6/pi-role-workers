// Live local-only Pi smoke. No generated code is passed through without validation.
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {tasks} from './tasks.mjs';
const pi=process.env.PI_BIN||'pi';
const extension=fileURLToPath(new URL('../../workers.mjs',import.meta.url));
const limits={chatCalls:5,completionTokens:1280,perCall:256,timeMs:150000};
function score(task,text){
  let fixes;
  try {fixes=JSON.parse(text.trim().replace(/^\x60{3}(?:json)?|\x60{3}$/g,''));}catch{return {failure:'invalid JSON'};}
  const dir=mkdtempSync(join(tmpdir(),'oracle-'));
  try{
    for(const [file,src] of Object.entries(task.files)){
      const expression=fixes?.[file];
      // Only these literal names, digits and numeric operators. No assignment, indexing,
      // arbitrary properties, statements, regexes, strings, source comments or imports.
      if(typeof expression!=='string'||expression.length>150||/[+]{2}|--|\/[/\*]|\*\/|=>/.test(expression)||
        !/^(?:Math\.(?:ceil|floor|max|min|round)\b|total\b|size\b|cents\b|[0-9(),+*<>?: -]|>=|<=|===|\/(?![/*]))+$/.test(expression))
        return {failure:'missing or out-of-grammar expression'};
      writeFileSync(join(dir,file),src.replace(/return .*;/,'return ('+expression+');'));
    }
    const status={fixes};
    for(const k of ['smoke','hidden']){
      writeFileSync(join(dir,'test.mjs'),task[k]);
      try{execFileSync(process.execPath,['test.mjs'],{env:{},cwd:dir,timeout:2000,stdio:'pipe'});status[k]=true;}
      catch(e){if(e.status!==1)throw e;status[k]=false;}
    }
    return status;
  } finally {rmSync(dir,{recursive:true,force:true});}
}
async function trial(task,mode){
  const home=mkdtempSync(join(tmpdir(),'pilot-')),cwd=join(home,'source'),profile=join(home,'agent');
  mkdirSync(cwd);mkdirSync(profile);
  for(const [file,src] of Object.entries(task.files))writeFileSync(join(cwd,file),src);
  const row={id:task.id,mode,requests:0,childRequests:0,input:0,output:0};
  const server=createServer(async(req,res)=>{
    try{
      let data='';for await(const chunk of req)data+=chunk;
      const body=JSON.parse(data);
      if(row.requests>=limits.chatCalls||row.output>=limits.completionTokens)throw Error('budget');
      row.requests++;
      if(body.tools?.some(t=>t.function.name==='worker_read'))row.childRequests++;
      body.max_tokens=Math.min(limits.perCall,limits.completionTokens-row.output);
      delete body.max_completion_tokens;
      body.stream_options={include_usage:true};
      const response=await fetch('http://127.0.0.1:18417/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(limits.timeMs)});
      const out=await response.text();
      if(!response.ok)throw Error('model HTTP '+response.status);
      const usage=out.split('\n').filter(l=>l.startsWith('data: {')).map(l=>JSON.parse(l.slice(6)).usage).find(Boolean);
      if(!usage)throw Error('no usage');
      row.input+=usage.prompt_tokens;row.output+=usage.completion_tokens;
      res.writeHead(200,{'content-type':'text/event-stream'});res.end(out);
    }catch(e){row.error=e.message;res.writeHead(400);res.end('budget or model failure');}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  writeFileSync(join(profile,'models.json'),JSON.stringify({providers:{localbench:{
    api:'openai-completions',apiKey:'localtest',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
    models:[{id:'qwen3-local',reasoning:false,input:['text'],contextWindow:8192,maxTokens:1024}]
  }}}));
  const prompt=task.prompt+'\n'+JSON.stringify(task.files)+'\nReturn ONLY a JSON object mapping each exact filename to a JavaScript replacement return expression string. No return keyword, semicolon or markdown. Use only existing parameters, integers, arithmetic, comparisons and Math.ceil, floor, max, min, round. Do not edit files. /no_think';
  const tools=mode==='solo'?'read':'read,pi_spawn_agent,pi_wait_agent';
  const args=['--print','--no-session','--no-extensions','--no-mcp','--no-context-files','--no-skills','--no-themes','--no-prompt-templates','--provider','localbench','--model','qwen3-local','--tools',tools,...(mode==='solo'?[]:['-e',extension]),prompt];
  const env={PATH:process.env.PATH,HOME:home,PI_OFFLINE:'1',PI_CODING_AGENT_DIR:profile,PI_SKIP_VERSION_CHECK:'1',ZERON_PI_WORKERS_MODE:'auto'};
  const start=performance.now();
  try {
    const execution=promisify(execFile)(pi,args,{cwd,env,timeout:limits.timeMs});execution.child.stdin.end();
    const {stdout}=await execution;
    row.wallMs=Math.round(performance.now()-start);
    Object.assign(row,score(task,stdout));
  }catch(e){row.error??=e.killed?'timeout':'execution failed';row.wallMs=Math.round(performance.now()-start);}
  finally{server.closeAllConnections();server.close();rmSync(home,{recursive:true,force:true});}
  return row;
}
const rows=[];
const selected=[tasks[0],tasks[2]].filter(task=>!process.env.BENCH_TASK || task.id===process.env.BENCH_TASK);
if(!selected.length) throw Error("BENCH_TASK must be page-count or cart-rules");
for(const task of selected)for(const mode of task===tasks[0]?['solo','selective']:['selective','solo']){
  const row=await trial(task,mode);
  console.error(JSON.stringify(row));rows.push(row);
  if(row.error && !row.input)break;
}
console.log(JSON.stringify({kind:'local Pi smoke; no Jev; no external API',limits,rows},null,2));
