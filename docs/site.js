/* The theme both pages share. Set from the head so a page never shows the other theme first */
(function(){
"use strict";
var root=document.documentElement,saved=null;
try{saved=localStorage.getItem("hetuTheme")}catch(_){}
if(saved==="dark"||saved==="light")root.dataset.theme=saved;
function set(theme){
  root.dataset.theme=theme;
  try{localStorage.setItem("hetuTheme",theme)}catch(_){}
  document.dispatchEvent(new Event("hetu-theme"));
}
document.addEventListener("click",function(ev){
  var b=ev.target.closest&&ev.target.closest("#t-dark,#t-light");
  if(b)set(b.id==="t-dark"?"dark":"light");
});
})();
