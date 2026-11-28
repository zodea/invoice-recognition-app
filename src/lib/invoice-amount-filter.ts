import type { InvoiceFact } from './invoice-domain.ts'
import {moneyCents} from './invoice-allocation.ts';
export function matchesInvoiceAmount(entry: InvoiceFact,input: unknown,field: 'total' | 'amount' | 'tax' | 'validTax'='total'){
 if(String(input??'').trim()==='')return true;
 const wanted=moneyCents(String(input).replace(/[,，￥¥元\s]/g,''));
 return wanted!==null&&moneyCents(entry[field])===wanted;
}
