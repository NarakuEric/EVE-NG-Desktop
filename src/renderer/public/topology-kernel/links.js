function linkOptions(source={},target={},network={}) {
  const result={};
  for(const obj of [network,target||{},source||{}])for(const [k,v] of Object.entries(obj))if(v!==''&&v!=null)result[k]=v;
  return result;
}
function linkNumber(value,fallback,min=-10000,max=10000){const n=Number(value);return value==null||value===''||!Number.isFinite(n)?fallback:Math.max(min,Math.min(max,n))}
function linkPath(a,b,options={}) {
  const x=a.x+32,y=a.y+32,X=b.x+32,Y=b.y+32,dx=X-x,dy=Y-y;
  const type=(options.linkstyle||'Straight').toLowerCase();
  const horizontal=Math.abs(dx)>=Math.abs(dy),sign=Math.sign(horizontal?dx:dy)||1;
  const start=`M ${x} ${y}`;
  if(type==='bezier'){
    const c=linkNumber(options.beziercurviness,150,0);
    return `${start} C ${x+(horizontal?sign*c:0)} ${y+(horizontal?0:sign*c)} ${X-(horizontal?sign*c:0)} ${Y-(horizontal?0:sign*c)} ${X} ${Y}`;
  }
  if(type==='statemachine'||type==='arc'){
    const c=linkNumber(options.curviness,10),length=Math.hypot(dx,dy)||1;
    return `${start} Q ${(x+X)/2-dy/length*c} ${(y+Y)/2+dx/length*c} ${X} ${Y}`;
  }
  if(type==='flowchart'||type==='orthogonal'){
    const stub=linkNumber(options.stub,0,0),mid=1-linkNumber(options.midpoint,.5,0,1);
    const p=horizontal?[x+sign*stub,y]:[x,y+sign*stub],q=horizontal?[X-sign*stub,Y]:[X,Y-sign*stub];
    const m=horizontal?p[0]+(q[0]-p[0])*mid:p[1]+(q[1]-p[1])*mid;
    const points=horizontal?[[x,y],p,[m,y],[m,Y],q,[X,Y]]:[[x,y],p,[x,m],[X,m],q,[X,Y]];
    const radius=linkNumber(options.round,0,0);
    let path=start;
    for(let i=1;i<points.length-1;i++){
      const prev=points[i-1],v=points[i],next=points[i+1];
      const l1=Math.hypot(v[0]-prev[0],v[1]-prev[1]),l2=Math.hypot(next[0]-v[0],next[1]-v[1]);
      const r=Math.min(radius,l1/2,l2/2);
      if(!r){path+=` L ${v[0]} ${v[1]}`;continue;}
      const before=[v[0]+(prev[0]-v[0])*r/l1,v[1]+(prev[1]-v[1])*r/l1],after=[v[0]+(next[0]-v[0])*r/l2,v[1]+(next[1]-v[1])*r/l2];
      path+=` L ${before.join(' ')} Q ${v.join(' ')} ${after.join(' ')}`;
    }
    return path+` L ${X} ${Y}`;
  }
  return `${start} L ${X} ${Y}`;
}
if(typeof module!=='undefined')module.exports={linkOptions,linkPath,linkNumber};

