// In-memory bridge only. Two independent test logins and one generated tone.
import assert from "node:assert/strict";
import console from "node:console";
import { URL } from "node:url";
async function prepare({ base, native, fixture }) {
  assert.equal(new URL(base).hostname, "127.0.0.1");
  const call = async (path, body, key) => {
    const result = await native(base + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: "Bearer " + key } : {}),
      },
      body: JSON.stringify(body),
    });
    assert(result.ok, path + " fixture failed (" + result.status + ")");
    return result.json();
  };
  const member = (who, name, args = {}) =>
    call("/bridge/as", { who, kind: "mutation", name, args });
  const pair = await Promise.all(
    ["provider", "second"].map(async (who) => {
      const { key } = await member(who, "apiKeys:mint", {
        name: "Browser fixture",
        scopes: ["friends:read", "friends:write", "vault:read", "vault:write"],
      });
      return (path, body = {}) => call("/api/" + path, body, key);
    }),
  );
  const [owner, guest] = pair;
  const code = await member("provider", "sharing:ensureFriendLink");
  const { outgoing } = await guest("friends/request", { code });
  const { me, friends } = await owner("friends/accept", {
    requestId: outgoing[0].requestId,
  });
  const friend = friends[0].memberId;
  const upload = (operation, extra = {}) =>
    owner("vault/private", { operation, ...extra });
  const folderId = await upload("ensureFolder", { name: "Selecta" });
  const { sessionId, uploadUrl } = await upload("start", {
    folderId,
    track: fixture.track,
  });
  assert.equal(new URL(uploadUrl).origin, base);
  const { storageId: stored } = await (
    await native(uploadUrl, { method: "POST", body: fixture.bytes })
  ).json();
  await upload("attach", { sessionId, stored });
  const { entryId } = await upload("commit", { ...fixture.commit, sessionId });
  const change = async (change) => {
    const { revision } = await owner("friends/vault/state");
    return owner("friends/vault/set", { expectedRevision: revision, change });
  };
  const { revision, version } = await change({
    memberId: friend,
    mode: "browse",
  });
  const reference = { artist: "Test Player", title: "Shared Tone" };
  const { available } = await owner("friends/vault/refresh", {
    expectedRevision: revision,
    expectedVersion: version,
    total: 1,
    offset: 0,
    digest: "d".repeat(64),
    tracks: [{ ...reference, fileSha: fixture.track.fileSha, entryId }],
  });
  assert.equal(available, 1);
  assert.equal(
    typeof (
      await guest("friends/vault/match", {
        ownerId: me.memberId,
        references: [reference],
      })
    )[0],
    "string",
  );
  return (mode) => change({ memberId: friend, mode });
}

