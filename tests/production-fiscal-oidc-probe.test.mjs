import test from 'node:test';
import assert from 'node:assert/strict';
import {probe,probeRef} from '../scripts/production-fiscal-oidc-probe.mjs';
const sha='a'.repeat(40),now=1700000000000,repo='anvarjonaxtamov70/optovik-n99';
const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:repo,GITHUB_EVENT_NAME:'push',GITHUB_REF:probeRef,GITHUB_ACTOR_ID:'274799966',GITHUB_SHA:sha,N99_FISCAL_ACTIONS_ENABLED:'disabled',N99_FISCAL_GOVERNANCE:'single-owner-v2',N99_FISCAL_PROJECT_NUMBER:'220211635407'};
const aud='https://iam.googleapis.com/projects/220211635407/locations/global/workloadIdentityPools/n99-fiscal-reader/providers/github';
const claims={aud,iss:'https://token.actions.githubusercontent.com',repository:repo,repository_id:'1445511995',repository_owner_id:'274799966',event_name:'push',ref_type:'tag',runner_environment:'github-hosted',sha,workflow_sha:sha,workflow_ref:repo+'/.github/workflows/fiscal-operator.yml@'+probeRef,run_id:'1',run_attempt:'1',iat:now/1000,nbf:now/1000,exp:now/1000+300,environment:'n99-fiscal-readback',actor_id:'274799966',ref:probeRef,sub:'repo:anvarjonaxtamov70@274799966/optovik-n99@1445511995:environment:n99-fiscal-readback'};
const token=c=>'header.'+Buffer.from(JSON.stringify(c)).toString('base64url')+'.signature';
function fixture(overrides={}){
 const calls=[],reports=[];
 return {calls,reports,args:{env,head:sha,clock:()=>now,identity:async a=>{assert.equal(a,aud);return token(claims);},fetcher:async(u,o)=>{calls.push(u);assert.equal(u,'https://sts.googleapis.com/v1/token');assert.equal(o.body.get('audience'),'//'+aud.split('//')[1]);return {ok:true,json:async()=>({access_token:'private-token',token_type:'Bearer',expires_in:3600})};},report:s=>reports.push(s),...overrides}};
}
test('probe only exchanges Reader STS and never reports tokens',async()=>{const f=fixture();await probe(f.args);assert.equal(f.calls.length,1);assert.equal(f.reports.length,3);assert.ok(!f.reports.join().includes('private-token'));});
test('disabled-only reserved tag and exact owner',async()=>{for(const bad of [{N99_FISCAL_ACTIONS_ENABLED:'enabled'},{GITHUB_REF:'refs/tags/n99-fiscal-execute-'+'0'.repeat(64)},{GITHUB_ACTOR_ID:'1'}]){const f=fixture({env:{...env,...bad},identity:async()=>assert.fail('no token')});await assert.rejects(probe(f.args));assert.equal(f.calls.length,0);}});
test('claim mismatch stops before exchange',async()=>{const f=fixture({identity:async()=>token({...claims,sha:'b'.repeat(40)})});await assert.rejects(probe(f.args));assert.equal(f.calls.length,0);});
test('denied STS cannot report success',async()=>{const f=fixture({fetcher:async()=>({ok:false})});await assert.rejects(probe(f.args));assert.equal(f.reports.length,1);});
