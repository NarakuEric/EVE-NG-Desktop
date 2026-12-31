// Defaults verified against the user's EVE-NG EditLab component.
function topologyLayer(element){
 const explicit=element.getAttribute('data-z');
 if(explicit!==null&&Number.isFinite(Number(explicit)))return Number(explicit);
 return element.classList.contains('interface-layer')||element.classList.contains('port')?1002:1000;
}
function orderTopologyLayers(scene){
 [...scene.children].map((element,index)=>({element,index,z:topologyLayer(element)}))
 .sort((a,b)=>a.z-b.z||a.index-b.index).forEach(({element})=>scene.append(element));
}
if(typeof module!=='undefined')module.exports={topologyLayer,orderTopologyLayers};

