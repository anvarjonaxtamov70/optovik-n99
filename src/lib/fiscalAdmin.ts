import { push, ref } from 'firebase/database';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { db } from '../lib/firebase';
import { candidateRequest, fiscalTestBuild } from '../lib/orderBackend';
import type { Product } from '../domain/products';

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
export function fiscalId(){const key=push(ref(db,'fiscal-local-id')).key;if(!key)throw Error('ID unavailable');return key;}
type Route='role'|'list'|'get'|'history'|'mutate'|'preview'|'apply';
export function fiscalRequest<T>(route:Route,body:unknown,uid:string){
 if(!fiscalTestBuild)throw Error('Fiscal test disabled');
 return candidateRequest<T>(`/v1/admin/fiscal/${route}`,body,uid);
}
const key=(uid:string)=>'n99:fiscal:pending:v1:'+uid;
// Only synthetic selections. Never auto-submit recovered requests.
export async function savePendingBatch(uid:string,batch:Batch){await AsyncStorage.setItem(key(uid),JSON.stringify(batch));}
export async function clearPendingBatch(uid:string){await AsyncStorage.removeItem(key(uid));}
export async function loadPendingBatch(uid:string):Promise<Batch|null>{
 const raw=await AsyncStorage.getItem(key(uid));if(raw===null)return null;
 const b=JSON.parse(raw) as Batch;
 if(!b||typeof b.batchId!=='string'||typeof b.templateId!=='string'||!Number.isSafeInteger(b.expectedTemplateRevision)||!Array.isArray(b.products)||b.products.length<1||b.products.length>20||b.products.some(p=>!p||typeof p.cat!=='string'||typeof p.id!=='string'||typeof p.expectedName!=='string'||!Number.isSafeInteger(p.expectedRevision)))throw Error('Invalid pending batch');
 return b;
}
