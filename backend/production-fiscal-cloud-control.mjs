// The control Worker stores ciphertext and journal metadata. It has no Google credentials.
import {Buffer} from 'node:buffer';
import {createHash, timingSafeEqual} from 'node:crypto';
import {verifyCleanupReceipt} from './final-fiscal-window.mjs';
import {fiscalClaimLimit, fiscalGitHubRun, fiscalPacketLimit, githubIssuer, hex} from './production-fiscal-cloud-policy.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};
const reply = (status, value) => value === undefined ? new Response(null, {status, headers}) : Response.json(value, {status, headers});
const binary = (body, extra) => new Response(body, {headers:{...headers, 'Content-Type':'application/octet-stream', ...extra}});
const chunkSize = 1024 * 1024;
const methods = {stage:'POST', revoke:'POST', lease:'GET', packet:'GET', claim:'POST', original:'GET', outcome:'POST', result:'GET', minting:'POST', issued:'POST', cleanup:'POST', readpermit:'POST', observed:'POST', close:'POST', status:'GET', abortseal:'POST', abortstatus:'GET', abortready:'GET'};
const windowActions = ['minting','issued','status','cleanup','readpermit','observed','close'];
const adminActions = ['stage','revoke','packet','original','result','status','cleanup','close','abortseal','abortstatus','abortready'];
const executeActions = ['lease','packet','claim','outcome','minting','issued'];
const readbackActions = ['packet','original','result','readpermit','observed'];
const outcomes = ['COMMIT_VERIFIED','STOPPED_BEFORE_WRITE','NO_COMMIT_OBSERVED','CONFLICT','INDETERMINATE'];

function target(request) {
 const url = new URL(request.url);
 const match = /^\/([a-z]+)\/([a-f0-9]{64})$/.exec(url.pathname);
 if (url.search || !match || !Object.hasOwn(methods, match[1]) || methods[match[1]] !== request.method) return null;
 return {action:match[1], intent:match[2]};
}

async function readBytes(request, limit) {
 const parts = [];
 const reader = request.body?.getReader();
 if (!reader) throw Error('fiscal-request-body');
 let size = 0;
 try {
  for (;;) {
   const {done, value} = await reader.read();
   if (done) break;
   size += value.byteLength;
   if (size > limit) throw Error('fiscal-request-size');
   parts.push(value);
  }
 } finally {
  if (size > limit) await reader.cancel();
  reader.releaseLock();
 }
 if (!size) throw Error('fiscal-request-body');
 return Buffer.concat(parts, size);
}

