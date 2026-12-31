// Each connection gets its own attachment point; node positions never change.
function assignLinkAnchors(edges){
  const sides=new Map();
  for(const [index,edge] of edges.entries())for(const end of ['a','b']){
    const node=edge[end],peer=edge[end==='a'?'b':'a'];
    const dx=peer.x-node.x,dy=peer.y-node.y;
    const side=Math.abs(dx)>=Math.abs(dy)?(dx>=0?'right':'left'):(dy>=0?'bottom':'top');
    if(!sides.has(node))sides.set(node,new Map());
    const map=sides.get(node);if(!map.has(side))map.set(side,[]);
    map.get(side).push({edge,end,peer,index});
  }
  for(const [node,map] of sides)for(const [side,items] of map){
    const vertical=side==='left'||side==='right';
    items.sort((a,b)=>(vertical?a.peer.y-b.peer.y:a.peer.x-b.peer.x)||a.index-b.index);
    items.forEach(({edge,end},i)=>{
      // jsPlumb Continuous uses sideLength / (connectionCount + 1).
      const offset=3+58*(i+1)/(items.length+1);
      const x=vertical?(side==='left'?3:61):offset;
      const y=vertical?offset:(side==='top'?3:61);
      // linkPath uses centers, so supply a virtual node centered on this port.
      edge[end+'Anchor']={x:node.x+x-32,y:node.y+y-32};
    });
  }
  return edges;
}
if(typeof module!=='undefined')module.exports={assignLinkAnchors};
