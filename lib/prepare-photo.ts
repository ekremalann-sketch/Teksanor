import {stripJpegMetadata,stripWebpMetadata,webpSize} from "./photo-policy";

const toBlob=(canvas:HTMLCanvasElement,type:string,quality:number)=>new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,type,quality));

/**
 * Fotoğrafı cihazda küçültüp yeniden kodlar; konum ve cihaz bilgisi yüklemeden önce silinir.
 * Tarayıcı WebP üretemiyorsa (iPhone) canvas başka türde dosya döndürür; türü çıktının kendisinden okunur ve
 * ek bilgisi temizlenmiş JPEG'e geçilir.
 */
export async function preparePhoto(file:File,{prefer="image/jpeg",baseName}:{prefer?:"image/webp"|"image/jpeg";baseName?:string}={}):Promise<File>{
 if(file.type==="application/pdf")return file;
 if(file.size>20*1024*1024)throw new Error("Fotoğraf 20 MB sınırını aşıyor.");
 let image:ImageBitmap;
 try{image=await createImageBitmap(file);}catch{throw new Error("Bu görsel açılamadı. JPEG veya PNG fotoğraf seçin.");}
 try{
  if(image.width*image.height>40000000)throw new Error("Fotoğraf çözünürlüğü çok yüksek.");
  const scale=Math.min(1,1600/Math.max(image.width,image.height));const canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
  const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Fotoğraf işlenemedi.");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const name=baseName||file.name.replace(/\.[^.]+$/,"")||"saha";
  if(prefer==="image/webp"){
   const webp=await toBlob(canvas,"image/webp",0.8);
   if(webp?.type==="image/webp"){
    const clean=stripWebpMetadata(await webp.arrayBuffer());
    if(clean&&webpSize(clean))return new File([clean],`${name}.webp`,{type:"image/webp",lastModified:Date.now()});
   }
  }
  const jpeg=await toBlob(canvas,"image/jpeg",0.85);
  const clean=jpeg?.type==="image/jpeg"?stripJpegMetadata(await jpeg.arrayBuffer()):null;
  if(!clean)throw new Error("Fotoğraf hazırlanamadı. Başka bir fotoğraf deneyin.");
  return new File([clean],`${name}.jpg`,{type:"image/jpeg",lastModified:Date.now()});
 }finally{image.close();}
}