export function createFiscalCloudWorker({fetcher = fetch, clock = Date.now} = {}) {
 let jwks, refreshAt = 0;
 async function authenticate(token, env, audience) {
  if (token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
  const [protectedHeader, payload, signature] = token.split('.');
  const h = JSON.parse(Buffer.from(protectedHeader, 'base64url'));
  if (h?.alg !== 'RS256' || typeof h.kid !== 'string' || !h.kid || h.kid.length > 160 || h.crit !== undefined) return null;
  const run = fiscalGitHubRun(JSON.parse(Buffer.from(payload, 'base64url')), {
   commit:env.N99_FISCAL_REVIEWED_COMMIT, audience, now:Math.floor(clock() / 1000),
   executeActorId:env.N99_FISCAL_EXECUTE_ACTOR_ID, readbackActorId:env.N99_FISCAL_READBACK_ACTOR_ID, governance:env.N99_FISCAL_GOVERNANCE,
  });
  if (!run) return null;
  if (clock() >= refreshAt) {
   const response = await fetcher(githubIssuer + '/.well-known/jwks', {redirect:'error', signal:AbortSignal.timeout(5000)});
   if (!response.ok) return null;
   const {keys} = await response.json();
   if (!Array.isArray(keys) || keys.length > 32) return null;
   jwks = keys;
   refreshAt = clock() + 300000;
  }
  const jwk = jwks.find(key => key.kid === h.kid && key.kty === 'RSA' && (key.alg === undefined || key.alg === 'RS256'));
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, {name:'RSASSA-PKCS1-v1_5', hash:'SHA-256'}, false, ['verify']);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, Buffer.from(signature, 'base64url'), Buffer.from(protectedHeader + '.' + payload));
  return valid ? run : null;
 }
 return {async fetch(request, env) {
  const route = target(request), {origin, protocol} = new URL(request.url);
  if (!route || protocol !== 'https:' || origin !== env.N99_FISCAL_CONTROL_ORIGIN) return reply(404);
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return reply(401);
  const token = auth.slice(7), adminToken = env.N99_FISCAL_CONTROL_ADMIN_TOKEN;
  let actor = 'admin', run = '';
  if (!(hex(adminToken, 64) && hex(token, 64) && timingSafeEqual(Buffer.from(adminToken), Buffer.from(token)))) {
   let identity;
   try {identity = await authenticate(token, env, origin);} catch {return reply(401);}
   if (!identity || identity.intentSha256 !== route.intent) return reply(403);
   ({mode:actor, run} = identity);
  }
  const actions = actor === 'admin' ? adminActions : actor === 'execute' ? executeActions : readbackActions;
  if (!actions.includes(route.action)) return reply(403);
  if (actor === 'execute' && route.action !== 'outcome' && env.N99_FISCAL_EXECUTION_ENABLED !== 'enabled') return reply(403);
  const forwarded = new Headers({'N99-Actor':actor, 'N99-Run':run});
  for (const name of ['N99-Fiscal-Meta','N99-Claim-Sha256']) {
   if (request.headers.has(name)) forwarded.set(name, request.headers.get(name));
  }
  const journal = env.FISCAL_JOURNAL.get(env.FISCAL_JOURNAL.idFromName('optovikn99-fiscal-v1'));
  return journal.fetch(new Request(request, {headers:forwarded}));
 }};
}

export class FiscalCloudJournal {
 constructor(state, env) {
  this.storage = state.storage;
  this.sql = state.storage.sql;
  this.env = env;
  this.sql.exec(`
   CREATE TABLE IF NOT EXISTS packets (intent TEXT PRIMARY KEY, meta TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS packet_chunks (intent TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (intent, part));
   CREATE TABLE IF NOT EXISTS attempts (
    batch TEXT NOT NULL, operation TEXT NOT NULL, intent TEXT NOT NULL UNIQUE, run TEXT NOT NULL,
    sha256 TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (batch, operation)
   );
   CREATE TABLE IF NOT EXISTS final_windows (
    intent TEXT PRIMARY KEY, run TEXT NOT NULL, mint TEXT NOT NULL DEFAULT 'NONE',
    writerExpiry INTEGER, revokedAt INTEGER, cleanup TEXT, readRun TEXT, readStatus TEXT, closed INTEGER NOT NULL DEFAULT 0);
   CREATE UNIQUE INDEX IF NOT EXISTS one_held_window ON final_windows(closed) WHERE closed=0;
   CREATE TABLE IF NOT EXISTS outcomes (intent TEXT PRIMARY KEY, record TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS aborted_final_windows (windowId TEXT PRIMARY KEY, batchId TEXT NOT NULL UNIQUE, commitSha TEXT NOT NULL, sealedAt INTEGER NOT NULL);
  `);
 }

