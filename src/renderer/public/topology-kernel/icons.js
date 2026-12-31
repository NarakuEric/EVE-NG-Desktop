function topologyIcon(item,isNetwork=false){
  // Explicit UNL icons always win, including old filenames with spaces.
  const icon=String(item.icon||'').trim();
  return icon|| (isNetwork?'cloud.png':'');
}
function topologyIconUrl(item,isNetwork=false){
  const name=topologyIcon(item,isNetwork).replace(/\\/g,'/').split('/').pop();
  return name?'icons/'+encodeURIComponent(name):'';
}
if(typeof module!=='undefined')module.exports={topologyIcon,topologyIconUrl};
