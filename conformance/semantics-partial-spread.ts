// Partial<T> objects hold only the keys they were given: a spread or Object.assign
// copies just those, a Partial parameter takes a full T, and Object.keys lists the set keys
interface Config { host: string; port: number; retries: number; secure: boolean; }
const defaults: Config = { host: 'localhost', port: 80, retries: 3, secure: false };
const o: Partial<Config> = { port: 8080 };
const merged: Config = { ...defaults, ...o };
const assigned = Object.assign({}, defaults, o) as Config;
const target: Config = { ...defaults };
Object.assign(target, o);
console.log(JSON.stringify(merged), JSON.stringify(assigned), JSON.stringify(target), JSON.stringify(o), 'host' in o, o.host === undefined);
interface Options2 { size: number; label: string; deep: boolean; tags: string[] }
type Point2 = { x: number; y: number };
const DEF2: Options2 = { size: 4, label: 'n', deep: false, tags: [] };
function make(opts: Partial<Options2> = {}): Options2 {
  return { ...DEF2, ...opts };
}
function sizeOf(o: Partial<Options2>): number { return (o.size ?? 1) * 2 + (o.label?.length ?? 0); }
function patch(p: Point2, d: Partial<Point2>): Point2 { return { x: d.x ?? p.x, y: d.y ?? p.y }; }
const full: Options2 = { size: 9, label: 'full', deep: true, tags: ['t'] };
const updates: Partial<Options2>[] = [{ size: 1 }, {}, { label: 'z', deep: true }];
let acc = '';
for (const u of updates) acc += JSON.stringify(make(u)) + ';';
const p: Partial<Point2> = {};
p.x = 5;
console.log(acc, sizeOf(full), sizeOf({}), sizeOf({ label: 'abc' }), JSON.stringify(patch({ x: 1, y: 2 }, { y: 7 })), JSON.stringify(p), Object.keys(p).join(), JSON.stringify(make()));
const merged2: Options2 = Object.assign({}, DEF2, { size: 3 } as Partial<Options2>);
console.log(JSON.stringify(merged2));