 async windowAction(request, {action, intent, run, meta, current, one}) {
  // Consume request bytes first. Every state check and update below then executes
  // synchronously in the same Durable Object, including after a restart.
  const body = ['issued','cleanup','observed'].includes(action) ? JSON.parse(await readBytes(request, 8192)) : null;
  const row = one('SELECT * FROM final_windows WHERE intent=?', intent);
  if (!meta.windowId || !row) return reply(409);
  const revoked = one('SELECT revoked FROM packets WHERE intent=?', intent).revoked === 1;
  const disabled = this.env.N99_FISCAL_EXECUTION_ENABLED === 'disabled';
  const update = (statement, ...values) => {
   this.sql.exec(statement, ...values, intent);
   return reply(201);
  };
  if (action === 'status') return reply(200, {intentSha256:intent, batchId:meta.batchId, windowId:meta.windowId,
   maintenance:row.closed ? 'RELEASE_PERMITTED' : 'HELD', mint:row.mint, writerExpiresAt:row.writerExpiry,
   cleanupVerified:!!row.cleanup, readback:row.readStatus, revoked, executionDisabled:disabled, automaticRetryAllowed:false});
  if (row.closed) return reply(409);
  if (action === 'minting') {
   if (row.mint !== 'NONE' || !current()?.active || row.run !== run) return reply(409);
   return update("UPDATE final_windows SET mint='PENDING' WHERE intent=?");
  }
  if (action === 'issued') {
   if (row.mint !== 'PENDING' || row.run !== run || !Number.isSafeInteger(body?.expiresAt) ||
       body.expiresAt <= Date.now() || body.expiresAt > Date.now() + 75000) return reply(409);
   return update("UPDATE final_windows SET mint='ISSUED', writerExpiry=? WHERE intent=?", body.expiresAt);
  }
  if (!revoked || !disabled || row.mint !== 'ISSUED' || row.writerExpiry > Date.now()) return reply(409);
  if (action === 'cleanup') {
   if (row.cleanup || !row.revokedAt || body?.verifiedAt < row.revokedAt) return reply(409);
   verifyCleanupReceipt(body, {intentSha256:intent, batchId:meta.batchId, windowId:meta.windowId,
    writerExpiresAt:row.writerExpiry, now:Date.now()});
   return update('UPDATE final_windows SET cleanup=? WHERE intent=?', JSON.stringify(body));
  }
  if (!row.cleanup) return reply(409);
  if (action === 'readpermit') return update('UPDATE final_windows SET readRun=?,readStatus=NULL WHERE intent=?', run);
  if (action === 'observed') {
   const claim = one('SELECT sha256 FROM attempts WHERE intent=?', intent);
   if (row.readRun !== run || row.readStatus || claim?.sha256 !== body?.claimSha256 ||
       !['COMMIT_VERIFIED','INDETERMINATE','CONFLICT','NO_COMMIT_OBSERVED'].includes(body?.status)) return reply(409);
   return update('UPDATE final_windows SET readStatus=? WHERE intent=?', body.status);
  }
  if (action === 'close' && row.readStatus === 'COMMIT_VERIFIED') return update('UPDATE final_windows SET closed=1 WHERE intent=?');
  return reply(409);
 }

