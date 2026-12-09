// Brand fonts, served from the app itself (they used to be fetched from Google
// Fonts at build time, so a short outbound network outage could fail a deploy).
// Same files Google serves: one variable font per subset, latin and latin-ext
// (Turkish letters), each limited to its unicode-range so the browser only
// downloads what a page uses. Licence: SIL Open Font License 1.1.
// next/font requires literal options, hence the repeated ranges.
import localFont from "next/font/local";

const sansLatin = localFont({
  src: "./fonts/plus-jakarta-sans-latin.woff2",
  weight: "200 800",
  style: "normal",
  display: "swap",
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
});

const sansLatinExt = localFont({
  src: "./fonts/plus-jakarta-sans-latin-ext.woff2",
  weight: "200 800",
  style: "normal",
  display: "swap",
  adjustFontFallback: "Arial",
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" }],
});

const serifLatin = localFont({
  src: "./fonts/source-serif-4-latin.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
});

const serifLatinExt = localFont({
  src: "./fonts/source-serif-4-latin-ext.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  adjustFontFallback: "Times New Roman",
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" }],
});

function firstFamily(font) {
  return String(font.style.fontFamily).split(",")[0].trim();
}

// The latin face first, then the latin-ext face with its metric-matched
// fallback, so Turkish letters never drop to a system font while both load.
export const fontVariables = {
  "--font-brand-sans": `${firstFamily(sansLatin)}, ${sansLatinExt.style.fontFamily}`,
  "--font-brand-serif": `${firstFamily(serifLatin)}, ${serifLatinExt.style.fontFamily}`,
};
