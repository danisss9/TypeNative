// Object.keys / values / entries of an array held as any (JSON.parse, any, a field)
// list its indexes and elements
const a: any = JSON.parse('[10,"x",{"k":1}]');
const b: any = JSON.parse('[{"k":"\u00e9"},2]');
const c: any = [7, 8];
const d: any = { list: [1, 2, 3] };
for (const v of [a, b, c, d.list]) console.log(Object.keys(v).join(), JSON.stringify(Object.values(v)), JSON.stringify(Object.entries(v)));
const e: any = JSON.parse('{"a":"\u00e9","b":[1,2]}');
console.log(Object.keys(e).join(','), Object.keys(e.b).join(','));
for (const k in c) console.log('in', k);
