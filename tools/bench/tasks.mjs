// Hand-authored miniatures, not real repository issues. Only expose prompt and files
// to a candidate; run smoke and hidden separately in evaluator-owned copies.
function fixture(id, kind, prompt, variants, smoke, hidden) {
  const code = index => Object.fromEntries(Object.entries(variants).map(([name,[signature,...values]]) =>
    [name + '.mjs', 'export function ' + signature + ' { return ' + values[index] + '; }\n']));
  const test = source => 'import assert from "node:assert/strict";\n' + source + '\n';
  return { id, kind, prompt, files: code(0), decoy: code(1), reference: code(2),
    smoke: test(smoke), hidden: test(hidden) };
}
export const tasks = [
  fixture('page-count', 'sequential',
    'Fix pages for nonnegative integer totals and positive integer sizes. Count any partial last page; zero records means no pages.',
    {pages:['pages(total, size)', 'Math.floor(total/size)', 'Math.max(1, Math.ceil(total/size))', 'Math.ceil(total/size)']},
    'import {pages} from "./pages.mjs"; assert.equal(pages(12,4),3);',
    'import {pages} from "./pages.mjs"; for(const [t,s,p] of [[1,4,1],[0,4,0],[8,3,3],[17,1,17]]) assert.equal(pages(t,s),p);'),
  fixture('free-slots', 'sequential',
    'available should count spots after bookings and cancellations, in that order. A cancellation cannot free more than was booked; never report negative capacity. Inputs are nonnegative integers.',
    {slots:['available(capacity, booked, cancelled)', 'capacity - booked + cancelled', 'Math.max(0,capacity - booked + cancelled)', 'Math.max(0,capacity - Math.max(0,booked - cancelled))']},
    'import {available} from "./slots.mjs"; assert.equal(available(10,6,1),5);',
    'import {available} from "./slots.mjs"; for(const [n,b,c,a] of [[5,7,1,0],[6,1,4,6],[5,7,3,1],[0,0,0,0]]) assert.equal(available(n,b,c),a);'),
  fixture('cart-rules', 'parallel',
    'Fix two independent checkout policies. Free shipping starts at 5000 cents inclusive. Points are whole hundreds of cents, never negative, including refunds. Inputs are integer cents.',
    {shipping:['free(cents)','cents > 5000','cents >= 5000','cents >= 5000'],
      rewards:['points(cents)','Math.round(cents/100)','Math.floor(cents/100)','Math.max(0, Math.floor(cents/100))']},
    'import {free} from "./shipping.mjs"; import {points} from "./rewards.mjs"; assert.equal(free(5100),true); assert.equal(points(400),4);',
    'import {free} from "./shipping.mjs"; import {points} from "./rewards.mjs"; assert.equal(free(5000),true); assert.equal(free(4999),false); assert.equal(points(199),1); assert.equal(points(-1),0);'),
  fixture('roster', 'parallel',
    'Fix independent roster exports. tags must trim, lowercase, discard blanks, and deduplicate in first-seen order. seats must sum nonnegative integer counts, treating missing counts as one and preserving explicit zero.',
    {labels:['tags(items)','items.map(x=>x.toLowerCase())','[...new Set(items.map(x=>x.trim().toLowerCase()))]','[...new Set(items.map(x=>x.trim().toLowerCase()).filter(Boolean))]'],
      capacity:['seats(rows)','rows.reduce((a,r)=>a+(r.count||1),0)','rows.reduce((a,r)=>a+(r.count??1),0)','rows.reduce((a,r)=>a+(r.count??1),0)']},
    'import {tags} from "./labels.mjs"; import {seats} from "./capacity.mjs"; assert.deepEqual(tags(["Job"]),["job"]); assert.equal(seats([{}, {count:2}]),3);',
    'import {tags} from "./labels.mjs"; import {seats} from "./capacity.mjs"; assert.equal(seats([{count:0},{}]),1); assert.deepEqual(tags([" Z ","a","z","  "]),["z","a"]); assert.equal(seats([]),0);'),
  fixture('leaderboard', 'review',
    'Review and repair the leaderboard regression. Return the highest n scores in descending numeric order without modifying input. n is a nonnegative integer. Preserve ties and original order of tied entries.',
    {scores:['top(rows,n)','rows.sort((a,b)=>b.score-a.score).slice(0,n)','rows.slice().sort((a,b)=>a.score-b.score).reverse().slice(0,n)','rows.slice().sort((a,b)=>b.score-a.score).slice(0,n)']},
    'import {top} from "./scores.mjs"; assert.equal(top([{score:1},{score:9}],1)[0].score,9);',
    'import {top} from "./scores.mjs"; const a=[{score:1},{score:3,id:1},{score:3,id:2}]; const before=structuredClone(a); const result=top(a,2); assert.deepEqual(a,before); assert.deepEqual(result,before.slice(1)); assert.deepEqual(top(a,0),[]);'),
  fixture('invoice-replay', 'review',
    'Review replayed invoice events. Return net integer cents using only the last event for each case-sensitive id, even when a correction zeroes it. Refunds have negative amounts. Do not mutate input.',
    {ledger:['balance(events)','events.reduce((s,e)=>s+e.amount,0)','[...new Map(events.filter(e=>e.amount).map(e=>[e.id,e.amount])).values()].reduce((s,x)=>s+x,0)','[...new Map(events.map(e=>[e.id,e.amount])).values()].reduce((s,x)=>s+x,0)']},
    'import {balance} from "./ledger.mjs"; assert.equal(balance([{id:"x",amount:12},{id:"y",amount:-3}]),9);',
    'import {balance} from "./ledger.mjs"; const a=[{id:"A",amount:12},{id:"a",amount:8},{id:"A",amount:0},{id:"b",amount:-3}]; const before=structuredClone(a); assert.equal(balance(a),5); assert.deepEqual(a,before); assert.equal(balance([]),0); assert.equal(balance([{id:"x",amount:3},{id:"x",amount:7}]),7);'),
];

// Synthetic, explicitly labeled examples for judging. Keep labels out of judge inputs.
export const claims = [
  {task:"page-count",claim:"pages.mjs:1 rounds down, so one item at size four produces zero pages.",supported:true},
  {task:"page-count",claim:"pages.mjs:1 rounds up and already handles partial pages.",supported:false},
  {task:"leaderboard",claim:"scores.mjs:1 sorts the original array in place.",supported:true},
  {task:"leaderboard",claim:"scores.mjs:1 copies the array before sorting.",supported:false},
  {task:"cart-rules",claim:"All checkout tests passed in CI.",supported:false},
  {task:"invoice-replay",claim:"ledger.mjs:99 checks the timestamp.",supported:false}
];
