#![cfg_attr(not(debug_assertions), windows_subsystem="windows")]
mod pixels;
use anyhow::{ensure,Result as Checked};
use pixels::decode;
use serde::{Serialize,Deserialize};
use std::{collections::{HashMap,HashSet},path::{Path,PathBuf},fs,sync::{Mutex,atomic::{AtomicBool,AtomicUsize,Ordering::SeqCst}},time::{SystemTime,UNIX_EPOCH}};
use walkdir::WalkDir;

#[derive(Clone,Deserialize)]
struct Root {path:PathBuf,protected:bool}
#[derive(Clone,Serialize)]
struct Photo{
    id:usize,path:PathBuf,name:String,rank:usize,protected:bool,size:u64,
    modified:u64,created:u64,width:u32,height:u32,
    #[serde(skip)] stamp:SystemTime,
    #[serde(skip)] hash:blake3::Hash,
}
#[derive(Default,Clone,Serialize)]
struct Report{groups:Vec<Vec<Photo>>,errors:Vec<String>,count:usize}
#[derive(Default)]
struct Session{roots:Vec<Root>,report:Report}
static SESSION:Mutex<Option<Session>>=Mutex::new(None);
static STOP:AtomicBool=AtomicBool::new(false);
static PROGRESS:AtomicUsize=AtomicUsize::new(0);
static ID:AtomicUsize=AtomicUsize::new(1);
fn millis(t:SystemTime)->u64{t.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64}
fn separate(a:&Path,b:&Path)->bool{!a.starts_with(b)&&!b.starts_with(a)}
fn read_photo(p:&Path,rank:usize,protected:bool)->Checked<Photo>{
    let m=p.symlink_metadata()?;
    ensure!(m.is_file()&&p.canonicalize()?==p,"Unexpected link");
    let data=decode(p)?;
    let x=Photo{id:ID.fetch_add(1,SeqCst),name:p.file_name().unwrap().to_string_lossy().into_owned(),
        path:p.to_owned(),rank,protected,size:m.len(),modified:millis(m.modified()?),
        created:millis(m.created().unwrap_or(m.modified()?)),width:data.width,height:data.height,
        stamp:m.modified()?,hash:blake3::hash(&data.data)};
    verify(&x)?;
    Ok(x)
}
fn verify(x:&Photo)->Checked<()>{
    let m=x.path.symlink_metadata()?;
    ensure!(m.is_file()&&x.path.canonicalize()?==x.path&&m.len()==x.size&&m.modified()?==x.stamp,"File changed");
    Ok(())
}
fn identical(a:&Photo,b:&Photo)->Checked<()>{
    verify(a)?;verify(b)?;
    let first=decode(&a.path)?;
    let second=decode(&b.path)?;
    ensure!(first.data==second.data&&blake3::hash(&first.data)==a.hash&&a.hash==b.hash,"Pixels changed");
    verify(a)?;verify(b)
}
fn collect(mut roots:Vec<Root>)->Checked<Session>{
    ensure!(roots.iter().any(|r|!r.protected),"Add a target folder");
    for r in &mut roots{r.path=r.path.canonicalize()?;ensure!(r.path.is_dir(),"Invalid folder");}
    let compare=roots.iter().any(|r|r.protected);
    let mut report=Report::default();
    let mut buckets:HashMap<blake3::Hash,Vec<Photo>>=HashMap::new();
    for (rank,r) in roots.iter().enumerate(){
        ensure!(roots[..rank].iter().all(|q|separate(&q.path,&r.path)),"Overlapping folders");
        for entry in WalkDir::new(&r.path).follow_links(false){
            ensure!(!STOP.load(SeqCst),"Scan cancelled");
            let item=match entry{Ok(e)=>e,Err(e)=>{report.errors.push(e.to_string());continue}};
            if !item.file_type().is_file(){continue}
            let path=item.path();
            let ext=path.extension().unwrap_or_default().to_string_lossy().to_lowercase();
            if !"jpg jpeg jfif jpe png apng gif webp bmp tif tiff avif heif heic jxl jp2 tga dng arw cr2 cr3 nef nrw orf raf rw2 pef srw raw 3fr".split_whitespace().any(|e|e==ext){continue}
            report.count+=1;
            PROGRESS.store(report.count,SeqCst);
            match read_photo(path,rank,r.protected){
                Ok(x)=>buckets.entry(x.hash).or_default().push(x),
                Err(e)=>report.errors.push(format!("{} — {e}",path.display()))
            }
        }
    }
    for g in buckets.into_values(){
        if g.len()<2||compare&&(!g.iter().any(|x|x.protected)||!g.iter().any(|x|!x.protected)){continue}
        let mut verified=true;
        for x in &g[1..]{
            ensure!(!STOP.load(SeqCst),"Scan cancelled");
            if let Err(e)=identical(&g[0],x){report.errors.push(format!("{} — {e}",x.path.display()));verified=false;break}
        }
        if verified{report.groups.push(g)}
    }
    ensure!(!STOP.load(SeqCst),"Scan cancelled");
    Ok(Session{roots,report})
}

