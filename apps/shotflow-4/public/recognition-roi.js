(function(root){
  const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
  function adjust(region,dx,dy,resize=false){
    const r={...region};
    if(resize){r.width=clamp(r.width+dx,.1,1-r.x);r.height=clamp(r.height+dy,.03,1-r.y)}
    else{r.x=clamp(r.x+dx,0,1-r.width);r.y=clamp(r.y+dy,0,1-r.height)}
    return r;
  }
  const api={adjust};if(typeof module!=='undefined')module.exports=api;else root.ShotflowROI=api;
})(globalThis);
