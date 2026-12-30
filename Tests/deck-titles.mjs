// Check loaded local and shared decks on either side of the mixer.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { e, install, size, navigate, until, shot, dispose } =
  await openDesk("deck-titles");
try {
  await install(
    mock +
      `
    joinRoom();
    snap.room.group.settings.open_control=true;
    for(const song of songs){
      song.title="Evening Lights (Extended Mix)";
      song.artist="Artist and Guest";
    }
    snap.view.board.decks[3].owner="dj-1";
    window.headSizes=()=>[...document.querySelectorAll(".deck")].map(deck=>{
      const find=s=>deck.querySelector(s);
      const rect=s=>find(s)?.getBoundingClientRect();
      const artist=find(".trackInfo > div > span:not(.sharedAudio)");
      const title=find(".trackInfo h2");
      const h=rect(".deckHead"), rail=rect(".tempoRail"), pitch=rect(".tempoRail .railBase");
      const fold=find(".deckFold");
      const hits=el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===el};
      return {
        deck:deck.clientWidth, title:title.clientWidth, fullTitle:title.scrollWidth,
        artist:artist.clientWidth,fullArtist:artist.scrollWidth,
        pitch:Math.round(pitch?.height??0),
        fullWidth:Math.abs(h.width-deck.clientWidth)<1,
        railBelow:!rail || rail.top>=h.bottom-0.5,
        fold:fold?hits(fold):undefined,
        note:find("button.comment")?.offsetWidth?hits(find("button.comment")):undefined,
        wave:Math.round(rect(".waveSurface")?.height??0)
      };
    });
  `,
  );
  await navigate("library=60");
  await until(
    'document.querySelectorAll(".deck .trackInfo h2").length===4&&!!document.querySelector(".deckFold")',
  );
  for (const width of [1680, 1440, 1280, 1024, 760, 1920, 2560]) {
    await size(width, Math.max(660, Math.round(width * 0.625)));
    await delay(210);
    const dims = await e("headSizes()");
    console.log(
      width,
      dims.map((d) => [d.title, d.artist, d.wave, d.pitch]),
    );
    if ([1680, 1280, 760].includes(width)) await shot("header-" + width);
    assert.equal(dims.length, 4);
    assert.equal(
      dims.filter((d) => d.fold).length,
      2,
      "Both shared decks can collapse",
    );
    for (const d of dims) {
      const why = width + "px " + JSON.stringify(d);
      assert.ok(d.fullWidth && d.railBelow, why);
      assert.ok(d.pitch >= 50 && d.wave >= 24, why);
      assert.ok(d.title >= 85 && d.artist >= d.fullArtist - 1, why);
      if (width >= 1440) assert.ok(d.title >= d.fullTitle - 1, why);
      if (d.title > 98) assert.ok(d.note, why);
    }
    if (width === 760) {
      await e('document.querySelector("[data-id=parts-0]").click()');
      await until(
        '!!document.querySelector(".partTools:popover-open .partSwitches")?.offsetWidth',
      );
      assert.ok(
        await e(
          '[...document.querySelectorAll(".partTools:popover-open .partSwitches button")].filter(b=>b.offsetWidth>0&&!b.disabled).length>=3',
        ),
      );
      await e(
        'document.querySelector(".partTools:popover-open").hidePopover()',
      );
    }
  }
} finally {
  await dispose();
}
