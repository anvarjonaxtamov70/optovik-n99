// Reserved read-only diagnostic: GitHub OIDC and Google STS only. No impersonation, database or control journal.
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {fiscalGitHubRun,fiscalWifEndpoint,fiscalRepo} from '../backend/production-fiscal-cloud-policy.mjs';
import {requestGitHubFiscalIdentity} from '../backend/production-fiscal-cloud-runtime.mjs';
export const probeRef='refs/tags/n99-fiscal-readback-'+'0'.repeat(64);
const need=(v)=>{if(!v)throw Error('fiscal-oidc-probe-stop');};
export async function probe({env,head,identity,fetcher=fetch,clock=Date.now,report=()=>{}}){
 const commit=env.GITHUB_SHA;
 need(env.GITHUB_ACTIONS==='true'&&env.GITHUB_REPOSITORY===fiscalRepo&&env.GITHUB_EVENT_NAME==='push'&&
 env.GITHUB_REF===probeRef&&env.GITHUB_ACTOR_ID==='274799966'&&/^[a-f0-9]{40}$/.test(commit??'')&&head===commit&&
 env.N99_FISCAL_ACTIONS_ENABLED==='disabled'&&env.N99_FISCAL_GOVERNANCE==='single-owner-v2'&&env.N99_FISCAL_PROJECT_NUMBER==='220211635407');
 const {audience,oidcAudience}=fiscalWifEndpoint('reader',env.N99_FISCAL_PROJECT_NUMBER);
 const jwt=await identity(oidcAudience);
 need(typeof jwt==='string'&&jwt.length<=8192&&/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt));
 const claims=JSON.parse(Buffer.from(jwt.split('.')[1],'base64url'));
 const run=fiscalGitHubRun(claims,{commit,audience:oidcAudience,now:Math.floor(clock()/1000),executeActorId:'274799966',readbackActorId:'274799966',governance:'single-owner-v2'});
 need(run?.mode==='readback'&&run.intentSha256==='0'.repeat(64));
 report('PASS: LIVE GITHUB OIDC CLAIMS (issuer verified by STS below)');
 const res=await fetcher('https://sts.googleapis.com/v1/token',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
  headers:{'Content-Type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams({audience,grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',
   requested_token_type:'urn:ietf:params:oauth:token-type:access_token',
   subject_token_type:'urn:ietf:params:oauth:token-type:jwt',
   scope:'https://www.googleapis.com/auth/cloud-platform',subject_token:jwt})
 });
 need(res.ok);
 const data=await res.json();
 need(typeof data.access_token==='string'&&data.access_token.length>0&&data.token_type==='Bearer'&&
 Number.isSafeInteger(data.expires_in)&&data.expires_in>0&&data.expires_in<=3600);
 report('PASS: GOOGLE STS READER FEDERATION');
 report('NO SERVICE ACCOUNT IMPERSONATION OR FIRESTORE CALLS');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  await probe({env:process.env,head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
   identity:requestGitHubFiscalIdentity,report:console.log});
 }catch{console.error('FISCAL OIDC PROBE STOP — no credential or response body logged');process.exitCode=1;}
}
