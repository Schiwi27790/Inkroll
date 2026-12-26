/* Subtle press and page transitions (transform/opacity only) */
(()=>{
  const reduce=matchMedia("(prefers-reduced-motion: reduce)");
  const ease="cubic-bezier(.22,1,.36,1)";
  const css=document.createElement("style");
  css.textContent=`
  @keyframes riseIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
  @media(prefers-reduced-motion:no-preference){
    dialog[open]:not(#rd){animation:riseIn .24s ${ease}}
    .spotlight-slide:not([hidden]) .spotlight-in{animation:riseIn .3s ${ease}}
  }`;
  document.head.appendChild(css);

  addEventListener("click",e=>{
    if(reduce.matches)return;
    const el=e.target.closest&&e.target.closest("button,a[href],[role=button]");
    if(!el||el.disabled||!el.animate)return;
    /* additive so existing CSS transforms (centred toasts, hover lifts) are kept */
    el.animate({opacity:[.72,1]},{duration:200,easing:"ease-out"});
  },true);

  addEventListener("hashchange",()=>{
    if(reduce.matches)return;
    const app=document.getElementById("app");
    if(app&&app.animate)app.animate({opacity:[0,1],transform:["translateY(8px)","none"]},{duration:240,easing:ease});
  });
})();
