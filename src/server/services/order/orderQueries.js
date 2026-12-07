/**
 * Order lookups used by the customer, public tracking and admin handlers.
 * An order can be addressed by its id or by its order number.
 */
import Order from "../../models/Order.js";
import { isObjectIdLike } from "./orderCommon.js";
import {
  matchesPublicTrackingEmail,
  normalizeLookupEmail,
  normalizePublicOrderNumber,
} from "./orderShaping.js";

const ADMIN_USER_FIELDS = "firstName lastName email phone";

/** All orders of a customer, newest first. */
export async function listCustomerOrders(userId) {
  return Order.find({ user: userId }).sort({ createdAt: -1 });
}

/** One order of a customer by id or order number, or null. */
export async function findCustomerOrder(userId, idOrNumber) {
  let order = null;
  if (isObjectIdLike(idOrNumber)) {
    order = await Order.findOne({ _id: idOrNumber, user: userId });
  }
  if (!order) {
    order = await Order.findOne({
      orderNumber: idOrNumber,
      user: userId,
    });
  }
  return order;
}

/** Any order by id or order number with the customer populated, or null. */
export async function findAdminOrder(idOrNumber) {
  let order = null;
  if (isObjectIdLike(idOrNumber)) {
    order = await Order.findById(idOrNumber).populate(
      "user",
      ADMIN_USER_FIELDS
    );
  }
  if (!order) {
    order = await Order.findOne({
      orderNumber: idOrNumber,
    }).populate("user", ADMIN_USER_FIELDS);
  }
  return order;
}

export async function findOrderByIdOrNumber(idOrNumber, session = null) {
  if (isObjectIdLike(idOrNumber)) {
    const byIdQuery = Order.findById(idOrNumber);
    if (session) byIdQuery.session(session);
    const byId = await byIdQuery;
    if (byId) return byId;
  }
  const byNumberQuery = Order.findOne({ orderNumber: idOrNumber });
  if (session) byNumberQuery.session(session);
  return byNumberQuery;
}

export async function findPublicTrackOrder(idOrNumber, email, session = null) {
  const lookupEmail = normalizeLookupEmail(email);
  if (!lookupEmail) return null;

  let order = null;
  if (isObjectIdLike(idOrNumber)) {
    const byIdQuery = Order.findById(idOrNumber).populate("user", "email");
    if (session) byIdQuery.session(session);
    order = await byIdQuery;
  }

  if (!order) {
    // Order numbers are stored upper case (AYY-YYYYMMDD-HEX); customers often
    // type them in lower case.
    const byNumberQuery = Order.findOne({
      orderNumber: normalizePublicOrderNumber(idOrNumber),
    }).populate("user", "email");
    if (session) byNumberQuery.session(session);
    order = await byNumberQuery;
  }

  if (!order) return null;
  if (!matchesPublicTrackingEmail(order, lookupEmail)) return null;
  return order;
}
