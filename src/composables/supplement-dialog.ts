import { shallowRef } from 'vue'

/** 空字符串表示匹配弹窗已关闭。首页可订阅这个值，无需加载发票工作台。 */
export const matchSupplementHash = shallowRef('')
