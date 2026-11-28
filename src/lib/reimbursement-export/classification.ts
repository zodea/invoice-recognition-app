import type { FieldsInput } from '../invoice-domain.ts'

// 大类归纳规则：命中即归到该统称词（顺序优先）。匹配范围含 税收分类/服务名/票面备注。
const CATEGORY_RULES: [RegExp,string][] = [
  [/汽油|柴油|成品油|燃油|加油/, "汽油"],
  [/餐饮|餐厅|饭店|食堂|烧烤|火锅/, "餐饮服务"],
  [/客运|出租|网约|行程|打车|滴滴|曹操|优行|如约|运输|货拉拉|货运|高速|路桥|停车|停泊|停放|车费/, "交通运输"],
  [/住宿|酒店|宾馆|旅业/, "住宿服务"],
  [/物业|管理服务|现代服务|供电|电费|水费|租赁|房租|租金/, "企业管理服务"],
  [/服装|鞋|纺织|西服|衣/, "服装"],
  [/维修|修理|保养/, "维修费"],
  [/快递|收派|寄递|邮政|物流/, "快递服务"],
  [/培训|教育|会议|咨询/, "培训费"],
  [/医疗|门诊|医院|药|诊疗|挂号/, "医疗"],
  [/办公|文具|复印|打印|图文|纸/, "办公用品"],
  [/日用|百货|超市|便利|清洁|家居|家用|厨|电器|数码|电子|工艺品|花卉|园艺/, "日用品"],
];

export function bigCategory(inv: FieldsInput) {
  const f = (inv && inv.fields) || inv || {};
  const hay = `${f.category || ""} ${f.service || ""} ${f.remark || ""} ${f.seller || ""}`;
  for (const [re, name] of CATEGORY_RULES) if (re.test(hay)) return name;
  return (f.category || f.service || "其他").trim() || "其他";
}

// 报销分类：专用发票 / 普通发票 / 医疗门诊 / 其他
export function classifyReimburseKind(inv: FieldsInput) {
  const f = (inv && inv.fields) || inv || {};
  const t = `${f.taxKind || ""}${f.type || ""}`;
  const doc = f.docType || "";
  if (doc === "医疗票据") return "医疗门诊";
  if (/医疗|门诊|医院|挂号|诊疗/.test(`${f.category || ""}${f.service || ""}${f.seller || ""}`)) return "医疗门诊";
  if (doc === "行程单" || doc === "货物运输凭证" || doc === "未识别") return "其他";
  if (/专用/.test(t)) return "专用发票";
  if (/普通/.test(t)) return "普通发票";
  if (doc === "增值税发票") return "普通发票"; // 增票但未分专普 → 归普票
  return "其他";
}
