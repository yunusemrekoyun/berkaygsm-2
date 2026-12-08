import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MaintenanceModeScreen from "./MaintenanceModeScreen.jsx";

describe("MaintenanceModeScreen", () => {
  it("tells search engines not to index the maintenance page", () => {
    const html = renderToStaticMarkup(createElement(MaintenanceModeScreen));
    expect(html).toContain('<meta name="robots" content="noindex, nofollow"/>');
    expect(html).toContain("Sitemiz bakımdadır");
  });
});