 async fetch(request) {
  const {action, intent} = target(request) ?? {};
  const actor = request.headers.get('N99-Actor');
  const run = request.headers.get('N99-Run');
  const one = (sql, ...values) => this.sql.exec(sql, ...values).toArray()[0];
  const current = () => {
   const packet = one('SELECT meta, revoked FROM packets WHERE intent = ?', intent);
   if (!packet) return null;
   const meta = JSON.parse(packet.meta);
   if((meta.governance??'independent')!==(this.env.N99_FISCAL_GOVERNANCE??'independent'))return null;
   return {meta, active:packet.revoked === 0 && meta.expiresAt > Date.now() && meta.commit === this.env.N99_FISCAL_REVIEWED_COMMIT};
  };
  try {
   // The abort seal is a permanent negative admission record, not a release receipt.
   // The 64-hex route key is batchId || windowId, NOT an execution intent.
   if (['abortseal','abortstatus','abortready'].includes(action)) {
    if (actor !== 'admin' || this.env.N99_FISCAL_GOVERNANCE !== 'single-owner-v2') return reply(403);
    const batchId=intent.slice(0,32), windowId=intent.slice(32);
    const receipt = row => ({format:'n99-abort-seal-v1',project:'optovikn99',batchId:row.batchId,windowId:row.windowId,
     commit:row.commitSha,sealedAt:row.sealedAt,state:'SEALED_NEVER_STAGED',
     executionDisabled:this.env.N99_FISCAL_EXECUTION_ENABLED==='disabled',releasePermitted:false});
    const exact = () => one('SELECT * FROM aborted_final_windows WHERE batchId=? AND windowId=?',batchId,windowId);
    if (action === 'abortstatus') {
     const row=exact();return row?reply(200,receipt(row)):reply(404);
    }
    if (action === 'abortready') {
     const row=exact(),observedAt=Date.now();
     if(!row||row.commitSha!==this.env.N99_FISCAL_REVIEWED_COMMIT||this.env.N99_FISCAL_EXECUTION_ENABLED!=='disabled'||
        one('SELECT 1 FROM final_windows WHERE closed=0')||
        one("SELECT 1 FROM packets WHERE revoked=0 AND json_extract(meta,'$.expiresAt')>?",observedAt))return reply(409);
     return reply(200,{...receipt(row),noOpenFinalWindow:true,noActivePacket:true,observedAt});
    }
    const body=JSON.parse(await readBytes(request,1024));
    if (!body || Object.keys(body).length!==3 || body.batchId!==batchId || body.windowId!==windowId ||
        !hex(body.commit,40) || body.commit!==this.env.N99_FISCAL_REVIEWED_COMMIT) return reply(400);
    if(this.env.N99_FISCAL_EXECUTION_ENABLED!=='disabled')return reply(409);
    return this.storage.transactionSync(()=>{
     const existing=exact();
     if(existing)return existing.commitSha===body.commit?reply(200,receipt(existing)):reply(409);
     if(one('SELECT 1 FROM aborted_final_windows WHERE batchId=? OR windowId=?',batchId,windowId) ||
        one("SELECT 1 FROM packets WHERE json_extract(meta,'$.batchId')=? OR json_extract(meta,'$.windowId')=?",batchId,windowId) ||
        one('SELECT 1 FROM attempts WHERE batch=?',batchId) ||
        one('SELECT 1 FROM final_windows WHERE closed=0'))return reply(409);
     this.sql.exec('INSERT INTO aborted_final_windows VALUES (?,?,?,?)',windowId,batchId,body.commit,Date.now());
     return reply(201,receipt(exact()));
    });
   }
   if (action === 'stage') {
    const meta = JSON.parse(request.headers.get('N99-Fiscal-Meta'));
    if ((meta?.governance??'independent')!==(this.env.N99_FISCAL_GOVERNANCE??'independent')||!['independent','single-owner-v2'].includes(meta?.governance??'independent')||!hex(meta?.batchId, 32) || !['apply','rollback'].includes(meta.operation) ||
        !hex(meta.commit, 40) || meta.commit !== this.env.N99_FISCAL_REVIEWED_COMMIT ||
        !hex(meta.leaseSha256, 64) || !hex(meta.packetSha256, 64) ||
        !Number.isSafeInteger(meta.expiresAt) || meta.expiresAt <= Date.now() || meta.expiresAt > Date.now() + 900000) return reply(400);
    const final = meta.governance === 'single-owner-v2' && meta.operation === 'apply';
    if (final ? !hex(meta.windowId, 32) : meta.windowId !== undefined) return reply(400);
    const bytes = await readBytes(request, fiscalPacketLimit);
    if (digest(bytes) !== meta.packetSha256 || meta.expiresAt <= Date.now()) return reply(400);
    const {batchId, operation, commit, leaseSha256, packetSha256, expiresAt} = meta;
    const staged = this.storage.transactionSync(() => {
     if (one('SELECT 1 FROM packets WHERE intent = ?', intent) ||
         one('SELECT 1 FROM aborted_final_windows WHERE batchId=? OR windowId=?',batchId,final?meta.windowId:'')) return false;
     this.sql.exec('INSERT INTO packets (intent, meta) VALUES (?, ?)', intent,
      JSON.stringify({batchId, operation, commit, leaseSha256, packetSha256, expiresAt, bytes:bytes.length,...(final?{windowId:meta.windowId}:{}),...(meta.governance?{governance:meta.governance}:{})}));
     for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const part = bytes.subarray(offset, offset + chunkSize);
      this.sql.exec('INSERT INTO packet_chunks VALUES (?, ?, ?)', intent, offset / chunkSize, part.buffer.slice(part.byteOffset, part.byteOffset + part.length));
     }
     return true;
    });
    return reply(staged ? 201 : 409);
   }
   const packet = current();
   if (!packet) return reply(404);
   const {meta} = packet;
   if (action === 'revoke') {
    this.storage.transactionSync(() => {
     this.sql.exec('UPDATE packets SET revoked = 1 WHERE intent = ?', intent);
     this.sql.exec('UPDATE final_windows SET revokedAt=COALESCE(revokedAt,?) WHERE intent=?', Date.now(), intent);
    });
    return reply(204);
   }
   if (action === 'lease') {
    if (!packet.active) return reply(409);
    const trust=JSON.parse(this.env.N99_FISCAL_CONTROL_TRUST);
    if((trust.governance??'independent')!==(this.env.N99_FISCAL_GOVERNANCE??'independent'))return reply(403);
    return reply(200, {meta, trust});
   }
   if (action === 'packet') {
    if (actor === 'execute' && !packet.active) return reply(409);
    if (actor === 'readback' && !one('SELECT 1 FROM attempts WHERE intent = ?', intent)) return reply(404);
    let part = 0;
    const body = new ReadableStream({pull(controller) {
     if (part * chunkSize >= meta.bytes) return controller.close();
     const row = one('SELECT bytes FROM packet_chunks WHERE intent = ? AND part = ?', intent, part++);
     if (!row) return controller.error(Error('fiscal-packet-incomplete'));
     controller.enqueue(new Uint8Array(row.bytes));
    }});
    return binary(body, {'Content-Length':String(meta.bytes), 'N99-Packet-Sha256':meta.packetSha256});
   }
   if (action === 'claim') {
    if (!packet.active) return reply(409);
    const sha256 = request.headers.get('N99-Claim-Sha256');
    if (!hex(sha256, 64) || !run) return reply(400);
    const bytes = await readBytes(request, fiscalClaimLimit);
    // No async gap between checking revocation and the unique durable insert.
    if (!current()?.active) return reply(409);
    const claimed = this.storage.transactionSync(() => {
     if (one('SELECT intent FROM final_windows WHERE closed=0')) return false;
     const inserted = this.sql.exec(
      'INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING intent',
      meta.batchId, meta.operation, intent, run, sha256, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
     ).toArray().length;
     if (inserted && meta.windowId) this.sql.exec('INSERT INTO final_windows(intent,run) VALUES (?,?)', intent, run);
     return inserted;
    });
    return reply(claimed ? 201 : 409);
   }
   if (action === 'original') {
    const attempt = one('SELECT sha256, bytes FROM attempts WHERE intent = ?', intent);
    return attempt ? binary(attempt.bytes, {'N99-Claim-Sha256':attempt.sha256}) : reply(404);
   }
   if (action === 'outcome') {
    const record = JSON.parse(await readBytes(request, 4096));
    const attempt = one('SELECT run FROM attempts WHERE intent = ?', intent);
    if (!attempt || attempt.run !== run) return reply(409);
    if (record?.intentSha256 !== intent || record.batchId !== meta.batchId || record.operation !== meta.operation ||
        record.automaticRetryAllowed !== false || !outcomes.includes(record.status) ||
        record.writeAttempted !== (record.status !== 'STOPPED_BEFORE_WRITE')) return reply(400);
    const {batchId, operation, status, writeAttempted} = record;
    const rows = this.sql.exec(
     'INSERT INTO outcomes VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING intent',
     intent, JSON.stringify({intentSha256:intent, batchId, operation, status, writeAttempted, automaticRetryAllowed:false}),
    ).toArray();
    return reply(rows.length ? 201 : 409);
   }
   if (windowActions.includes(action)) {
    return await this.windowAction(request, {action, intent, run, meta, current, one});
   }
   if (action === 'result') {
    const record = one('SELECT record FROM outcomes WHERE intent = ?', intent);
    return record ? reply(200, JSON.parse(record.record)) : reply(404);
   }
   return reply(404);
  } catch {
   // Request data and platform errors may contain private records.
   return reply(503);
  }
 }
}

export default createFiscalCloudWorker();
