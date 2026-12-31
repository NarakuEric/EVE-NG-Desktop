// Import visual content only: lab HTML is data, never executable application code.
function readObjects(doc) {
  return [...doc.querySelectorAll('objects > textobjects > textobject')].map(o => {
    const raw=o.querySelector('data')?.textContent.trim()||'';
    let html;
    try { html=raw.startsWith('<')?raw:new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(raw.replace(/\s/g,'')),c=>c.charCodeAt(0))); }
    catch { throw Error(`画布对象 ${o.getAttribute('id')} 解码失败`); }
    const t=document.createElement('template');t.innerHTML=html;
    const allowed=new Set('div span p br strong b em i u s sub sup ul ol li table tbody thead tr td th img svg g rect circle ellipse line polyline polygon path text tspan defs lineargradient radialgradient stop'.split(' '));
    const attributes=new Set('style width height x y x1 x2 y1 y2 cx cy r rx ry d points viewbox preserveaspectratio fill fill-opacity stroke stroke-width stroke-dasharray stroke-opacity opacity transform font-size font-family font-weight text-anchor offset stop-color stop-opacity colspan rowspan alt'.split(' '));
    for(const e of [...t.content.querySelectorAll('*')]) {
      if(!allowed.has(e.localName.toLowerCase())||e.classList.contains('ui-resizable-handle')){e.remove();continue;}
      for(const a of [...e.attributes]) {
        if(a.name==='src'&&e.localName==='img') {
          if(!/^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z\d+/=\s]+$/i.test(a.value)&&!/^https?:\/\//i.test(a.value)&&!/^icons\/[\w .%-]+$/i.test(a.value)){e.removeAttribute('src');e.alt='图片资源未嵌入 UNL：'+a.value;}
        }else if(!attributes.has(a.name.toLowerCase()))e.removeAttribute(a.name);
      }
      if(e.hasAttribute('style'))for(const prop of [...e.style]) {
        const value=e.style.getPropertyValue(prop);
        if(/url\s*\(|expression|@import|javascript|\\/i.test(value)||! /^(position|left|top|right|bottom|width|height|min-width|max-width|min-height|max-height|z-index|display|opacity|transform|transform-origin|color|background-color|font[\w-]*|text[\w-]*|line-height|letter-spacing|white-space|word[\w-]*|border[\w-]*|padding[\w-]*|margin[\w-]*|vertical-align|list-style-type)$/.test(prop))e.style.removeProperty(prop);
      }
      for(const attr of ['fill','stroke'])if(/url\s*\(/i.test(e.getAttribute(attr)||''))e.removeAttribute(attr);
      if(e.localName==='img'){e.referrerPolicy='no-referrer';e.addEventListener('error',()=>{e.alt='图片无法加载：'+(e.getAttribute('src')||e.alt);});}
    }
    const root=t.content.firstElementChild||document.createElement('div');
    const x=parseFloat(root.style.left)||0,y=parseFloat(root.style.top)||0;
    const parsedZ=parseInt(root.style.zIndex),z=Number.isFinite(parsedZ)?parsedZ:0;
    root.style.position='relative';root.style.left='0';root.style.top='0';root.style.margin='0';root.style.display='flow-root';root.style.cursor='default';
    return {root,x,y,z,id:o.getAttribute('id'),width:0,height:0};
  });
}

