// Hidden sets and inactive hero banners are visible to admins only.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ setFilter: null, heroFilter: null, set: null }));

function chain(result) {
  const q = {
    sort: () => q,
    limit: () => q,
    populate: () => q,
    lean: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return q;
}

vi.mock("../models/Set.js", () => ({
  default: {
    find: vi.fn((filter) => {
      state.setFilter = filter;
      return chain([]);
    }),
    findOne: vi.fn(async () => state.set),
    findById: vi.fn(async () => state.set),
  },
}));
vi.mock("../models/Hero.js", () => ({
  default: {
    find: vi.fn((filter) => {
      state.heroFilter = filter;
      return chain([]);
    }),
  },
}));

const { listSets, getSet } = await import("./setController.js");
const { listHeroes } = await import("./heroController.js");

function call(handler, { query = {}, params = {}, user = null, authError = undefined } = {}) {
  const res = {
    statusCode: 200,
    payload: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  return handler({ query, params, user, authError }, res).then(() => res);
}

beforeEach(() => {
  state.setFilter = null;
  state.heroFilter = null;
  state.set = null;
});

describe("hidden catalog entries", () => {
  it("lists only visible sets to anonymous callers", async () => {
    await call(listSets, { query: { includeHidden: "true" } });
    expect(state.setFilter.show).toBe(true);
    await call(listSets, { query: { includeHidden: "true" }, user: { role: "admin" } });
    expect(state.setFilter.show).toBeUndefined();
  });

  it("returns 404 for a hidden set by slug", async () => {
    state.set = { _id: "s1", slug: "gizli", show: false };
    const res = await call(getSet, { params: { idOrSlug: "gizli" } });
    expect(res.statusCode).toBe(404);
  });

  it("lists only active heroes to anonymous callers", async () => {
    await call(listHeroes, { query: { includeInactive: "true" } });
    expect(state.heroFilter).toEqual({ isActive: true });
    await call(listHeroes, { query: { includeInactive: "true" }, user: { role: "admin" } });
    expect(state.heroFilter).toEqual({});
  });

  it("answers 401 to admin views when the optional token failed, so the client refreshes", async () => {
    const authError = { status: 401, message: "jwt expired" };
    const sets = await call(listSets, { query: { includeHidden: "true" }, authError });
    expect(sets.statusCode).toBe(401);
    expect(state.setFilter).toBeNull();

    const heroes = await call(listHeroes, { query: { includeInactive: "true" }, authError });
    expect(heroes.statusCode).toBe(401);

    state.set = { _id: "s1", slug: "gizli", show: false };
    const hidden = await call(getSet, { params: { idOrSlug: "gizli" }, authError });
    expect(hidden.statusCode).toBe(401);
  });

  it("keeps public requests with a stale token working", async () => {
    const authError = { status: 401, message: "jwt expired" };
    const res = await call(listSets, { authError });
    expect(res.statusCode).toBe(200);
    expect(state.setFilter.show).toBe(true);
  });
});

