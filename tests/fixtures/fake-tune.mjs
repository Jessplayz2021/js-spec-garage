// A stand-in for JS SPEC // TUNE's lib/tune.mjs with the same tuneFor/formatValue shape.
export let lastInput = null;
export function formatValue(item, value = item.value) {
  return item.na || value === null ? '—' : `${value.toFixed(1)}${item.unit ? ` ${item.unit}` : ''}`;
}
export function tuneFor(input, style = 'js') {
  lastInput = input;
  if (!input || !input.drivetrain) throw new Error('Pick a drivetrain: FWD, RWD or AWD.');
  const items = {
    'tyres.front': { key: 'tyres.front', label: 'Front pressure', value: 2.0, lo: 1.96, hi: 2.04, unit: 'bar', why: 'Fake front pressure.' },
    'arb.front': { key: 'arb.front', label: 'Front ARB', value: 20, lo: 18, hi: 22, unit: '', why: 'Fake ARB.' },
  };
  return {
    car: { ...input },
    tune: { style, items, sections: [{ id: 'tyres', title: 'Tyres', keys: ['tyres.front'] }, { id: 'arb', title: 'Anti-roll bars', keys: ['arb.front'] }], gearing: ['Fake gearing note.'], notes: ['Fake note.'] },
    log: [],
  };
}
