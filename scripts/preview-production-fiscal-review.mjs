import {readFileSync,statSync} from 'node:fs';
import {reviewProductionFiscalCatalog} from '../backend/production-fiscal-review.mjs';
function read(path){if(!path||!statSync(path).isFile()||statSync(path).size>2*1024*1024)throw Error();return JSON.parse(readFileSync(path,'utf8'));}
try{
 if(process.argv.length!==4)throw Error();
 const result=reviewProductionFiscalCatalog(read(process.argv[2]),read(process.argv[3]));
 console.log(JSON.stringify({ready:result.ready,reason:result.reason,summary:result.summary??null,mode:'OFFLINE_PREVIEW_ONLY',productionAuthorized:false},null,2));
 process.exitCode=result.ready?0:2;
}catch{console.error('INVALID FISCAL REVIEW INPUT');process.exitCode=1;}
