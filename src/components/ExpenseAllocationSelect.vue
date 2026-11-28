<script setup lang="ts">
import { computed } from 'vue'
import { directory, isAllocationRuleActive } from '../lib/expense-directory'
import UiSelect from './ui/UiSelect.vue'

const props=defineProps<{modelValue?:string;project?:string;buyer?:string}>()
const emit=defineEmits<{'update:modelValue':[string];'update:project':[string];'update:buyer':[string];change:[]}>()
const rules=computed(()=>directory.rules.filter(isAllocationRuleActive))
const options=computed(()=>[
  ...Array.from(new Set(['指定工地','加油','个人报账','待确认',...directory.allocations,props.modelValue || ''].filter(Boolean)),v=>({value:'allocation:'+v,label:v})),
  ...directory.projects.map(p=>({value:'project:'+p,label:'工地 · '+p})),
  ...rules.value.map((r,i)=>({value:'rule:'+i,label:r.seller+' · '+r.buyer+' / '+r.project})),
])
const selected=computed(()=>props.modelValue==='指定工地' && props.project && directory.projects.includes(props.project)?'project:'+props.project:'allocation:'+(props.modelValue||'待确认'))
function choose(value:string|undefined) {
  if(!value) return
  if(value.startsWith('rule:')){
    const rule=rules.value[Number(value.slice(5))]
    if(!rule)return
    emit('update:project',rule.project);emit('update:buyer',rule.buyer);emit('update:modelValue','指定工地')
  } else if(value.startsWith('project:')) {
    emit('update:project',value.slice(8));emit('update:modelValue','指定工地')
  } else {
    emit('update:modelValue',value.slice(11))
    if(value!=='allocation:指定工地')emit('update:project','')
  }
  emit('change')
}
</script>
<template><UiSelect label="费用归属" :model-value="selected" :options="options" @update:model-value="choose"/></template>
