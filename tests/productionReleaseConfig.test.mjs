import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseConfig,releaseBuildEnv} from '../scripts/production-release-config.mjs';
const base={mode:'cash',media:'disabled',commit:'a'.repeat(40),confirmation:'BUILD_ONLY_NOT_PUBLISH'};
test('reviewed cash artifact has exact production environment and no payment merchant or publication permission',()=>{
 const c=releaseConfig(base);assert.deepEqual(c.platforms,['web','android','ios']);assert.equal(c.publicEnv.EXPO_PUBLIC_N99_PRODUCTION_PAYME,'disabled');assert.equal(c.publicEnv.EXPO_PUBLIC_N99_PRODUCTION_PAYME_MERCHANT_ID,undefined);assert.equal(c.productionAuthorized,false);assert.equal(c.published,false);
});
test('payment artifact is native only, with explicit merchant; invalid or synthetic merchant refused',()=>{
 const merchant='1234567890abcdef12345678',c=releaseConfig({...base,mode:'payme',merchant});
 assert.deepEqual(c.platforms,['android','ios']);assert.equal(c.publicEnv.EXPO_PUBLIC_N99_PRODUCTION_PAYME_MERCHANT_ID,merchant);assert.equal(c.publicEnv.EXPO_PUBLIC_N99_PRODUCTION_PAYME,'enabled');
 for(const m of ['',undefined,'wrong','000000000000000000000001'])assert.throws(()=>releaseConfig({...base,mode:'payme',merchant:m}));
 assert.throws(()=>releaseConfig({...base,merchant}));
});
test('release build refuses invalid mode, commit, media and missing build-only confirmation',()=>{
 for(const p of [{mode:'staging'},{commit:'main'},{media:'true'},{confirmation:'PUBLISH'},{confirmation:undefined}])assert.throws(()=>releaseConfig({...base,...p}));
});
test('isolated child environment strips staging, emulator, secrets and dotenv overrides',()=>{
 const c=releaseConfig(base),e=releaseBuildEnv(c,{PATH:'/bin',EXPO_TOKEN:'secret',EXPO_PUBLIC_N99_ENV:'staging',EXPO_PUBLIC_N99_PAYME_TEST:'enabled',EXPO_PUBLIC_FIREBASE_EMULATOR_HOST:'localhost',EXPO_PUBLIC_OTHER:'secret',FIREBASE_SERVICE_ACCOUNT:'secret',EXPO_NO_CLIENT_ENV_VARS:'1',NODE_OPTIONS:'--require unsafe',EXPO_NO_DOTENV:'0'});
 assert.equal(e.PATH,'/bin');assert.equal(e.EXPO_PUBLIC_N99_ENV,'production');assert.equal(e.EXPO_NO_DOTENV,'1');
 for(const k of ['EXPO_TOKEN','EXPO_PUBLIC_N99_PAYME_TEST','EXPO_PUBLIC_FIREBASE_EMULATOR_HOST','EXPO_PUBLIC_OTHER','FIREBASE_SERVICE_ACCOUNT','EXPO_NO_CLIENT_ENV_VARS','NODE_OPTIONS'])assert.equal(e[k],undefined);
});
