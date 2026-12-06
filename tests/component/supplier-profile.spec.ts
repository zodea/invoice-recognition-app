import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import SupplierProfile from '../../src/components/SupplierProfile.vue';
import { emptySupplier } from '../../src/lib/supplier-directory.ts';

describe('分供方详情的公司资料', () => {
  it('直接显示档案字段，并随档案补录更新', async () => {
    const supplier = {
      ...emptySupplier(), name:'示例材料有限公司', shortName:'示例材料',
      address:'示例路一号', contact:'示例联系人', contactPhone:'013800000000',
      bank:'示例开户行', bankAccount:'00123456789012345678', project:'示例工地',
      aliases:['材料一组'], businessType:'材料采购',
    };
    const profile = mount(SupplierProfile, { props: { supplier } });
    expect(profile.get('[aria-label="基础信息"]').text()).toContain('示例路一号');
    expect(profile.get('[aria-label="基础信息"]').text()).toContain('示例工地');
    expect(profile.get('[aria-label="联系人"]').text()).toContain('013800000000');
    expect(profile.get('[aria-label="开票与收款信息"]').text()).toContain('00123456789012345678');
    expect(profile.get('[aria-label="补充资料"]').text()).toContain('材料一组');

    await profile.setProps({ supplier:{...supplier, taxNo:'911100000000000001'} });
    expect(profile.get('[aria-label="开票与收款信息"]').text()).toContain('911100000000000001');
  });
});
