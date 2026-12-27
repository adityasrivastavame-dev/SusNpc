// The coast is drawn on a small integer grid. Cache the scenery and only
// repaint the water, birds and bus while the postcard is in view.
export function mountCoast(canvas, drive, light) {
  const bg = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const pen = bg.getContext("2d");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const ink = "#16243b", red = "#ee4427", cream = "#fff6df";
  let seed, width, center, visible, timer, start = null, night = false;
  const rand = n => (seed = seed * 16807 % 2147483647) % n;
  const rect = (x,y,w,h,color,brush=pen) => {
    brush.fillStyle = color;
    brush.fillRect(Math.round(x),Math.round(y),w,h);
  };
  function oval(x,y,rx,ry,c,brush) {
    for(let i=-ry; i<=ry; i++) {
      const r = Math.round(rx*Math.sqrt(1-(i/(ry+.25))**2));
      rect(x-r,y+i,r*2+1,1,c,brush);
    }
  }
  function line(x,y,toX,toY,c,size=1) {
    const n=Math.max(Math.abs(toX-x),Math.abs(toY-y),1);
    for(let i=0;i<=n;i++) rect(x+(toX-x)*i/n,y+(toY-y)*i/n,size,size,c);
  }
  function pine(x,y,h) {
    const green="#13615a";
    rect(x-1,y-h,3,h,"#532f32");
    line(x,y-h+15,x+10,y-h+4,ink,2);
    line(x,y-h+11,x-13,y-h+2,ink,2);
    for(let i=0;i<24;i++) {
      const u=x+rand(39)-19,v=y-h+rand(7)+Math.floor(Math.abs(x-u)/4);
      oval(u,v,6,4,ink);
      oval(u,v-3,6,4,green);
      oval(u-1,v-5,4,2,"#31865a");
    }
  }
  function house(x,y,w,h,tone) {
    const [wall,side]=tone;
    rect(x,y,w,h,wall);
    rect(x+w-4,y,5,h,side);
    rect(x-1,y-1,w+3,2,"#9f4f43");
    rect(x+1,y-3,w-1,2,"#e57642");
    if(rand(2)) rect(x+2,y-5,2,3,side);
    for(let j=3;j<h-1;j+=6) {
      for(let i=2;i<w-5;i+=4) {
        rect(x+i,y+j,2,3,rand(6)?"#365469":cream);
        rect(x+i,y+j+3,2,1,side);
        if(night && rand(3)) rect(x+i,y+j,2,2,"#ffca56");
      }
    }
  }
  function porto(x) {
    const tones=[["#ffcd79","#de8056"],["#ffe9b6","#db9c72"],["#ee8764","#b26255"],["#fff6d8","#deb88a"]];
    const hill = u => Math.round(69+Math.abs(u-101)*.39);
    for(let row=0; row<3; row++) {
      for(let i=6-row*9;i<width-x+30;i+=13+rand(6)) {
        const y=hill(i)+row*15-rand(11);
        if(rand(3)===0) oval(x+i,y+1,2,10,"#237259");
        house(x+i,y,13+rand(9),33,tones[rand(tones.length)]);
      }
      if(row===0) {
        // Duomo, drum and campanile
        const u=x+94;
        rect(u-14,57,29,25,"#fff2c9");
        rect(u+9,57,8,25,"#cd9266");
        oval(u,51,10,12,"#447a82");
        oval(u-3,51,6,11,"#74b9ac");
        rect(u-2,36,5,5,"#f9d493"); rect(u,31,1,6,ink); rect(u-1,33,3,1,ink);
        rect(u-11,51,23,10,"#ffe7a7");rect(u+6,51,6,10,"#e49c62");
        for(let i=-8;i<10;i+=4)rect(u+i,53,2,5,"#775758");
        rect(u-15,60,32,2,"#a65c44");
        for(let i=-11;i<14;i+=5)rect(u+i,63,2,14,"#d3986e");
        rect(u+18,49,9,30,cream);rect(u+24,49,3,30,"#e79c6c");
        rect(u+17,47,11,2,"#a15141");rect(u+20,51,3,6,ink);
        for(let i=0;i<5;i++) rect(u+22-i,37+i*2,1+i*2,2,"#cb5835");
      }
    }
  }
  function scenery() {
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h) return;
    seed=1424;
    width=Math.round(w/h*192);
    center=Math.round(width*(w<760?.5:.709));
    canvas.height=bg.height=192;
    canvas.width=bg.width=width;
    drive.style.left=((center-78)/width*100)+"%";
    drive.style.width=(156/width*100)+"%";
    // Sky, scattered cumulus, Alpine foothills.
    ["#85d5f7","#94defb","#a9e6fa","#c0edfa","#e0f6f7"].forEach((c,i)=>rect(0,i*21,width,24,c));
    const sun=center-61;
    oval(sun,44,19,19,"#fff3af"); oval(sun,44,16,16,"#ffdf67");
    for(const [x,y,size] of [[center-171,21,59],[center+24,29,62],[center-34,64,83],[center+132,15,51],[15,64,74],[center-238,80,85],[center-98,56,40]]) {
      for(let i=0;i<size;i+=4) {
        const r=Math.floor(Math.sin(i/size*Math.PI)*size/7)+rand(4);
        oval(x+i,y-r,8,r,cream);
      }
      rect(x-12,y,size+23,2,cream);
      rect(x+5,y+2,size-9,2,"#d8f3f5");
    }
    for(let i=0;i<3;i++) {
      for(let u=0;u<width;u++) {
        const x=u-center;
        const y=Math.round(85+10*i-8*Math.cos(x/31+i*2)-4*Math.sin(x/12)+rand(3)-Math.min(33,Math.max(0,x-45)*.38));
        rect(u,y,1,120-y,["#88c3d6","#579ab4","#277e93"][i]);
      }
    }
    porto(center+5);
    rect(0,110,width,50,"#118dc2");
    rect(0,110,width,2,"#c0f6ef");
    rect(0,126,width,21,"#22b8d5");
    for(let i=0;i<width;i++) rect(rand(width),112+rand(35),rand(10)+1,1,["#54d4df","#9aeae8","#137cb8"][rand(3)]);
    for(let i=-16; i<width-center;i+=2) {
      const y=117+Math.round(i/9)+rand(4);
      rect(center+i,108,2,y-108,"#397d62");
      oval(center+i,y,4,2,"#355e67");
      if(i%8===0) oval(center+i,y-4,6,3,"#639658");
    }
    // A small sail off the breakwater.
    for(const [x,y] of [[center-111,126],[center-41,117],[27,121]]) {
      rect(x,y-17,1,17,ink);
      for(let i=0;i<13;i++) rect(x-Math.floor(i*.55)-1,y-15+i,Math.floor(i*.55)+1,1,cream);
      rect(x-10,y,17,2,cream);rect(x-8,y+2,13,1,ink);
    }
    if(night) {
      rect(0,0,width,150,"#10175099");
      rect(0,0,width,70,"#19165340");
      oval(sun,44,19,19,"#464a76");oval(sun,44,16,16,cream);
      oval(sun+6,39,14,14,"#464a76");
      for(let i=0;i<width/4;i++) rect(rand(width),rand(65),1,1,cream);
      for(let i=0;i<50;i++) rect(center+48+rand(100),81+rand(26),1,2,"#ffd267");
    }
    // Promenade and cast iron railing.
    rect(0,149,width,43,"#444960");rect(0,149,width,8,"#f5cb92");
    rect(0,157,width,4,"#9a7465");rect(0,161,width,3,"#252c46");
    for(let i=0;i<width;i+=20) {
      rect(i,135,2,15,ink);rect(i,135,1,14,"#38647a");
      rect(i-1,148,4,2,ink);rect(i,154,1,7,"#725563");
      rect(i+1,157,18,1,cream);
    }
    rect(0,134,width,2,ink);rect(0,133,width,1,"#86acae");rect(0,141,width,1,ink);
    for(let i=0;i<width;i+=54) rect(i,184,30,2,"#f3d9a1");
    pine(width-11,149,123);pine(width-39,148,63);pine(4,149,96);
    for(let i=0;i<128;i++) {
      const x=rand(2)?rand(48):width-rand(46);
      const y=rand(18)+140;
      oval(x,y,5,4,rand(2)?"#14635b":"#1d4346");
      if(rand(2))rect(x,y-4,2,2,rand(2)?"#ff8b76":"#ffcf6a");
    }
    // Fermata flag, timetable and lamp.
    const x=center+91;
    rect(x,89,3,67,ink);rect(x+1,90,1,64,"#94afbd");
    rect(x-10,81,23,26,ink);rect(x-9,82,21,24,cream);rect(x-8,83,19,18,"#1656a1");
    rect(x-4,86,11,11,cream);rect(x-3,88,9,5,ink);
    for(const dx of [-3,4]){rect(x+dx,94,2,1,ink);rect(x+dx,97,2,2,cream);}
    rect(x-8,102,19,3,"#ffb432");rect(x-6,114,15,20,ink);rect(x-5,115,13,18,cream);
    for(let i=0;i<5;i++)rect(x-4,117+i*3,11,1,i?"#82999f":red);
    for(let i=0;i<width;i++) {
      const d=(i-center-3)/208;
      const y=6+13*(1-d*d);
      rect(i,y,1,1,ink);rect(i,y+3,1,1,ink);
    }
    frame();
  }
  function bus(x,y) {
    const box=(a,b,w,h,c)=>rect(x+a,y+b,w,h,c,ctx);
    const round=(a,b,r,c)=>oval(x+a,y+b,r,r,c,ctx);
    oval(x+78,y+58,82,4,"#242637",ctx);
    box(6,0,142,54,ink);box(2,3,149,48,ink);box(0,7,154,42,ink);
    box(13,-3,44,4,ink);box(14,-2,42,2,cream);
    box(76,-4,45,5,ink);box(78,-3,42,3,"#cadadc");
    for(let i=0;i<8;i++)box(83+i*3,-2,2,2,"#708292");
    box(5,2,142,49,cream);box(2,6,149,43,cream);box(3,5,146,3,red);
    box(2,31,150,18,red);box(4,45,146,5,"#b32c27");box(2,32,149,2,"#ff8744");
    box(2,39,149,3,cream);box(2,43,149,1,"#ffba61");
    box(3,9,149,21,ink);
    for(let i=0;i<7;i++) {
      const a=5+i*16;
      box(a,11,14,17,"#315579");box(a,12,14,9,"#6eabc6");
      box(a,11,14,2,"#427394");box(a,16,14,1,ink);
      for(let j=0;j<7;j++)box(a+11-j,12+j,2,1,"#9fd6dc");
      box(a,24,14,4,"#243c59");box(a+1,22,4,4,ink);
      if([0,2,4,5].includes(i)){
        round(a+7,21,3,"#fdb575");round(a+6,20,3,ink);
        box(a+7,21,3,3,"#f8b58c");box(a+5,24,6,4,i===4?"#ffb127":"#28455a");
      }
    }
    for(const a of [51,115]) {
      box(a,9,17,42,ink);
      for(const b of [a+2,a+9]) {
        box(b,11,6,35,"#365c78");box(b,12,6,10,"#71afca");
        box(b,25,6,2,ink);box(b,31,1,12,"#fea643");
      }
      box(a,49,17,1,"#d2cad1");
    }
    box(133,8,18,24,ink);box(135,15,14,14,"#72b7cf");
    for(let j=0;j<10;j++)box(146-j,16+j,2,1,"#a2e8ef");
    box(136,26,13,3,"#315579");box(135,20,4,7,ink);box(137,22,3,3,"#f4af72");
    box(145,26,1,3,ink);box(143,25,4,1,ink);
    box(149,10,9,2,ink);box(156,11,2,8,ink);box(155,15,4,6,ink);
    box(146,35,6,4,ink);box(147,36,5,2,"#ffee98");box(2,35,3,4,"#ffad38");
    box(0,47,10,4,ink);box(141,47,14,4,ink);box(143,47,10,1,"#8395ac");
    for(let i=0;i<4;i++)box(7,34+i*2,9,1,"#81252e");
    box(73,35,19,2,cream);box(76,38,12,1,cream);
    for(const a of [30,107]) {
      round(a,51,10,ink);round(a,51,6,"#899aac");round(a,51,4,"#39425b");round(a,51,2,cream);
      box(a-3,47,5,1,cream);
    }
    // Dot-matrix destination sign
    ["1110111","0010001","1110111","1000100","1110111"].forEach((row,i)=>{
      for(let j=0;j<7;j++)if(row[j]==="1")box(135+j*2,9+i,2,1,"#ffca49");
    });
  }
  function frame() {
    clearTimeout(timer);
    const t=performance.now(), step=reduce.matches?0:Math.floor(t/250);
    ctx.drawImage(bg,0,0);
    for(let i=0;i<32;i++) rect((step+i*29)%width,114+i*13%19,4,1,cream,ctx);
    for(const [dx,y] of [[-12,44],[4,39],[-31,36]]) {
      const x=center+dx+(step%160)/4;
      for(let i=-4;i<=4;i++)rect(x+i,y-Math.min(2,Math.abs(i))+(step%4===0?1:0),2,1,ink,ctx);
    }
    let offset=0;
    if(start!==null) {
      const u=(t-start)/3400;
      if(u>=1) start=null;
      else offset=u<.45?(width-center+90)*(u/.45)**2:-(center+90)*((1-u)/.55)**2;
    }
    bus(center-78+Math.round(offset),114);
    if(visible && !document.hidden && !reduce.matches) timer=setTimeout(frame,start===null?250:32);
  }
  let previousCoast;
  light.onclick=()=>{
    previousCoast?.remove();
    // Preserve the outgoing pixel-art frame while the new palette is drawn.
    if (!reduce.matches && canvas.width && canvas.height && canvas.clientWidth) {
      const snapshot = document.createElement("canvas");
      snapshot.width = canvas.width;
      snapshot.height = canvas.height;
      snapshot.getContext("2d").drawImage(canvas,0,0);
      snapshot.setAttribute("aria-hidden","true");
      Object.assign(snapshot.style,{
        position:"absolute",inset:"0",width:"100%",height:"100%",
        imageRendering:"pixelated",pointerEvents:"none"
      });
      canvas.after(snapshot);
      previousCoast = snapshot;
      const fade = snapshot.animate([{opacity:1},{opacity:0}],{
        duration:480,easing:"ease-in-out",fill:"forwards"
      });
      fade.onfinish = () => {
        snapshot.remove();
        if (previousCoast === snapshot) previousCoast = null;
      };
    }
    night=!night;
    light.setAttribute("aria-pressed",String(night));
    document.documentElement.classList.toggle("night",night);
    scenery();
  };
  drive.onclick=()=>{
    if(reduce.matches) return light.click();
    if(start===null) start=performance.now();
    frame();
  };
  new ResizeObserver(scenery).observe(canvas);
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting; if(width) frame();}).observe(canvas);
  document.addEventListener("visibilitychange",()=>{if(width) frame();});
  reduce.addEventListener("change",()=>{start=null; if(width) frame();});
}
