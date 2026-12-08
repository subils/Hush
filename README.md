<p align="center">
  <img src="docs/icon.png" width="128" alt="Hush icon">
</p>

<h1 align="center">Hush</h1>

<p align="center">
  A quiet home screen for LG TVs.<br>
  <sub>webOS 5+ · no root · ES5, Node and a little C · MIT</sub>
</p>

<p align="center">
  <img src="docs/hero.png" width="880" alt="An LG TV showing Hush: a tray of five streaming apps, one row below, and a soft blue glow behind the focused Prime Video tile">
</p>

LG's home screen is a strip of ads, sponsored rows and apps you never open.
Hush replaces it with the apps you actually use, a soft glow in the colour of
whichever one is focused, and a small capsule with the time.

It isn't a launcher you have to remember to open. Press Home and you're in
Hush. Turn the TV on and you're in Hush. LG's screen is one press away, behind
the little house in the capsule, for the day you need its settings.

## What it does

- **Home opens Hush.** The key is caught before webOS sees it, so LG's screen
  never flashes up first.
- **Power on opens Hush.** It's in front about 0.6 s after the picture comes
  back, on top of whatever input webOS restored (with Quick Start+ on, see
  [below](#how-it-works)).
- **It sounds like a home screen.** Soft clicks as you move, open an app or reach the edge.
- **Back goes nowhere.** Hush is home, so there's nothing to go back to.
- **Only your apps.** You list them, in your order. Everything else on the TV
  stays out of sight.
- **Developer Mode stays on.** LG removes Developer Mode apps when the session
  runs out. Hush extends it once a day.

## Install

You need an LG TV with webOS 5 or later, a Mac or Linux machine on the same
network, [Node 22](https://nodejs.org), [zig](https://ziglang.org) (to build
the relay for the TV's ARM chip) and LG's command line tools.

1. **Turn on Developer Mode.** Install **Developer Mode** from the LG Content
   Store, sign in with a free [LG developer account](https://webostv.developer.lge.com)
   and switch on *Dev Mode Status* and *Key Server*.

2. **Connect your computer to the TV.**

   ```sh
   npm install -g @webos-tools/cli
   ares-setup-device -a lg-tv -i "host=<TV IP>" -i "port=9922" -i "username=prisoner"
   ares-novacom -d lg-tv --getkey     # enter the passphrase shown on the TV
   ```

3. **Install Hush.**

   ```sh
   git clone https://github.com/subils/Hush.git
   cd Hush
   npm run pair -- <TV IP>   # accept the prompt on the TV
   npm run sync              # reads your apps and their icons
   npm run deploy
   ```

Hush opens, and from then on Home and power on lead back to it.

## Your apps

Edit [`app/config.js`](app/config.js): `apps` says which apps appear, `dock`
picks the five in the tray, and `order` arranges the rows below. App ids are in
`app/apps.js` after `npm run sync`. Run `npm run deploy` again when you're done.

Tiles use the icons your TV already has. For your own artwork, drop a PNG in
`app/logos/<name>.png` (and a 160×120 glow in `app/glow/<name>.png`), where
`<name>` is the brand's slug in [`app/hush.js`](app/hush.js), such as `netflix`.
Both folders are ignored by git.

## How it works

**A web app for the screen.** Hush is a regular webOS web app. webOS 5 runs
Chromium 68, so it's written in ES5 and its CSS skips anything newer, such as
`gap` and `backdrop-filter`. Only `transform` and `opacity` ever animate, which
keeps it smooth on a 2020 TV's GPU. The glow is a 160×120 image the GPU stretches
over the whole screen; switching apps only fades between two of them.

**A relay for the Home key.** webOS keeps Home for itself, and a web app or a
service can't read the remote. A native app can: Developer Mode runs native
apps in a group allowed to open `/dev/input`. So Hush ships a tiny invisible
one, about 300 lines of C. It grabs the remote and passes every key on, untouched,
to another input device webOS listens to. Every key except Home: that one goes to
Hush.

**A service for the rest.** A small Node service on the TV starts the relay,
opens Hush when the relay reports Home, and follows the power state over LG's
own local control API. webOS restores the last input about 0.6 s after the
screen turns on, so Hush waits for that and goes on top. HDMI-CEC boxes may grab
the screen again while they wake, so for 15 seconds Hush answers each switch.
A watchdog job restarts the helper if it ever stops.

**Keep Quick Start+ on.** It's LG's default: the remote's power button puts the
TV to sleep instead of shutting it down, and that's when Hush is instant. After
a real shutdown, such as a power cut, the watchdog brings the helper back about
a minute into the boot and Hush opens. The Home key joins in two minutes after
boot: grabbing the remote earlier than that can leave it dead. Until then the
TV stays on your set-top box instead of an empty input.

**Power off parks on an empty input.** When you power off, the relay holds the
key for a moment while the service switches to an unused HDMI input. Next time
the TV turns on, it starts on black instead of flashing your set-top box before
Hush appears. Your HDMI tiles still open the real inputs.

## Safety

The relay is the only part that touches the remote, so it's careful:

- It grabs nothing unless the service is there to talk to, and lets go the
  moment the service stops or anything fails to read or write.
- It has to prove itself. It only starts with Hush on screen, never in the
  first two minutes after a cold boot, and if two arrow presses in a row
  don't reach the screen it lets go of the remote. It tries again two minutes
  later; after three failures it stays off until the next restart.
- **Press Home five times in three seconds** and it steps aside until the next
  restart, giving you LG's Home key back.
- If it keeps failing, the service stops restarting it.
- The kernel releases the remote even if the relay is killed outright.

Nothing on the TV is modified outside Hush's own packages: no root, no
firmware, no LG settings.

## Uninstall

```sh
npm run uninstall
```

That turns the helper off, then removes both packages. LG's home screen is
back straight away.

## Credits

The interface began as [hack-tv](https://github.com/GuillemCortesOvide/hack-tv)
by Guillem Cortés Ovide, a launcher for Samsung TVs (MIT). The relay idea comes
from [clean-your-tv-lg-webos](https://github.com/Razdva122/clean-your-tv-lg-webos).
The interface sounds are Knikt's, from [APL Launcher](https://github.com/Knikt/APL-Launcher) (MIT).
Set in [Inter](https://rsms.me/inter/) (SIL Open Font License).

Tested on an LG 65NANO906NA (webOS 5, firmware 04.64.00). Hush isn't affiliated
with LG.

## License

MIT. See [LICENSE](LICENSE). The licenses of the work Hush builds on are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Made by [Genís Subils](https://gsubils.com).