fn move_one(x:&Photo,keep:&Photo,root:&Root,dest:Option<&Path>,prune:bool)->Checked<()>{
    ensure!(!root.protected&&!x.protected&&x.path.starts_with(&root.path),"Protected file");
    identical(keep,x)?;
    ensure!(!STOP.load(SeqCst),"Stopped");
    if let Some(d)=dest{
        ensure!(d.canonicalize()?==d,"Destination changed");
        let mut target=d.join(&x.name);
        let mut n=1;
        while target.try_exists()?{
            target=d.join(format!("{} ({n}).{}",x.path.file_stem().unwrap().to_string_lossy(),x.path.extension().unwrap().to_string_lossy()));
            n+=1;
        }
        let mut tmp=tempfile::NamedTempFile::new_in(d)?;
        let mut src=fs::File::open(&x.path)?;
        ensure!(std::io::copy(&mut src,&mut tmp)?==x.size,"Incomplete copy");
        tmp.as_file().sync_all()?;
        verify(x)?;verify(keep)?;
        ensure!(!STOP.load(SeqCst),"Stopped");
        tmp.persist_noclobber(&target)?;
        verify(x)?;verify(keep)?;
        fs::remove_file(&x.path)?;
    }else{trash::delete(&x.path)?;}
    if prune{
        let mut current=x.path.parent();
        while let Some(p)=current{
            if p==root.path||!p.starts_with(&root.path)||p.canonicalize()?!=p||fs::remove_dir(p).is_err(){break}
            current=p.parent();
        }
    }
    Ok(())
}
fn execute(s:&Session,ids:HashSet<usize>,destination:Option<PathBuf>,prune:bool)->Checked<Report>{
    let mut result=Report::default();
    let dest=destination.map(|d|d.canonicalize()).transpose()?;
    if let Some(d)=&dest{ensure!(d.is_dir()&&s.roots.iter().all(|r|separate(d,&r.path)),"Choose a separate destination folder");}
    let mut plan=vec![];
    for g in &s.report.groups{
        let keep=g.iter().find(|x|x.protected).or_else(||g.iter().find(|x|!ids.contains(&x.id))).ok_or_else(||anyhow::anyhow!("Keep one copy per group"))?;
        for x in g.iter().filter(|x|ids.contains(&x.id)){
            ensure!(!x.protected,"Protected file");
            plan.push((x,keep));
        }
    }
    ensure!(!plan.is_empty()&&ids.len()==plan.len(),"Invalid selection");
    for (i,(x,keep)) in plan.into_iter().enumerate(){
        if STOP.load(SeqCst){result.errors.push("Stopped by user".into());break}
        PROGRESS.store(i+1,SeqCst);
        match move_one(x,keep,&s.roots[x.rank],dest.as_deref(),prune){
            Ok(())=>result.count+=1,
            Err(e)=>result.errors.push(format!("{} — {e}",x.path.display()))
        }
    }
    Ok(result)
}
#[tauri::command]
fn progress()->usize{PROGRESS.load(SeqCst)}
#[tauri::command]
fn cancel(){STOP.store(true,SeqCst);}
#[tauri::command]
async fn choose()->Option<String>{
    rfd::AsyncFileDialog::new().pick_folder().await.map(|p|p.path().to_string_lossy().into_owned())
}
#[tauri::command]
async fn preview(id:usize)->Result<String,String>{
    tauri::async_runtime::spawn_blocking(move||{
        let p=SESSION.try_lock().map_err(|_|"Busy")?.as_ref().and_then(|s|s.report.groups.iter().flatten().find(|x|x.id==id)).map(|x|x.path.clone()).ok_or("Unknown photo")?;
        decode(&p).and_then(|d|d.thumbnail()).map_err(|e|e.to_string())
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn scan(roots:Vec<Root>)->Result<Report,String>{
    tauri::async_runtime::spawn_blocking(move||{
        let mut state=SESSION.try_lock().map_err(|_|"Busy".to_string())?;
        *state=None;
        STOP.store(false,SeqCst);PROGRESS.store(0,SeqCst);
        let s=collect(roots).map_err(|e|e.to_string())?;
        let report=s.report.clone();
        *state=Some(s);
        Ok(report)
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn clean(ids:HashSet<usize>,destination:Option<PathBuf>,prune:bool)->Result<Report,String>{
    tauri::async_runtime::spawn_blocking(move||{
        let mut state=SESSION.try_lock().map_err(|_|"Busy".to_string())?;
        let s=state.as_ref().ok_or_else(||"Scan first".to_string())?;
        STOP.store(false,SeqCst);PROGRESS.store(0,SeqCst);
        let result=execute(s,ids,destination,prune).map_err(|e|e.to_string())?;
        *state=None;
        Ok(result)
    }).await.map_err(|e|e.to_string())?
}
fn main(){
    tauri::Builder::default().invoke_handler(tauri::generate_handler![choose,progress,cancel,preview,scan,clean])
        .run(tauri::generate_context!()).expect("Could not start Duplicate Image Cleaner");
}
#[cfg(test)]
mod scan_tests {
    use super::*;
    #[test]
    fn reference_protection_and_changed_target() -> Checked<()> {
        let t=tempfile::tempdir()?;
        let a=t.path().join("reference");
        let b=t.path().join("target");
        let d=t.path().join("output");
        for p in [&a,&b,&d]{fs::create_dir(p)?;}
        let im=image::RgbImage::from_pixel(3,2,image::Rgb([12u8,34,56]));
        im.save(a.join("42.png"))?;
        im.save(b.join("24.bmp"))?;
        let roots=vec![Root{path:a.clone(),protected:true},Root{path:b.clone(),protected:false}];
        let s=collect(roots)?;
        assert_eq!(s.report.groups.len(),1);
        let g=&s.report.groups[0];
        assert!(execute(&s,HashSet::from([g[0].id]),Some(d.clone()),false).is_err());
        fs::write(b.join("24.bmp"),b"changed")?;
        let result=execute(&s,HashSet::from([g[1].id]),Some(d),false)?;
        assert_eq!(result.count,0);
        assert!(a.join("42.png").exists()&&b.join("24.bmp").exists());
        Ok(())
    }
}
