// Time a real pointer release through the transport. Read the engine's position
// here so a local drag preview can't make a stalled seek appear instantaneous.
export async function checkSeek(page, side, length, dwell = 0) {
  const points = [];
  for (const fraction of dwell ? [0.93, 0.5] : [0.66, 0.21, 0.83, 0.35]) {
    const { x, y, at } = await page.evaluate(`(()=>{
      const area=document.querySelector('[data-point="overview${side}"]');
      const b=area.getBoundingClientRect();
      const x=Math.round(b.left+b.width*${fraction}), y=Math.round(b.top+b.height*0.54);
      if (!area.contains(document.elementFromPoint(x,y))) throw Error("Waveform is covered");
      addEventListener("pointerup",()=>{
        const start=window.seekStart=performance.now();
        const needle=area.querySelector(".needle");
        window.seekPaint=new Promise(resolve=>{
          const paint=()=>{
            const elapsed=Math.round(performance.now()-start);
            const box=needle?.getBoundingClientRect();
            if (box && Math.abs(box.left+box.width/2-x)<3) resolve(elapsed);
            else if (elapsed>=4000) resolve(null);
            else requestAnimationFrame(paint);
          };
          requestAnimationFrame(paint);
        });
      }, {once:true, capture:true});
      return {x,y,at:Math.round((x-b.left)*${length}/b.width)};
    })()`);
    if (dwell) {
      await page.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
        buttons: 0,
        modifiers: 8,
      });
      await new Promise((resolve) => setTimeout(resolve, dwell));
    }
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.call("Input.dispatchMouseEvent", {
        type,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        modifiers: 8,
        clickCount: 1,
        x,
        y,
      });
    }
    points.push(
      await page.evaluate(`(async()=>{
      const start=window.seekStart;
      if (!start) throw Error("Missing pointer release");
      for (;;) {
        const view=await selectaRead("transport_view");
        const pos=view.decks[${side}].pos;
        const elapsed=Math.round(performance.now()-start);
        if (Math.abs(pos-${at})<2400) {
          const needle=await window.seekPaint;
          if(needle===null) throw Error("Overview did not follow seek");
          return {transport:elapsed,needle};
        }
        if(elapsed>4000) throw Error("Seek missed: "+pos+" expected ${at}");
        await new Promise(resolve=>setTimeout(resolve,6));
      }
    })()`),
    );
  }
  return points;
}
