import type { InputAmount } from '../types/domain.ts'
export type SupplierTextField = 'type'|'name'|'shortName'|'category'|'rating'|'taxpayerType'|'project'|'contact'|'contactPhone'|'contactRole'|'legalPerson'|'registeredCapital'|'registeredDate'|'location'|'address'|'business'|'invoiceName'|'taxNo'|'invoiceAddress'|'bank'|'bankAccount'|'phone'|'contactInfo'|'parentSupplier'|'isTeamIndividual'|'businessType'|'manager'|'laborScope'|'note'|'otherNote'|'externalCode'
export interface SupplierAttachment {id?:string,key:string,name:string,group:string,type?:string,size?:number,file?:File}
export interface SupplierPurchase {id:string,date:string,site:string,item:string,unit:string,quantity:InputAmount,unitPrice:InputAmount,total:InputAmount,note:string}
export interface SupplierPayment {id:string,date:string,site:string,amount:InputAmount,method:string,note:string}
export interface Supplier extends Partial<Record<SupplierTextField,string>> { id:string,name:string,type:string,aliases:string[],attachments:SupplierAttachment[],purchases:SupplierPurchase[],payments:SupplierPayment[],status:string,source:string }
export interface SupplierName { name:string, shortName?:string, aliases?:string[], invoiceName?:string }
