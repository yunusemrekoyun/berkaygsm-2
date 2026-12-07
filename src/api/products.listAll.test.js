import { beforeEach, describe, expect, it, vi } from "vitest";

const httpMock = vi.fn();
vi.mock("./client.js", () => ({
  http: (...args) => httpMock(...args),
  toQueryString: (params = {}) =>
    `?${new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
    ).toString()}`,
}));
vi.mock("./uploads.js", () => ({ uploadAssets: vi.fn(), appendAssetList: vi.fn() }));

const { productApi } = await import("./products.js");

function pageResponse(url) {
  const page = Number(new URL(`http://x${url}`).searchParams.get("page"));
  const size = page < 3 ? 100 : 7;
  return {
    products: Array.from({ length: size }, (_, i) => ({ _id: `${page}-${i}` })),
    pagination: { page, pages: 3 },
  };
}

describe("productApi.listAll", () => {
  beforeEach(() => {
    httpMock.mockReset();
    httpMock.mockImplementation(async (url) => pageResponse(url));
  });

  it("collects every page", async () => {
    const { products } = await productApi.listAll({ includeHidden: true });
    expect(products).toHaveLength(207);
    expect(httpMock).toHaveBeenCalledTimes(3);
  });

  it("stops paging when shouldContinue turns false", async () => {
    let active = true;
    httpMock.mockImplementation(async (url) => {
      active = false;
      return pageResponse(url);
    });
    const { products } = await productApi.listAll({}, "tr", {
      shouldContinue: () => active,
    });
    expect(httpMock).toHaveBeenCalledTimes(1);
    expect(products).toHaveLength(100);
  });
});
