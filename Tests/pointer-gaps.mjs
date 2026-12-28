import assert from "node:assert/strict";
import console from "node:console";

// Find facing edges on the sender and receiver independently. Use the
// controls' identities, never the number or order of the surrounding divs.
const corridors = `(()=>{
 const out={};
 const groups=".bankKeys,.bankModes,.markPads,.helpers,.quickParts,.transport,.assign,.loopPads,.filterButtons,.tempoRail";
 const controls="button[data-midi],button[data-id],select[data-id]";
 for (const parent of document.querySelectorAll(groups)) {
   const owner=parent.closest("[data-point]")?.dataset.point;
   if(!owner||!["deck0","channel0","filters-0"].includes(owner))continue;
   const buttons=[...parent.querySelectorAll(controls)].filter(b=>b.closest(groups)===parent);
   for(const a of buttons)for(const b of buttons) {
     if(a===b)continue;
     const r=a.getBoundingClientRect(),s=b.getBoundingClientRect();
     if(!(r.width&&s.width&&r.height&&s.height))continue;
     for(const h of [true,false]){
       const start=h?r.right:r.bottom,end=h?s.left:s.top;
       const lo=Math.max(h?r.top:r.left,h?s.top:s.left);
       const hi=Math.min(h?r.bottom:r.right,h?s.bottom:s.right);
       if(hi-lo<6||end-start<1||end-start>15)continue;
       const mid=(lo+hi)/2;
       const xy=n=> h?[n,mid]:[mid,n];
       const at=n=>document.elementFromPoint(...xy(n));
       if (!a.contains(at(start-2))||!b.contains(at(end+2)))continue;
       const center=at((start+end)/2);
       if(!center||!parent.contains(center)||center.closest("button,select"))continue;
       const key=e=>e.dataset.midi||owner+"/"+e.dataset.id;
       out[key(a)+"-"+key(b)]={h,start,end,mid,kind:parent.classList[0]};
     }
   }
 }
 return out;
})()`;

function samples({ h, start, end, mid }) {
  return [start - 2, (start + end) / 2, end + 2].map((v) =>
    h ? [v, mid] : [mid, v],
  );
}

const distance = ([x, y], [a, b]) => Math.hypot(x - a, y - b);
async function cross(from, to, a, b) {
  const path = [];
  await from.show();
  for (const [x, y] of samples(a)) {
    const { point } = await from.move(x, y);
    assert.ok(!point.click && point.places.length <= 8);
    const spot = await to.show(point);
    assert.ok(!spot.away && spot.seen);
    path.push([spot.x, spot.y]);
  }
  const [left, between, right] = path;
  const detour =
    distance(left, between) + distance(between, right) - distance(left, right);
  const error = distance(between, samples(b)[1]);
  return {
    detour: +detour.toFixed(1),
    error: +error.toFixed(1),
    horizontal: a.h,
  };
}

export async function measureGaps(a, b) {
  const first = await a.evaluate(corridors),
    second = await b.evaluate(corridors);
  const names = Object.keys(first).filter(
    (k) => second[k] && first[k].h === second[k].h,
  );
  const checks = [];
  for (const key of names) {
    for (const [from, to, u, v] of [
      [a, b, first, second],
      [b, a, second, first],
    ]) {
      const result = await cross(from, to, u[key], v[key]);
      checks.push({ key, from: from.name, ...result });
    }
  }
  const worst = checks.slice().sort((a, b) => b.error - a.error);
  const max = Math.max(...checks.map((c) => c.detour));
  console.log(
    JSON.stringify({
      pair: [a.name, b.name],
      groups: [...new Set(names.map((k) => first[k].kind))],
      pairs: names.length,
      checks: checks.length,
      max,
      largest: worst.slice(0, 6),
    }),
  );
  return checks;
}
export function checkGaps(checks) {
  assert.ok(
    checks.some((c) => c.horizontal) && checks.some((c) => !c.horizontal),
    "need both orientations",
  );
  assert.ok(checks.length >= 8, "need at least four shared gaps");
  for (const c of checks) {
    assert.ok(c.detour < 8 && c.error < 6, JSON.stringify(c));
  }
}
