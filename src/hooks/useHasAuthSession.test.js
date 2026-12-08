import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { setAccessToken } from "../api/client.js";
import useHasAuthSession from "./useHasAuthSession.js";

function Probe() {
  return createElement("span", null, useHasAuthSession() ? "in" : "out");
}

describe("useHasAuthSession", () => {
  afterEach(() => setAccessToken(null));

  it("renders the guest state on the server even with a stored login", () => {
    setAccessToken("token");
    expect(renderToString(createElement(Probe))).toContain("out");
  });
});
