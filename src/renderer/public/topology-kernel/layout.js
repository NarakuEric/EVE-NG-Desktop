function boxesOverlap(a,b,gap=6){return a.x<b.x+b.width+gap&&a.x+a.width+gap>b.x&&a.y<b.y+b.height+gap&&a.y+a.height+gap>b.y}
function freeLabelBox(box,occupied){
  const free=b=>!occupied.some(o=>boxesOverlap(b,o));
  if(free(box))return {...box};
  for(let r=12;r<=240;r+=12){
    for(const [dx,dy] of [[0,r],[0,-r],[r,0],[-r,0],[r,r],[-r,r],[r,-r],[-r,-r]]){
      const b={...box,x:box.x+dx,y:box.y+dy};if(free(b))return b;
    }
  }
  // Dense diagrams get extra canvas space instead of hidden or overlapping text.
  return {...box,x:Math.max(box.x,...occupied.map(o=>o.x+o.width))+12};
}
function avoidTextOverlap(scene,objects){
  scene.querySelectorAll('.label-guide').forEach(e=>e.remove());
  scene.querySelectorAll('[data-layout-dx]').forEach(e=>{e.removeAttribute('transform');e.removeAttribute('data-layout-dx')});
  const inverse=scene.getScreenCTM().inverse();
  const bounds=e=>{
    const r=e.getBoundingClientRect();
    const corners=[[r.left,r.top],[r.right,r.top],[r.right,r.bottom],[r.left,r.bottom]].map(([x,y])=>new DOMPoint(x,y).matrixTransform(inverse));
    const x=Math.min(...corners.map(p=>p.x)),y=Math.min(...corners.map(p=>p.y));
    return {x,y,width:Math.max(...corners.map(p=>p.x))-x,height:Math.max(...corners.map(p=>p.y))-y};
  };
  const occupied=[...scene.querySelectorAll('.node image')].map(bounds);
  // Reserve the actual curve, not its large enclosing rectangle.
  for(const line of scene.querySelectorAll('.connection')){
    const length=line.getTotalLength();
    for(let t=0;t<=length;t+=8){const p=line.getPointAtLength(t);occupied.push({x:p.x-4,y:p.y-4,width:8,height:8})}
  }
  const descriptions=objects.filter(o=>o.root.textContent.trim()||o.root.querySelector('img')).map(o=>o.element);
  const labels=[...scene.querySelectorAll('.node > text'),...descriptions,...scene.querySelectorAll(':scope > text.port')];
  let moved=0;
  for(const e of labels){
    if(getComputedStyle(e).display==='none')continue;
    let box=bounds(e);
    // Include overflowing rich text and transformed children in the measured area.
    if(e.tagName.toLowerCase()==='foreignobject')for(const child of e.querySelectorAll('*')){
      const r=bounds(child),right=Math.max(box.x+box.width,r.x+r.width),bottom=Math.max(box.y+box.height,r.y+r.height);
      box.x=Math.min(box.x,r.x);box.y=Math.min(box.y,r.y);box.width=right-box.x;box.height=bottom-box.y;
    }
    if(!box.width||!box.height)continue;
    const placed=freeLabelBox(box,occupied),dx=placed.x-box.x,dy=placed.y-box.y;
    if(dx||dy){e.setAttribute('transform',`translate(${dx} ${dy})`);e.setAttribute('data-layout-dx',dx);moved++;
      const guide=document.createElementNS('http://www.w3.org/2000/svg','line');
      for(const [k,v] of Object.entries({x1:box.x+box.width/2,y1:box.y+box.height/2,x2:placed.x+placed.width/2,y2:placed.y+placed.height/2,class:'label-guide',stroke:'#9aadb9','stroke-width':.7,'stroke-dasharray':'2 4','pointer-events':'none'}))guide.setAttribute(k,v);
      scene.insertBefore(guide,scene.firstChild);
    }
    occupied.push(placed);
  }
  return moved;
}
if(typeof module!=='undefined')module.exports={boxesOverlap,freeLabelBox};
