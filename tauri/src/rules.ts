export type Photo={id:number,path:string,name:string,rank:number,protected:boolean,size:number,modified:number,created:number,width:number,height:number}
export const rules=["Keep First by Name","Keep Last by Name","Keep Oldest","Keep Newest","Keep by Folder Priority","Manual Selection"]
const collator=new Intl.Collator("en",{numeric:true,sensitivity:"base"})
const stem=(s:string)=>s.replace(/\.[^.]+$/,"")
export function byName(a:Photo,b:Photo){
 return collator.compare(stem(a.name),stem(b.name))||collator.compare(a.name,b.name)||a.path.localeCompare(b.path,"en")
}
export function pick(groups:Photo[][], rule:number){
 const selected=new Set<number>()
 for(const g of groups){
  if(rule===5)continue
  const sorted=[...g].sort((a,b)=>{
   if(rule===1)return byName(b,a)
   if(rule===2)return a.modified-b.modified||byName(a,b)
   if(rule===3)return b.modified-a.modified||byName(a,b)
   if(rule===4)return a.rank-b.rank||byName(a,b)
   return byName(a,b)
  })
  const keep=g.some(x=>x.protected)?undefined:sorted[0]
  for(const x of g)if(!x.protected&&x!==keep)selected.add(x.id)
 }
 return selected
}
export function toggle(g:Photo[],x:Photo,s:Set<number>){
 const next=new Set(s)
 if(x.protected)return next
 if(!next.delete(x.id)&&g.some(y=>y.id!==x.id&&!s.has(y.id)))next.add(x.id)
 return next
}
export function keepOnly(group:Photo[],keep:Photo,selected:Set<number>){
 const next=new Set(selected)
 if(!group.some(x=>x.id===keep.id)||group.some(x=>x.protected))return next
 for(const x of group){
  if(x.id===keep.id)next.delete(x.id)
  else next.add(x.id)
 }
 return next
}
