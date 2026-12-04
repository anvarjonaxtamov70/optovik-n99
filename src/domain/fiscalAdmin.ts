import type { Product } from './products';

export type FiscalData={mxik:string;packageCode:string;vatPercent:number;units?:number};
export type Template={id:string;revision:number;state:'draft'|'approved'|'retired';authorId:string;label:string;sourceRef:string;fiscal:FiscalData;approval:null|{reviewerId:string;approvalRef:string}};
export type FiscalRecord={template:Template;updatedAt:number;updatedBy:string};
export type FiscalRole={editor:boolean;reviewer:boolean};
export type FiscalForm={label:string;sourceRef:string;mxik:string;packageCode:string;vat:string;units:string};
export type Picked={cat:string;id:string;expectedName:string;expectedRevision:number};
export type Selection={templateId:string;expectedTemplateRevision:number;products:Picked[]};
export type Batch=Selection&{batchId:string};
export type Summary={requested:number;ready:number;alreadyMatched:number;conflict:number;missing:number;archived:number;stale:number;invalid:number};
export type Preview={safe:boolean;summary:Summary;templateRevision:number};
export const emptyFiscalForm=():FiscalForm=>({label:'',sourceRef:'',mxik:'',packageCode:'',vat:'',units:''});
export function fiscalForm(t:Template):FiscalForm{return {label:t.label,sourceRef:t.sourceRef,mxik:t.fiscal.mxik,packageCode:t.fiscal.packageCode,vat:String(t.fiscal.vatPercent),units:t.fiscal.units===undefined?'':String(t.fiscal.units)};}
export function parseFiscalForm(f:FiscalForm){
 const label=f.label.trim(),sourceRef=f.sourceRef.trim();
 if(!label||label.length>160||!sourceRef||sourceRef.length>300||!/^[0-9]{17}$/.test(f.mxik)||!/^[0-9]{1,10}$/.test(f.packageCode)||!/^\d{1,2}$/.test(f.vat)||Number(f.vat)>30||(f.units!==''&&(!/^\d+$/.test(f.units)||!Number.isSafeInteger(Number(f.units))||Number(f.units)<1)))return null;
 return {label,sourceRef,fiscal:{mxik:f.mxik,packageCode:f.packageCode,vatPercent:Number(f.vat),...(f.units?{units:Number(f.units)}:{})}};
}
export function pickedProduct(p:Product):Picked{return {cat:p.kategoriya,id:p.key,expectedName:p.nomi,expectedRevision:p.revision};}
export function parsePendingBatch(raw:string):Batch{
 const b=JSON.parse(raw) as Batch;
 const id=(v:unknown)=>typeof v==='string'&&/^[-_A-Za-z0-9]{1,80}$/.test(v);
 if(!b||!id(b.batchId)||!id(b.templateId)||!Number.isSafeInteger(b.expectedTemplateRevision)||b.expectedTemplateRevision<1||!Array.isArray(b.products)||b.products.length<1||b.products.length>20||b.products.some(p=>!p||typeof p.cat!=='string'||typeof p.id!=='string'||typeof p.expectedName!=='string'||!Number.isSafeInteger(p.expectedRevision)||p.expectedRevision<0)||new Set(b.products.map(p=>JSON.stringify([p.cat,p.id]))).size!==b.products.length)throw Error('Invalid pending batch');
 return b;
}
