# What this fork adds

What this fork does beyond GlassHouse, kept on this page so that the pages it shares with GlassHouse stay as they are.

## In the player

* **Left**, or a turn of the Magic Remote's wheel (two notches): Opens the guide, on the tab of the group the channel was picked in (else its section's), with the channel playing on, with its sound, in the preview at the top right. The preview, larger here than Home's, stays on that channel while the focus moves, whether or not Live preview is on, so an account that allows one stream keeps playing it. **Left** and **Right** go to the previous and next tab, on the channel playing where the tab has it; the guide opened from Home keeps them for the hours. **OK** on a programme on now of another channel plays that channel; **OK** on the channel playing, or **Back**, puts it full screen again without opening it anew. A turn of the wheel never changes the channel. In the archive, a recording, a paused picture or a channel not playing yet, Left opens the channel list instead.
* **Red:** The last seven channels played full screen, the latest first, in the menu's place, with the one watched before marked: **OK** plays the one chosen, and **Red** again goes straight to the one watched before, as a remote's previous-channel key. With only one channel watched before, Red goes back to it at once. The channels are remembered after the player is closed and over a restart.
* **Copies of a channel:** Where the lineup has the same channel more than once, told apart by the quality in its name (`ZDF HD`, `ZDF FHD`, `ZDF 4K`, or in brackets, with how it is received too, `ZDF HD (HEVC)`, `ZDF (720p)`, `ZDF HD (Sat)`, `ZDF HD (Web 1080p)`, `ZDF (Mobil)`; `+` and `&` in a name are the same, and so are dots, an `HD` inside the name and a `+` before `TV`: `Nick. Jr.` and `Nick Jr.`, `ANIXE HD Serie` and `Anixe Serie`, `Motorvision+ TV` and `Motorvision TV`, `Serie` and `Serien`; a `UHD` channel such as `RTL UHD` has programmes of its own and is never a copy), in one section or several, the player's channel list, the guide and channel up and down have it once, in each section and list that has a copy, where its first copy stands, so a list of the channels wanted in every quality shows each once. It plays in the best picture (`HD` above `720p`, at one size the provider's own copy before `Sat` before `Kabel`, copies from the web after the others, whatever size they claim, as they are often encoded again at a lower bitrate; copies for phones or with a low bitrate last), or in the copy chosen with **Yellow**, which lists the copies first, above MPEG-TS and HLS, the copy playing marked and in focus. The TV remembers the copy chosen for each channel. A copy that will not play, or that plays the provider's notice clip (a short clip shown again and again while the channel is down, told by its frames repeating), gives way to the next best for half an hour, with a note saying so, and only when every copy has failed does the player say the channel is not playing. Channels on Home's row are not merged. Channels that show a programme guide (`*** DYN Programm Guide ***`) are never put together, and numbered event channels (`DYN Event 1`) and all channels of the DYN and DAZN event and backup groups only within one group, as another group's can carry a different match. A channel on more than one source that was combined goes to its other sources first.
* **Play MPEG-TS in the TV’s player:** A switch on the **TV & Radio** tab (off by default) that plays a provider’s MPEG-TS channels in the TV’s own player rather than Glasshouse Home’s. That player plays every sound format, Dolby (AC-3 and E-AC-3) included, and lists all of a channel’s sound tracks on **Green**, with the formats the Glasshouse server reads as it passes the stream on, and starts a channel with the track that has the most channels in its language (Dolby 5.1 before stereo AAC) where none was chosen for it, but has none of Home’s player’s cushion and joins for a provider that stalls. HLS channels and satellite tuners play as they do without it.
* **A guide that lists programmes twice:** Where a guide has a channel's programmes twice, a few minutes apart, one of the two is shown.
* **Magic Remote pointer:** Switched off, it is hidden on the film and series pages and an uploaded launcher too.
* **palmbus:** Off by default on webOS 11, where GlassHouse has it on. It cut the sound over ARC on other TVs, and can be switched on from the Server tab.
* **Full remote keys (webOS 11):** Off by default, where GlassHouse has it on, so that an update does not put a filter in front of LG's own keys. It can be switched on from the Server tab.

## Films and series

An Xtream account's films have a page of their own on the TV. Switch on **The provider’s films** under **Films and series** on the **TV & Radio** tab, or choose **Load films** on the page itself. Glasshouse then reads the account's film list once a day. The account's series have a page and a switch of their own, **The provider’s series**. M3U playlists' films and series are left out.

