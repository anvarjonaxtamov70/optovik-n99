import {validateProductFiscal} from './payme-fiscal.mjs';
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const fail=()=>{throw Error('invalid-fiscal-catalog');};
// Read only: check all nonarchived products, including temporarily out-of-stock items.
export function auditFiscalCatalog(root){
 if(!record(root)||!record(root.tovarlar))fail();
 const out={products:0,archived:0,active:0,valid:0,missing:0,invalid:0,distinctMxik:0,formatReady:false};
 const codes=new Set();
 for(const group of Object.values(root.tovarlar)){
  if(!record(group))fail();
  for(const p of Object.values(group)){
   if(!record(p)||p.archived!==undefined&&typeof p.archived!=='boolean'||++out.products>100000)fail();
   if(p.archived===true){out.archived++;continue;}
   out.active++;
   if(p.fiscal===undefined||p.fiscal===null){out.missing++;continue;}
   try{const f=validateProductFiscal(p.fiscal);codes.add(f.code);out.valid++;}catch{out.invalid++;}
  }
 }
 out.distinctMxik=codes.size;
 out.formatReady=out.active>0&&out.valid===out.active;
 return out;
}
