/* Tap and page animations */
(()=>{
  if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  const css=document.createElement("style");
  css.textContent=`
  @keyframes popIn{from{opacity:0;translate:0 36px;scale:.92}to{opacity:1;translate:0 0;scale:1}}
  dialog[open]:not(#rd){animation:popIn .42s cubic-bezier(.22,1.3,.36,1)}
  .tapdot{position:fixed;width:56px;height:56px;margin:-28px 0 0 -28px;border-radius:50%;background:var(--acc,#888);pointer-events:none;z-index:99}`;
  document.head.appendChild(css);

  const TAP="button,a[href],.card,.chip,[role=button]";
  addEventListener("click",e=>{
    const el=e.target.closest&&e.target.closest(TAP);
    if(!el||el.disabled||!el.animate)return;
    el.animate({scale:["1",".9","1.05","1"],offset:[0,.3,.7,1]},{duration:450,easing:"ease-out"});
    if(!e.clientX&&!e.clientY)return; /* keyboard click */
    const dot=document.createElement("span");
    dot.className="tapdot";dot.setAttribute("aria-hidden","true");
    dot.style.left=e.clientX+"px";dot.style.top=e.clientY+"px";
    (el.closest("dialog")||document.body).appendChild(dot);
    dot.animate({scale:["0.2","1.8"],opacity:[.35,0]},{duration:500,easing:"ease-out"}).onfinish=()=>dot.remove();
  },true);

  addEventListener("hashchange",()=>{
    const app=document.getElementById("app");
    if(app&&app.animate)app.animate({opacity:[0,1],translate:["0 22px","0 0"]},{duration:380,easing:"cubic-bezier(.22,1,.36,1)"});
  });
})();
