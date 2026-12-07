/* What Hush shows. Only these apps appear; ids come from `npm run sync` (see app/apps.js). */
window.CONFIG = {
  // The tray at the top, left to right.
  dock: ["Netflix", "Prime Video", "YouTube", "Movistar Plus+", "Filmin"],
  // The rows below it. Anything not listed follows, alphabetically.
  order: ["Apple TV", "3Cat", "DAZN", "Twitch", "RTVE Play"],
  apps: [
    { id: "netflix", name: "Netflix" },
    { id: "amazon", name: "Prime Video" },
    { id: "youtube.leanback.v4", name: "YouTube" },
    { id: "com.telefonica.app.nux", name: "Movistar Plus+" },
    { id: "com.12465.4182", name: "Filmin" },
    { id: "com.apple.appletv", name: "Apple TV" },
    { id: "cat.tv3.webos", name: "3Cat" },
    { id: "dazn", name: "DAZN" },
    { id: "tv.twitch.tv.starshot.lg", name: "Twitch" },
    { id: "rtve.smarttv.alacarta.pro", name: "RTVE Play" }
  ]
};