async function matchImported(tools, useTidal = false) {
  const { click, see, element, evaluate, read, until, openAccount, logs } =
    tools;
  const code = "AbCdEfGhIjKlMnOpQrStUv";
  const track = {
    trackName: "Shared Tone",
    artistName: "Test Player",
    trackUri: "spotify:track:" + code,
  };
  const other = {
    ...track,
    trackName: "Shared Tone (VIP)",
    trackUri: "spotify:track:" + code.toLowerCase(),
  };
  const name = useTidal ? "Second set" : "Reference set";
  const data = useTidal
    ? [
        "title,artist,platform,trackId,duration,url",
        "Shared Tone,Test Player,tidal,991,47,https://tidal.com/track/991?ref=drop",
        "Shared Tone (VIP),Test Player,tidal,992,47,",
        "Shared Tone,Test Player,tidal,991,47,",
      ].join("\n")
    : JSON.stringify({
        playlists: [
          {
            name: "Reference set",
            items: [{ track }, { track: other }, { track }],
          },
        ],
      });
  await click("dialog.vault .modalDismiss");
  await see("!" + element("dialog.vault"), "closed account for import");
  const add = '[data-pane="0"] [data-id=add-list]';
  if (await evaluate("!!" + element(add))) await click(add);
  await see(element("[data-id=import-list]"), "import option");
  await click("[data-id=import-list]");
  const input = element('input[aria-label="Playlist export files"]');
  await see(input, "choose a playlist export");
  await evaluate(`(()=>{
    const input=${input}, data=new DataTransfer();
    data.items.add(new File([${JSON.stringify(data)}],${JSON.stringify(useTidal ? name + ".csv" : "Playlist.json")}));
    input.files=data.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await see(
    element(".spotifyReview button.primary:enabled"),
    "review references",
  );
  await click(".spotifyReview button.primary");
  await see("!" + element(".spotifyReview"), "playlist creation");
  const list = async () =>
    (await read("library")).catalog.playlists.find((row) => row.name === name);
  const id = useTidal ? "ref:tidal:991" : "ref:spotify:" + code,
    expected = [
      id,
      useTidal ? "ref:tidal:992" : "ref:spotify:" + code.toLowerCase(),
      id,
    ];
  const matching = element('[data-track="' + id + '"]');
  await see(
    matching + "?.getAttribute('aria-label').includes('Play from provider')",
    "automatic playlist match",
  );
  assert.deepEqual((await list()).ids, expected);
  assert.equal(
    await evaluate(
      element('[data-track="' + expected[1] + '"]') +
        ".getAttribute('aria-label').includes('Play from provider')",
    ),
    false,
  );
  const previous = (await read("snapshot")).view.board.decks.map((d) => d.rev);
  const before = logs.filter((row) => row === "friend-play 200").length;
  await evaluate(
    matching + ".dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))",
  );
  await until(
    "play a playlist match on the free deck",
    (s) =>
      s.view.board.decks.some((d, i) => d.length && d.rev !== previous[i]) &&
      logs.filter((row) => row === "friend-play 200").length >= before + 2,
  );
  assert.equal(
    logs.filter((row) => row === "friend-play 200").length,
    before + 2,
  );
  await openAccount();
  await click("[data-id=friend-vault]");
  await see(
    element(".vaultSharing") +
      ".textContent.includes('Matches shared with you')",
    "matches-only access",
  );
  return async () => {
    if (useTidal)
      await see(
        matching + "?.getAttribute('aria-label').includes('No local audio')",
        "unavailable playlist reference",
      );
    assert.deepEqual((await list()).ids, expected);
  };
}

export async function checkFriends(tools) {
  const {
    restart,
    login,
    synced,
    click,
    press,
    button,
    see,
    element,
    evaluate,
    read,
    until,
    openAccount,
    storage,
    logs,
    sha,
  } = tools;
  await restart();
  const allow = await prepare(tools);
  const count = storage.length;
  await login("second", true, true);
  await synced();
  const visit = async () => {
    await click("[data-id=friend-vault]");
    await see(button("Browse their Vault"), "permission to browse");
  };
  await visit();
  const choose = async (group, answer) => {
    const item = `[role=group][aria-label="${group}"]`;
    const control = `[...${element(item)}.querySelectorAll('button')].find(b=>b.textContent.trim()==='${answer}')`;
    await evaluate(control + ".click()");
    await see(
      control +
        ".getAttribute('aria-pressed')==='true'&&!" +
        control +
        ".disabled",
      "access " + answer,
    );
  };
  await choose("All friends", "Matches only");
  await choose("Access for provider", "Off");
  await choose("All friends", "Browse and play");
  assert.equal(
    await evaluate(
      element('[aria-label="Access for provider"] button[aria-pressed=true]') +
        ".textContent",
    ),
    "Off",
  );
  await choose("Access for provider", "Default");
  await press("Stop sharing…");
  await press("Stop sharing");
  await see(
    element(".vaultSharing") + ".textContent.includes('Sharing is off.')",
    "all access removed",
  );
  await press("Browse their Vault");
  await see(button("Load…"), "browse shared recording");
  await press("Load…");
  await see(element("[data-place-side='1']"), "shared playback placement");
  assert(!(await evaluate("!!" + element("[data-place^=pane-]"))));
  await click("[data-place-side='1']");
  await until(
    "borrowed recording on deck two",
    (s) => s.view.board.decks[1].length > 0,
  );
  const deck = (await read("snapshot")).view.board.decks[1];
  assert.notEqual(deck.id, sha);
  assert(
    !(await read("library")).songs.some(
      (s) => s.id === deck.id || s.id === sha,
    ),
  );
  assert.equal(storage.length, count, "A friend received storage access");
  assert.equal(logs.filter((row) => row === "friend-play 200").length, 2);
  await allow("matches");
  await openAccount();
  await click("[data-id=friend-vault]");
  await see(
    element(".vaultSharing") +
      ".textContent.includes('Matches shared with you')",
    "reduced permission",
  );
  assert(!(await evaluate("!!" + button("Browse their Vault"))));
  const retained = await matchImported(tools);
  const retainedTidal = await matchImported(tools, true);
  await allow("off");
  await press("Refresh");
  await see(
    "!" +
      element(".vaultSharing") +
      ".textContent.includes('Matches shared with you')",
    "revoked permission",
  );
  await retainedTidal();
  await retained();
  await press("Back");
  await restart();
  assert(
    !(await read("snapshot")).view.board.decks.some((d) => d.id === deck.id),
  );
  console.log(
    "Friends inherited a default, opted out, restored it, browsed, played on a chosen deck, lost access, and left no library copy.",
  );
}
