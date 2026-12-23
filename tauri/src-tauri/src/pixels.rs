use anyhow::{ensure,Result};
use image::{AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use std::{io::{BufReader,Cursor},path::Path,fs::File};
use base64::Engine;

pub struct Pixels {
    pub width:u32, pub height:u32, pub data:Vec<u8>
}

impl Pixels {
    fn push(&mut self, im:DynamicImage) -> Result<()> {
        let (w,h)=(im.width(),im.height());
        ensure!(w>0 && h>0 && self.data.len() as u64+8+8*w as u64*h as u64<=512*1024*1024,"Decoded image exceeds memory limit");
        if self.data.is_empty(){ self.width=w; self.height=h; }
        self.data.extend(w.to_le_bytes());
        self.data.extend(h.to_le_bytes());
        for n in im.into_rgba16().into_raw(){self.data.extend(n.to_le_bytes());}
        Ok(())
    }
    pub fn thumbnail(&self)->Result<String>{
        let n=self.width as usize*self.height as usize*8;
        let rgba=self.data[8..8+n].chunks_exact(2).map(|x|x[1]).collect::<Vec<u8>>();
        let buf=image::RgbaImage::from_raw(self.width,self.height,rgba).unwrap();
        let mut out=Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(buf).thumbnail(560,420).write_to(&mut out,ImageFormat::Png)?;
        Ok(format!("data:image/png;base64,{}",base64::engine::general_purpose::STANDARD.encode(out.into_inner())))
    }
}

pub fn decode(path:&Path)->Result<Pixels>{
    let mut out=Pixels{width:0,height:0,data:Vec::new()};
    let reader=ImageReader::new(BufReader::new(File::open(path)?)).with_guessed_format()?;
    let open=||File::open(path).map(BufReader::new);
    macro_rules! frames {
        ($anim:expr,$orientation:expr)=>{{
            for frame in $anim.into_frames(){
                let mut im=DynamicImage::ImageRgba8(frame?.into_buffer());
                im.apply_orientation($orientation);
                out.push(im)?;
            }
        }}
    }
    match reader.format(){
        Some(ImageFormat::Gif)=>{
            let d=image::codecs::gif::GifDecoder::new(open()?)?;
            frames!(d,image::metadata::Orientation::NoTransforms);
        }
        Some(ImageFormat::Png)=>{
            let mut d=image::codecs::png::PngDecoder::new(open()?)?;
            let o=d.orientation()?;
            if d.is_apng()?{
                ensure!(d.color_type().bytes_per_pixel()<=d.color_type().channel_count(),"16-bit APNG unsupported");
                frames!(d.apng()?,o);
            }else{
                let mut im=DynamicImage::from_decoder(d)?;
                im.apply_orientation(o);
                out.push(im)?;
            }
        }
        Some(ImageFormat::WebP)=>{
            let mut d=image::codecs::webp::WebPDecoder::new(open()?)?;
            let o=d.orientation()?;
            if d.has_animation(){frames!(d,o);}
            else{
                let mut im=DynamicImage::from_decoder(d)?;
                im.apply_orientation(o);
                out.push(im)?;
            }
        }
        Some(ImageFormat::Bmp)|Some(ImageFormat::Jpeg)=>{
            let mut d=reader.into_decoder()?;
            let o=d.orientation()?;
            let mut im=DynamicImage::from_decoder(d)?;
            im.apply_orientation(o);
            out.push(im)?;
        }
        _=>{
            // Preserve frame boundaries for delegate formats by exporting a PAM sequence.
            let mut cmd=std::process::Command::new("magick");
            #[cfg(windows)] {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let native=path.to_str().ok_or_else(||anyhow::anyhow!("Invalid path"))?;
            #[cfg(windows)]
            let native=native.strip_prefix(r"\\?\").filter(|s|s.as_bytes().get(1)==Some(&b':')).unwrap_or(native);
            let output=cmd.args(["-limit","memory","384MiB","-limit","disk","2GiB","-regard-warnings",native,"-coalesce","-auto-orient","+repage","-colorspace","sRGB","-alpha","on","-type","TrueColorAlpha","-depth","16","pam:-"]).output()?;
            ensure!(output.status.success(),"ImageMagick could not decode this file");
            let mut input=&output.stdout[..];
            while !input.is_empty(){
                let end=input.windows(7).position(|x|x==b"ENDHDR\n").ok_or_else(||anyhow::anyhow!("Missing PAM header"))?+7;
                let header=std::str::from_utf8(&input[..end])?;
                let field=|prefix:&str|->Result<u32>{ Ok(header.lines().find_map(|s|s.strip_prefix(prefix)).ok_or_else(||anyhow::anyhow!("Bad header"))?.parse()?) };
                let (w,h)=(field("WIDTH ")?,field("HEIGHT ")?);
                ensure!(field("MAXVAL ")?==65535 && field("DEPTH ")?==4 && w>0 && h>0,"Unexpected sample depth");
                let n=usize::try_from(w as u64*h as u64)?.checked_mul(8).ok_or_else(||anyhow::anyhow!("Image too large"))?;
                ensure!(n<=input.len()-end && n+out.data.len()<=512*1024*1024,"Invalid or oversized image");
                if out.data.is_empty(){out.width=w;out.height=h;}
                out.data.extend(w.to_le_bytes());
                out.data.extend(h.to_le_bytes());
                for pair in input[end..end+n].chunks_exact(2){out.data.extend([pair[1],pair[0]]);}
                input=&input[end+n..];
            }
        }
    }
    ensure!(!out.data.is_empty(),"Empty image");
    Ok(out)
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn samples_and_shape(){
        let make=|w,h,n|{let mut p=Pixels{width:0,height:0,data:vec![]};
            p.push(DynamicImage::ImageRgba16(image::ImageBuffer::from_pixel(w,h,image::Rgba([n,1,2,65535])))).unwrap();p.data};
        assert_ne!(make(1,2,10),make(1,2,11));
        assert_ne!(make(1,2,10),make(2,1,10));
    }
}