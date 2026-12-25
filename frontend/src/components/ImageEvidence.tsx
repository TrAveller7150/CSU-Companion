import { useState } from 'react';
import { postAcademic } from './AcademicPanel';

export function ImageEvidence({token,id}:{token?:string|null;id:string}) {
  const [loading,setLoading]=useState(false);
  const [preview,setPreview]=useState<{image:string;thumbnail:boolean}|null>();
  if (!token || !id.startsWith('ocr-')) return null;
  return <div className="my-2 text-xs">
    <button type="button" disabled={loading} className="font-medium text-accent" onClick={async()=>{
      if (preview) {setPreview(undefined);return;}
      setLoading(true);
      const result=await postAcademic<{image:string;thumbnail:boolean}>(token,'image-source',{id});
      setPreview(result.ok ? result.data : null);
      setLoading(false);
    }}>{loading?'正在读取本机图片…':preview?'收起图片':'图片识别 · 查看来源图片'}</button>
    {preview===null && <p role="status">本机图片不可用，仍可核对识别文字。</p>}
    {preview && <div className="mt-2 max-h-96 overflow-auto">
      {preview.thumbnail && <p>仅有缩略图</p>}
      <img src={preview.image} alt="微信群通知来源" className="h-auto max-w-none" />
    </div>}
  </div>;
}
