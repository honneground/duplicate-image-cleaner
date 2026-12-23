import test from "node:test"
import assert from "node:assert/strict"
import {pick,toggle} from "./src/rules.ts"
function group(...names){return names.map((name,id)=>({id,name,path:name,rank:id,modified:2-id,protected:false}))}
for(const names of [["42.jpg","24.jpg"],["10.jpg","2.jpg"],["IMG_12.png","IMG_3.png"],["1 (1).jpg","1.jpg"]]){
 test(names.join(", "),()=>{const g=group(...names);assert.deepEqual([...pick([g],0)],[0]);assert.deepEqual([...pick([g],1)],[1])})
}
test("dates, priority, manual",()=>{const g=group("42.jpg","24.jpg");for(const [i,v] of [[2,[0]],[3,[1]],[4,[1]],[5,[]]])assert.deepEqual([...pick([g],i)],v)})
test("protected reference",()=>{const g=group("42.jpg","24.jpg");g[0].protected=true;const s=pick([g],0);assert.deepEqual([...s],[1]);assert.deepEqual(toggle(g,g[0],s),s)})
test("last copy",()=>{const g=group("42.jpg","24.jpg");const s=pick([g],0);assert.deepEqual(toggle(g,g[1],s),s)})
import {keepOnly} from "./src/rules.ts"
test("switch keeper without changing other groups or history",()=>{
 const g=group("24.jpg","42.jpg","50.jpg")
 const prev=new Set([1,2,72])
 assert.deepEqual(keepOnly(g,g[1],prev),new Set([0,2,72]))
 assert.deepEqual([...prev],[1,2,72])
 g[0].protected=true
 assert.deepEqual(keepOnly(g,g[1],prev),prev)
})
