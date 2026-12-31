function linkOptions(source={},target={},network={}) {
  const result={};
  for(const obj of [network,target||{},source||{}])for(const [k,v] of Object.entries(obj))if(v!==''&&v!=null)result[k]=v;
  return result;
}
function linkNumber(value,fallback,min=-10000,max=10000){const n=Number(value);return value==null||value===''||!Number.isFinite(n)?fallback:Math.max(min,Math.min(max,n))}