* **Opening it:** **Open on TV** on the **TV & Radio** tab, or a tile of a custom launcher that calls `Glasshouse.iptv.films()` or `Glasshouse.iptv.series()`. It opens in the Glasshouse IPTV app, which is installed if it is not on the TV.
* **The first page:** **Continue watching**, favourites and **Recently added** as rows of posters, each naming the category the film is from, then the provider's categories. Those whose names differ only by a year (`Ultra HD - 2026`, `Ultra HD - 2025`) share a line of tiles, the others follow as a small list. Six categories or fewer, as of series, are one line of tiles under **Continue watching**, followed by the new episodes of the favourites, the favourites and the new series. **CH+** and **CH−** go to the top and to the categories.
* **A category:** **OK** opens it as a wall of posters, ten across in three lines, by name, with the title, facts and description of the film in focus above. The description comes with the list where the provider puts it there, else from the provider once the focus has rested on a film. **Red** changes the order (name, newest, rating, year), **CH+** and **CH−** go to the category before and after, and **Left** at the edge, or **Green**, lists them all. **Up** and **Down**, held, move faster. **Right** from the last column goes to the letters at the edge, where **Up** and **Down** take the wall from letter to letter.
* **Search:** **Blue**, or **Search all categories** at the top of the first page, searches all films by name over every category shown, and each film found names its category. The first 96 are shown.
* **Favourites:** **Yellow** on a poster, or on a film's or series' own page, puts it with the favourites, a row under **Continue watching**, the last changed first. On the **TV & Radio** tab, **Browse films and choose favourites** and **Browse series and choose favourites** list a category, or search within it or over all of them, hidden categories too, with a star beside each. A film added in the last 14 days comes first under **Recently added**, whatever is chosen for its category. With any favourite series, **New episodes of the favourites** takes the place of **Recently added** on the series page, with those that got one in the last 14 days, and is left out while there are none. Once a series' latest episode is watched, or marked so, it leaves the row until the next one. Up to 300 films and 300 series are kept.
* **New series:** Under **Recently added** a series moves up with each new episode; **New series** has only those the provider did not have before. Glasshouse notes them each time it reads the list, and leaves the row out while it is empty. The first time, those with the provider's highest numbers stand in, usually the ones added last.
* **Categories:** On the **TV & Radio** tab, **Categories** chooses which the TV shows. Those named as being for adults are hidden until ticked. Without its tick at **in Recently added**, a category stays on the page but is left out of **Recently added**.
* **A film:** **OK** shows its description, length, cast and formats, as far as the provider gives them, and **Play**.
* **Playing:** The TV's own player reads the file, MKV and MP4 among others, and plays the picture and sound formats the TV can. TrueHD is not one of them. **OK** pauses, **Left** and **Right** go back and forward (held, in growing steps), and **Green** lists the sound tracks; the language chosen is taken again in the next film that has it. Subtitles in the file cannot be chosen yet.
* **A series:** Its page lists the seasons (**Left** and **Right**) and their episodes (**Up** and **Down**, **CH+** / **CH−** ten at a time), and opens on the episode to go on with. **OK** plays an episode, from where it was left if it was begun, and **Blue** from its start. One watched past 95 % is marked watched; **Green** marks it so, or not, and **Red** takes the series off **Continue watching**.
* **The next episode:** At the end of an episode the next plays after ten seconds; **OK** plays it at once and **Back** stops there. **CH+** and **CH−** change the episode while one plays.
* **Where it was left:** Kept on the TV from the first minute on, for the last 200 films and 100 series. One watched to its credits leaves **Continue watching** and gets a tick.
* **Connections:** A film counts as one of the account's connections, so channels Glasshouse relays from the account stop when it starts.

## Files on the TV

With **The provider’s films** on, an Xtream account's film list is kept in its folder under `/var/lib/tvweb/iptv`, and where each of the last 200 films was left in `vod-progress.json`; with **The provider’s series** on, its series list likewise, and the episodes watched of the last 100 series in `series-progress.json`; favourites of both are kept in `vod-favourites.json`. Removing the playlist deletes its folder.

Requests to play films and series are answered only on the TV itself, as channels' are, while the dashboard gets their names without the posters' addresses: the TV loads their posters straight from the addresses the provider lists, such as The Movie Database's.

## Updating this fork

`scripts/fork-update.py` merges the newest GlassHouse release into the commit
checked out, in a worktree of its own, prints the files left in conflict and
undoes it. With `--keep` it stays on a new branch, `tv-<version>-tonspur`, and
`scripts/check-all.sh --quick` runs once nothing is left. Conflicts solved in
the fork's last merges are solved the same way, and additions of both sides to
a translation file, `deploy.sh`'s list or a doc are both kept.

To keep that list short, the fork's code stands in files of its own
(`home-iptv-extras.js`, `lib/iptv-films.js`, `lib/iptv-vod.js`, `vod.js`,
`pointer-off.js`), called from GlassHouse's in a line or two, and its entries
in a list GlassHouse also adds to are on a line of their own.

`test-iptv-vod.js` reads an Xtream account's films with a real worker and curl
from a local provider: names, years and quality marks told apart, pages of 60
newest first, categories hidden, search, details, the play link closing the
account's relayed channels, where a film was left, and a refusal that leaves the last list and
the channels alone; and its series, with their episodes in order and the next
one up once an episode is finished, favourites kept up to date, series new to
the provider told from those with a new episode, and an older version's list
read again. `visitFilms` and `visitSeries` in `scripts/check-dashboards.js` drive the
film and series pages with the remote's keys and a stand-in player, and `visitPointerOff`
checks the Magic Remote's pointer switched off there and on an uploaded launcher.
