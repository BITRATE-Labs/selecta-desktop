import assert from "node:assert/strict";

// Check the painted result. The previous outline was present in computed
// styles even where rows, canvas and native scrollbars painted over it.
export async function selectionOutline({ call, evaluate }, selector) {
  const frame = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top),
      width: Math.round(r.right) - Math.round(r.left),
      height: Math.round(r.bottom) - Math.round(r.top),
      color: getComputedStyle(el).borderTopColor };
  })()`);
  const { color, ...clip } = frame;
  const { data } = await call("Page.captureScreenshot", {
    format: "png",
    clip: { ...clip, scale: 1 },
  });
  const gaps = await evaluate(`(async()=>{
    const img=new Image();
    img.src="data:image/png;base64,${data}";
    await img.decode();
    const canvas=document.createElement('canvas');
    const w=canvas.width=img.width, h=canvas.height=img.height;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(img,0,0);
    const pixels=ctx.getImageData(0,0,w,h).data;
    ctx.fillStyle=${JSON.stringify(color)};
    ctx.fillRect(0,0,1,1);
    const [r,g,b]=ctx.getImageData(0,0,1,1).data;
    const on = (x,y)=>{
      const i=4*(w*y+x);
      return Math.abs(pixels[i]-r)+Math.abs(pixels[i+1]-g)+Math.abs(pixels[i+2]-b)<6;
    };
    const missing=[];
    for(let x=1;x<w-1;x++) {
      if(!on(x,0)&&!on(x,1)) missing.push("top "+x);
      if(!on(x,h-1)&&!on(x,h-2)) missing.push("bottom "+x);
    }
    for(let y=1;y<h-1;y++) {
      if(!on(0,y)&&!on(1,y)) missing.push("left "+y);
      if(!on(w-1,y)&&!on(w-2,y)) missing.push("right "+y);
    }
    return [missing.length,missing[0],missing.at(-1)];
  })()`);
  assert.equal(gaps[0], 0, selector + " " + color + " gaps " + gaps.join(", "));
}
