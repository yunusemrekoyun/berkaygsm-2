import { buildSearchCondition } from "./searchPattern.js";

export function shapeUser(user) {
  if (!user) return null;

  const id = user._id || user.id || user;
  const firstName = user.firstName || "";
  const lastName = user.lastName || "";
  const fullName = `${firstName} ${lastName}`.trim();

  const initialsSource = fullName || user.email || "?";
  const initials = initialsSource
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return {
    id: id?.toString ? id.toString() : String(id),
    firstName,
    lastName,
    fullName,
    email: user.email || "",
    phone: user.phone || "",
    maintenanceAnnouncementsEnabled:
      user.maintenanceAnnouncementsEnabled !== false,
    role: user.role || "user",
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
    initials: initials || "?",

    // 🔽 Soft delete ile ilgili alanlar UI için gelsin
    isDeleted: !!user.isDeleted,
    deletedAt: user.deletedAt || null,
    deletedAlias: user.deletedAlias || "",
  };
}

export function buildUserFilter({ search, role, includeDeleted, status }) {
  const filter = {};

  // rol filtresi
  if (role && ["user", "admin"].includes(role)) {
    filter.role = role;
  }

  const normalizedStatus = String(status || "").trim().toLowerCase();

  if (normalizedStatus === "active") {
    filter.isDeleted = false;
  } else if (normalizedStatus === "deleted") {
    filter.isDeleted = true;
  } else if (!includeDeleted) {
    // 🔽 default: silinmişleri listeleme
    filter.isDeleted = false;
  }

  // arama
  const searchCond =
    typeof search === "string" ? buildSearchCondition(search) : null;
  if (searchCond) {
    filter.$or = [
      { firstName: searchCond },
      { lastName: searchCond },
      { email: searchCond },
      { phone: searchCond },
    ];
  }

  return filter;
}
