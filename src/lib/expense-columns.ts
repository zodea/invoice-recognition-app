export const invoiceExpenseColumns=[['date','发票日期'],['paymentDate','支付日期'],['seller','公司名称'],['number','发票号码'],['total','金额'],['project','使用工地'],['payer','付款账户'],['type','发票类型']] as const;
export const paymentColumns=[['date','下单日期'],['payer','付款名称'],['seller','收款名称'],['project','使用项目'],['team','使用班组/单位'],['deliveryNumber','送货单编号'],['purpose','材料或费用名称'],['unit','单位'],['quantity','数量'],['unitPrice','单价'],['lineAmount','金额（元）'],['total','实付合计'],['refund','退回金额'],['note','备注']] as const;
export const numericColumns=['total','quantity','unitPrice','lineAmount','refund'];
