import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewOcr, chooseOcr, candidateLabel } from '../../shared/ocr-draft.mjs';

test('原库为空：首张图补入，人工清空后第二张同值必须重新明确选择', () => {
  const touched = new Set(), saved = {};
  const image = { engineNo: 'fixture-engine' };
  let r = reviewOcr({}, saved, image, {}, touched);
  assert.equal(r.fields.engineNo, image.engineNo);
  assert.deepEqual(r.conflicts, {});
  touched.add('engineNo');
  r.fields.engineNo = ''; // Actual input event, not a programmatic OCR assignment.
  r = reviewOcr(r.fields, saved, { ...image, brandModel: 'fixture-model' }, r.conflicts, touched);
  assert.equal(r.fields.engineNo, '');
  assert.equal(r.fields.brandModel, 'fixture-model');
  assert.deepEqual(r.conflicts, { engineNo: ['fixture-engine'] });
  r = chooseOcr(r.fields, r.conflicts, 'engineNo');
  assert.equal(r.fields.engineNo, '');
  r = reviewOcr(r.fields, saved, image, r.conflicts, touched);
  assert.deepEqual(r.conflicts, { engineNo: ['fixture-engine'] });
  r = chooseOcr(r.fields, r.conflicts, 'engineNo', 'fixture-engine');
  assert.equal(r.fields.engineNo, 'fixture-engine');
  assert.deepEqual(r.conflicts, {});
  touched.clear(); // Newly opened draft must not inherit previous edits.
  assert.deepEqual(reviewOcr({}, {}, image, {}, touched).fields, image);
});

test('识别仅补空项，冲突不覆盖已保存/人工修改（包括主动清空）的字段', () => {
  const saved = { plateNo: '原车牌', ownerName: '原姓名', address: '原地址' };
  const draft = { ...saved, ownerName: '手工修正', address: '', seatCount: '', useNature: '' };
  let r = reviewOcr(draft, saved, { plateNo: '另车牌', ownerName: '另姓名', address: '另地址', engineNo: 'SYNTH', role: 'not-a-field' });
  assert.deepEqual(r.fields, { ...draft, engineNo: 'SYNTH' });
  assert.deepEqual(r.conflicts, { plateNo: ['另车牌'], ownerName: ['另姓名'], address: ['另地址'] });
  r.fields.plateNo = '对照证件改正';
  r = chooseOcr(r.fields, r.conflicts, 'plateNo');
  assert.equal(r.fields.plateNo, '对照证件改正');
  assert.deepEqual(Object.keys(r.conflicts), ['ownerName', 'address']);
  r = chooseOcr(r.fields, r.conflicts, 'ownerName', '另姓名');
  assert.equal(r.fields.ownerName, '另姓名');
  assert.deepEqual(Object.keys(r.conflicts), ['address']);
  assert.equal(draft.ownerName, '手工修正');
});

test('多张图片的冲突保持至人工选择，等价的大小写和数字格式不重复冲突', () => {
  let r = reviewOcr({ vin: 'unitA', seatCount: '5', engineNo: 'A' }, {}, { vin: 'UNITA', seatCount: 5, engineNo: 'B' });
  r = reviewOcr(r.fields, {}, { engineNo: 'B' }, r.conflicts);
  r = reviewOcr(r.fields, {}, { engineNo: 'C' }, r.conflicts);
  r = reviewOcr(r.fields, {}, { engineNo: 'A' }, r.conflicts);
  assert.deepEqual(r.conflicts, { engineNo: ['B', 'C'] });
  assert.deepEqual(chooseOcr(r.fields, r.conflicts, 'engineNo', 'forged'), r);
  assert.deepEqual(chooseOcr(r.fields, r.conflicts, 'engineNo', 'C').conflicts, {});
  assert.deepEqual(reviewOcr({}, {}, { ignored: 'xxx' }), { fields: {}, conflicts: {} });
});

test('冲突按钮不回显完整证件号码或地址', () => {
  assert.equal(candidateLabel('idNumber', '123456789000000001'), '123…0001');
  assert.ok(!candidateLabel('address', 'secret street').includes('secret'));
});
