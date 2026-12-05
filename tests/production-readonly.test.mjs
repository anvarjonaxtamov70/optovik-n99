import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {productionFirestoreReadOnlyRunner} from '../backend/firestore-rest.mjs';
import {productionReadOnlyEnabled,productionReaderToken,productionReadOnlyPreflight} from '../backend/production-readonly.mjs';
const env={FIREBASE_PROJECT_ID:'optovikn99',N99_DATASET:'production',N99_PRODUCTION_READONLY:'enabled',N99_FIRESTORE_CANDIDATE:'disabled',N99_PAYME_MODE:'disabled'};
const base='https://firestore.googleapis.com/v1/projects/optovikn99/databases/(default)/documents';
function mock(){
 const calls=[];
 const fetcher=async(url,options)=>{
  calls.push(url);
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer synthetic-token');
  const body=JSON.parse(options.body);
  if(url===base+':beginTransaction'){
   assert.deepEqual(body,{options:{readOnly:{}}});
   return Response.json({transaction:'synthetic'});
  }
  if(url===base+':batchGet'){
   assert.equal(body.transaction,'synthetic');
   assert.ok(body.documents.every(n=>n.startsWith('projects/optovikn99/databases/(default)/documents/')));
   return Response.json(body.documents.map(name=>({missing:name})));
  }
  assert.equal(url,base+':rollback');
  return Response.json({});
 };
 return {calls,fetcher};
}
test('production preflight defaults off; staging, payment and candidate flags cannot enable it',async()=>{
 assert.equal(productionReadOnlyEnabled(env),true);
 for(const bad of [{}, {...env,FIREBASE_PROJECT_ID:'optovik-n99-staging'}, {...env,N99_PRODUCTION_READONLY:'disabled'}, {...env,N99_PAYME_MODE:'production'}, {...env,N99_FIRESTORE_CANDIDATE:'enabled'}, {...env,N99_DATASET:'synthetic-only'},env,{...env,N99_PRODUCTION_READER_SERVICE_ACCOUNT:JSON.stringify({type:'service_account',project_id:'optovik-n99-staging',client_email:'other@example.test'})}]){
  let calls=0;
  await assert.rejects(productionReaderToken(bad,Date.now()+5000,{fetcher:async()=>{calls++;throw Error('unexpected network');}}),/production-preflight-unavailable/);
  assert.equal(calls,0);
 }
});
test('production read adapter uses fixed database and cannot commit even with override options',async()=>{
 const m=mock();
 const run=productionFirestoreReadOnlyRunner({token:'synthetic-token',deadline:Date.now()+10000,fetcher:m.fetcher});
 assert.equal(await run(tx=>tx.get('n99Settings/shop')),null);
 await assert.rejects(run(tx=>tx.set('n99Settings/shop',{}),{readOnly:false}),/read-only-transaction/);
 assert.ok(m.calls.every(url=>url.startsWith(base)));
 assert.ok(!m.calls.some(url=>url.endsWith(':commit')));
});
test('production preflight uses separate credential and reports only safe metadata',async()=>{
 const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
 const credentials={type:'service_account',project_id:'optovikn99',client_email:'n99-production-reader@optovikn99.iam.gserviceaccount.com',private_key_id:'synthetic-key',private_key:privateKey};
 const m=mock();let oauth=0;
 const fetcher=async(url,options)=>{
  if(url==='https://oauth2.googleapis.com/token'){
   oauth++;assert.equal(options.redirect,'error');
   const assertion=options.body.get('assertion');
   const claims=JSON.parse(Buffer.from(assertion.split('.')[1],'base64url').toString());
   assert.equal(claims.iss,credentials.client_email);
   assert.equal(claims.scope,'https://www.googleapis.com/auth/datastore');
   return Response.json({access_token:'synthetic-token',expires_in:3600});
  }
  return m.fetcher(url,options);
 };
 const report=await productionReadOnlyPreflight({...env,N99_PRODUCTION_READER_SERVICE_ACCOUNT:JSON.stringify(credentials)},Date.now()+15000,{fetcher});
 assert.deepEqual(report,{project:'optovikn99',readOnly:true,shopPresent:false,verifiedMarker:false,paymentEnabled:false});
 assert.equal(oauth,1);
 assert.ok(!m.calls.some(url=>url.endsWith(':commit')));
});
