import React,{useEffect,useState,useRef} from "react"
import {createRoot} from "react-dom/client"
import {invoke} from "@tauri-apps/api/core"
import {keepOnly,rules,byName,pick,toggle,type Photo} from "./rules.ts"
import "./style.css"

type Root={path:string,protected:boolean}
type Report={groups:Photo[][],errors:string[],count:number}
const bytes=(n:number)=>n<1024?n+" B":n<1048576?(n/1024).toFixed(1)+" KB":(n/1048576).toFixed(2)+" MB"
const date=(time:number)=>new Date(time).toLocaleString("en-US")
function Mark(){
 return <svg viewBox="-64 -64 128 128" aria-hidden="true">
 {Array.from({length:12},(_,i)=><ellipse key={i} rx="18" ry="30" cy="-28" transform={"rotate("+i*30+")"} fill="currentColor"/>)}
 <rect x="-46" y="-32" width="84" height="61" rx="11" fill="#ffc49e" transform="rotate(-15)"/>
 <g transform="rotate(9)"><rect x="-34" y="-26" width="79" height="58" rx="10" fill="#faf6ff"/>
 <circle cx="24" cy="-11" r="8" fill="#ff9969"/><path d="M-26 23L-7 -9 9 11 19 1 36 23Z" fill="#544094"/></g></svg>
}
function Modal({children,close}:{children:React.ReactNode,close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null)
 useEffect(()=>{const el=ref.current!;el.showModal();return ()=>el.close()},[])
 return <dialog ref={ref} onCancel={close}>{children}</dialog>
}
function App(){
 const [roots,setRoots]=useState<Root[]>([])
 const [compare,setCompare]=useState(false)
 const [groups,setGroups]=useState<Photo[][]|null>(null)
 const [errors,setErrors]=useState<string[]>([])
 const [search,setSearch]=useState("")
 const [history,setHistory]=useState<{ids:Set<number>,rule:number}[]>([])
 function change(ids:Set<number>,newRule=rule){
  setHistory([...history.slice(-11),{ids:checked,rule}])
  setChecked(ids);setRule(newRule)
 }
 function undo(){
  const last=history.at(-1)
  if(last){setChecked(last.ids);setRule(last.rule);setHistory(history.slice(0,-1))}
 }
 const [busy,setBusy]=useState("")
 const [count,setCount]=useState(0)
 const [status,setStatus]=useState("Ready")
 const [rule,setRule]=useState(0)
 const [sort,setSort]=useState(0)
 const [checked,setChecked]=useState(new Set<number>())
 const [photo,setPhoto]=useState<Photo>()
 const [preview,setPreview]=useState("")
 const [prune,setPrune]=useState(false)
 const [confirm,setConfirm]=useState<string|null|undefined>()
 const [log,setLog]=useState(false)
 useEffect(()=>{
  if(!busy)return
  const timer=setInterval(()=>invoke<number>("progress").then(setCount),300)
  return ()=>clearInterval(timer)
 },[busy])
 useEffect(()=>{
  setPreview("")
  if(!photo)return
  let active=true
  invoke<string>("preview",{id:photo.id}).then(x=>{if(active)setPreview(x)}).catch(()=>{if(active)setPreview("error")})
  return ()=>{active=false}
 },[photo])
 async function add(protect:boolean){
  const path=await invoke<string|null>("choose")
  if(path&&!roots.some(r=>r.path===path))setRoots([...roots,{path,protected:protect}])
 }
 function shift(i:number,dir:number){
  const list=[...roots];list.splice(i+dir,0,...list.splice(i,1));setRoots(list)
 }
 async function run(clean=false){
  setBusy(clean?"Rechecking and moving":"Scanning");setCount(0);setConfirm(undefined)
  try{
   const res=await invoke<Report>(clean?"clean":"scan",clean?{ids:[...checked],destination:confirm,prune}:{roots})
   setErrors(res.errors)
   setStatus(clean?res.count+" files moved. Scan again to refresh.":res.count+" images scanned")
   if(clean){setGroups(null);setPhoto(undefined);setChecked(new Set());return}
   const g=res.groups.map(x=>x.sort(byName))
   setSearch("");setHistory([]);setGroups(g);setRule(0);setChecked(pick(g,0));setPhoto(g[0]?.[0])
  }catch(e){setStatus(String(e))}
  finally{setBusy("")}
 }
 const sum=(g:Photo[])=>g.reduce((n,x)=>n+(checked.has(x.id)?x.size:0),0)
 const key=(g:Photo[])=>sort===0?g.length:sort===1?g.reduce((n,x)=>Math.max(n,x.size),0):sum(g)
 const ordered=[...(groups??[])].sort((a,b)=>key(b)-key(a))
 const filtered=ordered.filter(g=>g.some(x=>x.path.toLowerCase().includes(search.trim().toLowerCase())))
 const active=filtered.find(g=>g.some(x=>x.id===photo?.id))
 useEffect(()=>{
  if(!active)setPhoto(filtered[0]?.[0])
 },[search,groups,photo])
 const summary=checked.size+" selected · "+bytes(sum(ordered.flat()))
 return <main>
  <header><Mark/><strong>Duplicate Image Cleaner</strong><i/><button onClick={()=>setLog(true)}>Activity ({errors.length})</button></header>
  <fieldset disabled={!!busy}>
  {!groups?<><div className="top"><h1>Choose folders</h1><i/><nav aria-label="Scan mode">
  {["Find duplicates","Compare folders"].map((label,i)=><button key={i} aria-pressed={compare===!!i} disabled={!i&&roots.some(r=>r.protected)} onClick={()=>setCompare(!!i)}>{label}</button>)}</nav></div>
  <p>{compare?"Only matching photos in target folders can move. Remove protected libraries from the list to switch modes.":"Find identical photos across folders, even when names or formats differ. Subfolders are included."}</p>
  <section className={roots.length?"folders":"hero"}>{!roots.length?<article><Mark/><h2>{compare?"Choose two sides to compare":"Choose a photo folder"}</h2><p>{compare?"Add a target to tidy up and a library to protect.":"Browse your computer to get started."}</p><button className="primary" onClick={()=>add(false)}>{compare?"+ Add target":"+ Choose folder"}</button> {compare&&<button onClick={()=>add(true)}>Add protected library</button>}</article>:roots.map((r,i)=>
    <div className="row" key={r.path}><b>{r.protected?"Protected":compare?"Target":i+1}</b><span>{r.path}</span><i/><button disabled={!i} onClick={()=>shift(i,-1)}>Up</button><button disabled={i===roots.length-1} onClick={()=>shift(i,1)}>Down</button><button onClick={()=>setRoots(roots.filter(x=>x!==r))}>Remove</button></div>)}</section>
  {roots.length>0?<div><button onClick={()=>add(false)}>{compare?"+ Add target":"+ Add folder"}</button>{compare&&<button onClick={()=>add(true)}>+ Add protected library</button>}<i/><button className="primary" disabled={!roots.some(x=>!x.protected)||compare&&!roots.some(x=>x.protected)} onClick={()=>run()}>Start scan →</button></div>:<p>Review every match before moving files. Scanning leaves all photos in place.</p>}</>:
  <><div className="top"><button onClick={()=>{setGroups(null);setPhoto(undefined)}}>‹ Folders</button><h2>{groups.length} {groups.length===1?"group":"groups"}</h2><i/>
  <input type="search" aria-label="Filter groups" placeholder="Search names or folders" value={search} onChange={e=>setSearch(e.target.value)}/>
  <button disabled={!history.length} onClick={undo}>Undo</button>
  <select aria-label="Sort groups" value={sort} onChange={e=>setSort(+e.target.value)}>{["Most copies","Largest file","Most space recoverable"].map((x,i)=><option value={i} key={x}>{x}</option>)}</select>
  {!compare&&<select aria-label="Retention rule" value={rule} onChange={e=>change(pick(groups,+e.target.value),+e.target.value)}>{rules.map((r,i)=><option value={i} key={r}>{r}</option>)}</select>}</div>
  <p>{compare?"Checked copies will move. Protected library files stay in place.":"Checked copies will move. Select a photo and choose Keep only this copy to switch."}</p>
  <div className="review"><section>{!groups.length&&<article>No matching photos found.</article>}
  {groups.length>0&&!filtered.length&&<article>No groups match this search. <button onClick={()=>setSearch("")}>Clear search</button></article>}
  {filtered.map((g,i)=><aside key={g[0].id}><h3>Group {i+1} · {g.length} photos</h3>
  {g.map(x=><div className={"row "+(photo===x?"active":"")} key={x.id}>
   <input type="checkbox" aria-label={"Move "+x.name} disabled={x.protected||(!checked.has(x.id)&&g.every(y=>y===x||checked.has(y.id)))} checked={checked.has(x.id)} onChange={()=>change(toggle(g,x,checked))}/>
   <button className="file" onClick={()=>setPhoto(x)}>{x.name}<small>{x.path}</small></button><i/><b>{x.protected?"Protected":checked.has(x.id)?"Move":"Keep"}</b>{bytes(x.size)}</div>)}</aside>)}</section>
  {photo&&<section className="details">{preview&&preview!=="error"?<img src={preview} alt={photo.name}/>:<p>{preview?"Preview unavailable":"Loading…"}</p>}<h2>{photo.name}</h2>{photo.width} × {photo.height} px · {bytes(photo.size)}<p>{photo.path}</p>Created<br/>{date(photo.created)}<p>Modified<br/>{date(photo.modified)}</p>{!compare&&active&&<button className="primary" onClick={()=>change(keepOnly(active,photo,checked))}>Keep only this copy</button>}</section>}</div>
  <div><b>{summary}{search&&" across all groups"}</b><i/><button className="primary" disabled={!checked.size} onClick={()=>{setPrune(false);setConfirm(null)}}>Review changes →</button></div></>}
  </fieldset>
  <footer role="status">{busy?<><progress/>{busy+" · "+count}</>:status}<i/>{busy&&<button onClick={()=>invoke("cancel")}>Cancel</button>}</footer>
  {confirm!==undefined&&<Modal close={()=>setConfirm(undefined)}>
   <h2>Review changes</h2><p>{summary} · Includes files hidden by search</p>
   <ul>{ordered.flat().filter(x=>checked.has(x.id)).map(x=><li key={x.id}>{x.path}</li>)}</ul>
   <label><input type="checkbox" checked={prune} onChange={e=>setPrune(e.target.checked)}/> Permanently remove subfolders left empty</label>
   <p>Destination: {confirm??"System trash"}</p>
   <p>Every match will be rechecked. Changed files will be skipped.</p>
   <div><button onClick={()=>setConfirm(undefined)}>Back</button><i/>
   <button onClick={async()=>{if(confirm)setConfirm(null);else{const d=await invoke<string|null>("choose");if(d)setConfirm(d)}}}>{confirm?"Use trash":"Choose folder…"}</button>
   <button className="primary" onClick={()=>run(true)}>{confirm?"Move to folder":"Move to trash"}</button></div>
  </Modal>}
  {log&&<Modal close={()=>setLog(false)}><h2>Activity</h2><pre>{errors.join("\n")||"No issues reported."}</pre><button onClick={()=>setLog(false)}>Close</button></Modal>}
 </main>
}
createRoot(document.getElementById("root")!).render(<App/>)
